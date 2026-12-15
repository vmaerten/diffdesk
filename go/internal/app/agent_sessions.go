package app

import (
	"bufio"
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"time"
	"unicode/utf8"
)

// agentSession is a Claude Code or Codex conversation that worked in the
// reviewed checkout, read from the transcript the agent keeps on disk. The page
// names one by its ID; the path never comes from the page.
type agentSession struct {
	ID        string    `json:"id"`
	Agent     string    `json:"agent"`
	Title     string    `json:"title"`
	UpdatedAt time.Time `json:"updatedAt"`
	// Edited counts the checkout's files the agent wrote; Codex's are not counted.
	Edited int    `json:"edited"`
	path   string `json:"-"`
}

const (
	sessionWindow = 14 * 24 * time.Hour
	maxTitle      = 80
	// The excerpt keeps the start, which says what was asked, and the end.
	excerptHead = 8 * 1024
	excerptTail = 40 * 1024
)

var systemReminder = regexp.MustCompile(`(?s)<system-reminder>.*?</system-reminder>`)

// agentHome is where the agents keep their transcripts. DIFFDESK_AGENT_HOME
// points tests at a fixture.
func agentHome() string {
	if home := os.Getenv("DIFFDESK_AGENT_HOME"); home != "" {
		return home
	}
	home, _ := os.UserHomeDir()
	return home
}

// findSessions lists the conversations of the last two weeks that ran in root
// or wrote a file in it, the latest first. Matching the files matters: an
// agent started in the main checkout may work in a linked worktree.
func findSessions(home, root string, now time.Time) []agentSession {
	since := now.Add(-sessionWindow)
	var sessions []agentSession
	// recent lists the transcripts depth folders below dir changed since then.
	recent := func(dir, pattern string, depth int) []string {
		var paths []string
		_ = filepath.WalkDir(dir, func(path string, entry fs.DirEntry, err error) error {
			if err != nil {
				return nil
			}
			rel, _ := filepath.Rel(dir, path)
			level := strings.Count(rel, string(filepath.Separator))
			if entry.IsDir() {
				if rel != "." && level >= depth-1 {
					return filepath.SkipDir
				}
				return nil
			}
			if matched, _ := filepath.Match(pattern, entry.Name()); !matched || level != depth-1 {
				return nil
			}
			if info, err := entry.Info(); err == nil && info.ModTime().After(since) {
				paths = append(paths, path)
			}
			return nil
		})
		return paths
	}
	// Claude Code: projects/<checkout>/<session>.jsonl, its subagents in a folder beside it.
	for _, path := range recent(filepath.Join(home, ".claude", "projects"), "*.jsonl", 2) {
		if session, ok := readClaudeSession(path, root); ok {
			sessions = append(sessions, session)
		}
	}
	// Codex: sessions/<year>/<month>/<day>/rollout-<time>-<id>.jsonl.
	for _, path := range recent(filepath.Join(home, ".codex", "sessions"), "rollout-*.jsonl", 4) {
		if session, ok := readCodexSession(path, root); ok {
			sessions = append(sessions, session)
		}
	}
	slices.SortFunc(sessions, func(a, b agentSession) int { return b.UpdatedAt.Compare(a.UpdatedAt) })
	return sessions
}

// eachLine calls line with each line of the file, without its newline.
func eachLine(path string, line func([]byte) bool) (os.FileInfo, error) {
	file, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer file.Close()
	info, err := file.Stat()
	if err != nil {
		return nil, err
	}
	reader := bufio.NewReaderSize(file, 256*1024)
	for {
		raw, err := reader.ReadBytes('\n')
		if len(raw) > 0 && !line(bytes.TrimSuffix(raw, []byte("\n"))) {
			return info, nil
		}
		if errors.Is(err, io.EOF) {
			return info, nil
		}
		if err != nil {
			return nil, err
		}
	}
}

type claudeLine struct {
	Type        string `json:"type"`
	Cwd         string `json:"cwd"`
	SessionID   string `json:"sessionId"`
	IsMeta      bool   `json:"isMeta"`
	IsSidechain bool   `json:"isSidechain"`
	IsSummary   bool   `json:"isCompactSummary"`
	AITitle     string `json:"aiTitle"`
	CustomTitle string `json:"customTitle"`
	Message     struct {
		Content json.RawMessage `json:"content"`
	} `json:"message"`
}

