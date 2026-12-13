package app

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// writeTranscript writes one JSON document per line at path, changed at modTime.
func writeTranscript(t *testing.T, path string, modTime time.Time, lines ...any) {
	t.Helper()
	var text strings.Builder
	for _, line := range lines {
		raw, err := json.Marshal(line)
		if err != nil {
			t.Fatal(err)
		}
		text.Write(raw)
		text.WriteByte('\n')
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(text.String()), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.Chtimes(path, modTime, modTime); err != nil {
		t.Fatal(err)
	}
}

type object = map[string]any

func claudeMessage(kind, cwd string, content any) object {
	return object{"type": kind, "cwd": cwd, "sessionId": "s1", "message": object{"role": kind, "content": content}}
}

func TestAgentSessions(t *testing.T) {
	home := t.TempDir()
	root, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	main := filepath.Join(filepath.Dir(root), "main-checkout")
	now := time.Now()
	projects := filepath.Join(home, ".claude", "projects")

	// Started in the main checkout, it writes into the reviewed worktree.
	writeTranscript(t, filepath.Join(projects, "-main", "s1.jsonl"), now.Add(-time.Hour),
		claudeMessage("user", main, "<command-name>/clear</command-name>"),
		claudeMessage("user", main, "Add a cache to the parser\n\nKeep it small."),
		claudeMessage("assistant", main, []object{{"type": "thinking", "thinking": "secret reasoning"}, {"type": "text", "text": "I'll add it."}}),
		claudeMessage("assistant", main, []object{{"type": "tool_use", "name": "Write", "input": object{"file_path": root + "/cache.go", "content": "package x"}}}),
		claudeMessage("user", main, []object{{"type": "tool_result", "content": "tool output"}}),
		claudeMessage("user", main, []object{{"type": "text", "text": "Thanks<system-reminder>harness note</system-reminder>"}}),
		object{"type": "assistant", "cwd": root, "sessionId": "s1", "isSidechain": true, "message": object{"content": []object{{"type": "text", "text": "subagent chatter"}}}},
		object{"type": "ai-title", "aiTitle": "Parser cache", "sessionId": "s1"},
	)
	// Its subagent's own transcript is not a session.
	writeTranscript(t, filepath.Join(projects, "-main", "s1", "subagents", "a.jsonl"), now,
		claudeMessage("user", root, "subagent"))
	// Shell commands in the checkout count too, without edits.
	writeTranscript(t, filepath.Join(projects, "-main", "s2.jsonl"), now.Add(-2*time.Hour),
		object{"type": "user", "cwd": main, "sessionId": "s2", "message": object{"content": "Run the tests"}},
		object{"type": "assistant", "cwd": main, "sessionId": "s2", "message": object{"content": []object{{"type": "tool_use", "name": "Bash", "input": object{"command": "cd " + root + " && go test ./..."}}}}},
	)
	// Another checkout, whose path starts like root's.
	writeTranscript(t, filepath.Join(projects, "-other", "s3.jsonl"), now,
		object{"type": "user", "cwd": root + "-other", "sessionId": "s3", "message": object{"content": "Elsewhere"}})
	// Too old.
	writeTranscript(t, filepath.Join(projects, "-root", "s4.jsonl"), now.Add(-30*24*time.Hour),
		object{"type": "user", "cwd": root, "sessionId": "s4", "message": object{"content": "Long ago"}})
	writeTranscript(t, filepath.Join(home, ".codex", "sessions", "2026", "12", "13", "rollout-1-c1.jsonl"), now.Add(-3*time.Hour),
		object{"type": "session_meta", "payload": object{"id": "c1", "cwd": root}},
		object{"type": "response_item", "payload": object{"type": "message", "role": "user", "content": []object{{"type": "input_text", "text": "# AGENTS.md instructions\n..."}}}},
		object{"type": "response_item", "payload": object{"type": "message", "role": "user", "content": []object{{"type": "input_text", "text": "Fix the release script"}}}},
		object{"type": "response_item", "payload": object{"type": "function_call_output", "output": "tool output"}},
		object{"type": "response_item", "payload": object{"type": "message", "role": "assistant", "content": []object{{"type": "output_text", "text": "Fixed."}}}},
	)

	sessions := findSessions(home, root, now)
	var got []string
	for _, s := range sessions {
		got = append(got, s.ID+" "+s.Title)
	}
	if want := []string{"claude:s1 Parser cache", "claude:s2 Run the tests", "codex:c1 Fix the release script"}; strings.Join(got, "|") != strings.Join(want, "|") {
		t.Fatalf("sessions: %q, want %q", got, want)
	}
	if sessions[0].Edited != 1 || sessions[1].Edited != 0 {
		t.Errorf("edited: %d %d", sessions[0].Edited, sessions[1].Edited)
	}

	excerpt, err := sessions[0].excerpt()
	if err != nil {
		t.Fatal(err)
	}
	if want := "User: Add a cache to the parser\n\nKeep it small.\n\nAgent: I'll add it.\n\nUser: Thanks\n\n"; excerpt != want {
		t.Errorf("claude excerpt:\n%q\nwant\n%q", excerpt, want)
	}
	if excerpt, _ := sessions[2].excerpt(); excerpt != "User: Fix the release script\n\nAgent: Fixed.\n\n" {
		t.Errorf("codex excerpt: %q", excerpt)
	}

	// A long conversation keeps its start and its end.
	long := []any{object{"type": "user", "cwd": root, "sessionId": "s5", "message": object{"content": "The request"}}}
	for range 400 {
		long = append(long, object{"type": "assistant", "cwd": root, "sessionId": "s5", "message": object{"content": []object{{"type": "text", "text": strings.Repeat("é", 100)}}}})
		long = append(long, object{"type": "user", "cwd": root, "sessionId": "s5", "message": object{"content": "Go on"}})
	}
	long = append(long, object{"type": "assistant", "cwd": root, "sessionId": "s5", "message": object{"content": []object{{"type": "text", "text": "All done."}}}})
	writeTranscript(t, filepath.Join(projects, "-root", "s5.jsonl"), now, long...)
	session, err := sessionByID(home, root, "claude:s5", now)
	if err != nil {
		t.Fatal(err)
	}
	excerpt, _ = session.excerpt()
	if !strings.HasPrefix(excerpt, "User: The request") || !strings.HasSuffix(excerpt, "Agent: All done.\n\n") || !strings.Contains(excerpt, "\n[…]\n") || len(excerpt) > excerptHead+excerptTail+16 {
		t.Errorf("long excerpt: %d bytes, starts %q", len(excerpt), excerpt[:40])
	}
	if _, err := sessionByID(home, root, "claude:s4", now); err == nil {
		t.Error("a session outside the window was found by its ID")
	}
}
