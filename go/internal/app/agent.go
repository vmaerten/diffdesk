package app

import (
	"bytes"
	"context"
	_ "embed"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"
)

//go:embed agent.lua
var agentScript string

// Agent is a Rex pane running Claude Code.
type Agent struct {
	Block   string `json:"block"`
	Session string `json:"session"`
	Tab     int    `json:"tab"`
	Title   string `json:"title"`
	Cwd     string `json:"cwd"`
	State   string `json:"state"`
	// Matches says the agent works in the reviewed checkout.
	Matches bool `json:"matches"`
}

var (
	errRexMissing = errors.New("Rex is not installed")
	sendFailures  = map[string]string{
		"blocked": "The agent is waiting for an answer; reply to it first",
		"paste":   "The agent's terminal does not accept pasted text",
		"gone":    "The agent is no longer running",
	}
)

// rexPath finds the rex CLI. The app opened from the Finder gets a PATH without
// it, so Rex's own install place is tried too. DIFFDESK_REX points tests at a fake.
func rexPath() (string, error) {
	if path := os.Getenv("DIFFDESK_REX"); path != "" {
		return path, nil
	}
	if path, err := exec.LookPath("rex"); err == nil {
		return path, nil
	}
	if home, err := os.UserHomeDir(); err == nil {
		path := filepath.Join(home, "Library/Application Support/com.superlogical.rex/RexServer/Versions/Current/Rex Server.app/Contents/MacOS/rex")
		if isExecutable(path) {
			return path, nil
		}
	}
	return "", errRexMissing
}

// runAgentScript runs agent.lua on the Rex server with args as rex.args.
func runAgentScript(ctx context.Context, args any, result any) error {
	path, err := rexPath()
	if err != nil {
		return err
	}
	encoded, err := json.Marshal(args)
	if err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	// Without --autostart=false, asking would start a Rex server nobody uses.
	cmd := exec.CommandContext(ctx, path, "--autostart=false", "do", "-", "--args", string(encoded), "--json")
	cmd.Stdin = strings.NewReader(agentScript)
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	output, err := cmd.Output()
	if err != nil {
		return fmt.Errorf("rex: %s", strings.TrimSpace(stderr.String()+" "+err.Error()))
	}
	return json.Unmarshal(output, result)
}

// agents lists the Claude Code panes, those working in root first.
func agents(ctx context.Context, root string) ([]Agent, error) {
	var listed struct {
		Agents []Agent `json:"agents"`
	}
	if err := runAgentScript(ctx, struct{}{}, &listed); err != nil {
		return nil, err
	}
	matching, others := []Agent{}, []Agent{}
	for _, agent := range listed.Agents {
		agent.Matches = within(root, agent.Cwd)
		if agent.Matches {
			matching = append(matching, agent)
		} else {
			others = append(others, agent)
		}
	}
	return append(matching, others...), nil
}

// within says whether path is root or below it. A linked worktree has its own
// root, so an agent in another worktree of the repository does not match.
func within(root, path string) bool {
	if resolved, err := filepath.EvalSymlinks(path); err == nil {
		path = resolved
	}
	rel, err := filepath.Rel(root, path)
	return err == nil && rel != ".." && !strings.HasPrefix(rel, ".."+string(filepath.Separator))
}

// sendToAgent pastes text into the agent's prompt and submits it.
func sendToAgent(ctx context.Context, block, text string) error {
	// An escape in a comment could end the bracketed paste early and type the
	// rest as keys.
	text = strings.ReplaceAll(text, "\x1b", "")
	var sent struct {
		Sent  bool   `json:"sent"`
		Error string `json:"error"`
	}
	if err := runAgentScript(ctx, map[string]string{"block": block, "text": text}, &sent); err != nil {
		return err
	}
	if !sent.Sent {
		if message, ok := sendFailures[sent.Error]; ok {
			return errors.New(message)
		}
		return fmt.Errorf("Could not send to the agent: %s", sent.Error)
	}
	return nil
}

// markSent records when the open comments among ids went to an agent.
func (c repositoryComments) markSent(ctx context.Context, ids []string, at time.Time) ([]Comment, error) {
	wanted := make(map[string]bool, len(ids))
	for _, id := range ids {
		wanted[id] = true
	}
	sent := []Comment{}
	_, err := c.store.Mutate(ctx, func(state *StoredState) error {
		for i := range state.Comments {
			if wanted[state.Comments[i].ID] && state.Comments[i].Status == statusOpen && state.Comments[i].Kind == "" {
				state.Comments[i].SentAt = at.UTC().Format("2006-01-02T15:04:05.000Z")
				sent = append(sent, state.Comments[i])
			}
		}
		return nil
	})
	return sent, err
}