type claudeBlock struct {
	Type  string          `json:"type"`
	Text  string          `json:"text"`
	Name  string          `json:"name"`
	Input json.RawMessage `json:"input"`
}

// edits is the file an Edit or Write call changes, empty for other calls.
func (b claudeBlock) edits() string {
	if !slices.Contains([]string{"Edit", "Write", "MultiEdit", "NotebookEdit"}, b.Name) {
		return ""
	}
	var input struct {
		FilePath string `json:"file_path"`
	}
	_ = json.Unmarshal(b.Input, &input)
	return input.FilePath
}

// mentions says whether a tool call names root or a path below it, such as
// a shell command that starts with cd into a worktree.
func (b claudeBlock) mentions(root string) bool {
	input := string(b.Input)
	return strings.Contains(input, root+"/") || strings.Contains(input, root+`"`) || strings.Contains(input, root+" ")
}

// blocks reads a message's content, a string or a list of blocks.
func (l claudeLine) blocks() []claudeBlock {
	var text string
	if json.Unmarshal(l.Message.Content, &text) == nil {
		return []claudeBlock{{Type: "text", Text: text}}
	}
	var blocks []claudeBlock
	_ = json.Unmarshal(l.Message.Content, &blocks)
	return blocks
}

// said is what a person or the agent wrote in the line, without what the
// harness adds; empty when the line holds nothing written.
func (l claudeLine) said() string {
	if (l.Type != "user" && l.Type != "assistant") || l.IsMeta || l.IsSidechain || l.IsSummary {
		return ""
	}
	var parts []string
	for _, block := range l.blocks() {
		if block.Type != "text" {
			continue
		}
		text := strings.TrimSpace(systemReminder.ReplaceAllString(block.Text, ""))
		// Slash commands and their output arrive as tagged user messages.
		if text == "" || strings.HasPrefix(text, "<") || strings.HasPrefix(text, "Caveat:") {
			continue
		}
		parts = append(parts, text)
	}
	return strings.Join(parts, "\n\n")
}

func readClaudeSession(path, root string) (agentSession, bool) {
	session := agentSession{Agent: "claude", path: path}
	matched, named := false, false
	edited := map[string]bool{}
	var prompt string
	rootBytes := []byte(root)
	info, err := eachLine(path, func(raw []byte) bool {
		isTitle := bytes.Contains(raw, []byte(`"type":"ai-title"`)) || bytes.Contains(raw, []byte(`"type":"custom-title"`))
		isPrompt := prompt == "" && bytes.Contains(raw, []byte(`"type":"user"`))
		mentions := bytes.Contains(raw, rootBytes)
		if !isTitle && !isPrompt && !mentions {
			return true
		}
		var line claudeLine
		if json.Unmarshal(raw, &line) != nil {
			return true
		}
		if session.ID == "" && line.SessionID != "" {
			session.ID = "claude:" + line.SessionID
		}
		// A title the user gave wins over Claude Code's own.
		switch {
		case line.CustomTitle != "":
			session.Title, named = line.CustomTitle, true
		case line.AITitle != "" && !named:
			session.Title = line.AITitle
		}
		if isPrompt && line.Type == "user" {
			prompt = line.said()
		}
		if mentions && !line.IsSidechain {
			if line.Cwd != "" && within(root, line.Cwd) {
				matched = true
			}
			for _, block := range line.blocks() {
				if block.Type != "tool_use" || !block.mentions(root) {
					continue
				}
				matched = true
				if file := block.edits(); file != "" && within(root, file) {
					edited[file] = true
				}
			}
		}
		return true
	})
	if err != nil || !matched || session.ID == "" {
		return agentSession{}, false
	}
	session.Edited = len(edited)
	if session.Title == "" {
		session.Title = prompt
	}
	session.Title = shortTitle(session.Title)
	session.UpdatedAt = info.ModTime()
	return session, true
}

type codexLine struct {
	Type    string `json:"type"`
	Payload struct {
		ID      string `json:"id"`
		Cwd     string `json:"cwd"`
		Type    string `json:"type"`
		Role    string `json:"role"`
		Content []struct {
			Text string `json:"text"`
		} `json:"content"`
	} `json:"payload"`
}

// said is a user's or the agent's message, without the instructions Codex
// sends as user messages.
func (l codexLine) said() (string, string) {
	if l.Type != "response_item" || l.Payload.Type != "message" || (l.Payload.Role != "user" && l.Payload.Role != "assistant") {
		return "", ""
	}
	var parts []string
	for _, item := range l.Payload.Content {
		text := strings.TrimSpace(item.Text)
		if text == "" || strings.HasPrefix(text, "<") || strings.HasPrefix(text, "# AGENTS.md") {
			continue
		}
		parts = append(parts, text)
	}
	return l.Payload.Role, strings.Join(parts, "\n\n")
}

func readCodexSession(path, root string) (agentSession, bool) {
	session := agentSession{Agent: "codex", path: path}
	matched := false
	info, err := eachLine(path, func(raw []byte) bool {
		var line codexLine
		if json.Unmarshal(raw, &line) != nil {
			return true
		}
		if line.Type == "session_meta" {
			session.ID = "codex:" + line.Payload.ID
			matched = line.Payload.Cwd != "" && within(root, line.Payload.Cwd)
			return matched
		}
		if role, text := line.said(); role == "user" && text != "" {
			session.Title = text
			return false
		}
		return true
	})
	if err != nil || !matched || session.ID == "codex:" {
		return agentSession{}, false
	}
	session.Title = shortTitle(session.Title)
	session.UpdatedAt = info.ModTime()
	return session, true
}

// shortTitle is the first line of title, cut to fit a menu.
func shortTitle(title string) string {
	title, _, _ = strings.Cut(strings.TrimSpace(title), "\n")
	if utf8.RuneCountInString(title) > maxTitle {
		title = string([]rune(title)[:maxTitle-1]) + "…"
	}
	if title == "" {
		return "Untitled conversation"
	}
	return title
}

// excerpt is the conversation's text, the person's and the agent's, without
// tool calls, their output or the agent's reasoning, cut to its start and end.
func (s agentSession) excerpt() (string, error) {
	type message struct{ who, text string }
	var messages []message
	add := func(who, text string) {
		if text == "" {
			return
		}
		if n := len(messages); n > 0 && messages[n-1].who == who {
			messages[n-1].text += "\n\n" + text
			return
		}
		messages = append(messages, message{who, text})
	}
	_, err := eachLine(s.path, func(raw []byte) bool {
		switch s.Agent {
		case "claude":
			var line claudeLine
			if json.Unmarshal(raw, &line) == nil {
				who := "User"
				if line.Type == "assistant" {
					who = "Agent"
				}
				add(who, line.said())
			}
		case "codex":
			var line codexLine
			if json.Unmarshal(raw, &line) == nil {
				role, text := line.said()
				who := "User"
				if role == "assistant" {
					who = "Agent"
				}
				add(who, text)
			}
		}
		return true
	})
	if err != nil {
		return "", err
	}
	var text strings.Builder
	for _, m := range messages {
		fmt.Fprintf(&text, "%s: %s\n\n", m.who, m.text)
	}
	all := text.String()
	if len(all) <= excerptHead+excerptTail {
		return all, nil
	}
	head, tail := validUTF8Prefix(all[:excerptHead]), validUTF8Suffix(all[len(all)-excerptTail:])
	return head + "\n[…]\n\n" + tail, nil
}

func validUTF8Prefix(s string) string {
	for !utf8.ValidString(s) {
		s = s[:len(s)-1]
	}
	return s
}

func validUTF8Suffix(s string) string {
	for !utf8.ValidString(s) {
		s = s[1:]
	}
	return s
}

// sessionByID finds one of findSessions' conversations again.
func sessionByID(home, root, id string, now time.Time) (agentSession, error) {
	for _, session := range findSessions(home, root, now) {
		if session.ID == id {
			return session, nil
		}
	}
	return agentSession{}, errors.New("That conversation is no longer found: pick another one")
}
