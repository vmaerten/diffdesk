package app

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// fakeRex answers every call with output and records its last --args.
func fakeRex(t *testing.T, output string) (argsFile string) {
	t.Helper()
	dir := t.TempDir()
	argsFile = filepath.Join(dir, "args")
	script := filepath.Join(dir, "rex")
	body := "#!/bin/sh\nwhile [ $# -gt 0 ]; do [ \"$1\" = --args ] && printf '%s' \"$2\" > '" + argsFile + "'; shift; done\ncat > /dev/null\nprintf '%s' '" + output + "'\n"
	if err := os.WriteFile(script, []byte(body), 0o755); err != nil {
		t.Fatal(err)
	}
	t.Setenv("DIFFDESK_REX", script)
	return argsFile
}

func TestAPIAgentsPutsTheReviewedCheckoutFirst(t *testing.T) {
	s := testServer(t)
	listed, _ := json.Marshal(map[string]any{"agents": []Agent{
		{Block: "elsewhere", Cwd: s.repo.Path + "-other"},
		{Block: "here", Cwd: filepath.Join(s.repo.Path, "sub")},
	}})
	fakeRex(t, string(listed))
	w := api(t, s, "GET", "agents", nil)
	requireStatus(t, w, 200)
	var payload struct {
		Available bool    `json:"available"`
		Agents    []Agent `json:"agents"`
	}
	if err := json.Unmarshal(w.Body.Bytes(), &payload); err != nil {
		t.Fatal(err)
	}
	if !payload.Available || len(payload.Agents) != 2 || payload.Agents[0].Block != "here" || !payload.Agents[0].Matches || payload.Agents[1].Matches {
		t.Fatalf("agents: %+v", payload)
	}

	t.Setenv("DIFFDESK_REX", filepath.Join(t.TempDir(), "missing"))
	w = api(t, s, "GET", "agents", nil)
	requireStatus(t, w, 200)
	if !strings.Contains(w.Body.String(), `"available":false`) {
		t.Fatalf("Rex missing: %s", w.Body.String())
	}
}

func TestAPISendToAgentMarksOpenComments(t *testing.T) {
	s := testServer(t)
	r := compare(t, s.repo, false)
	f := statFor(t, r, "context.txt")
	for _, id := range []string{"c1", "c2"} {
		requireStatus(t, api(t, s, "POST", "comments", Comment{ID: id, Path: f.Path, Side: "additions", Start: 90, End: 90, Range: r.Range, Body: id}), 200)
	}
	requireStatus(t, api(t, s, "POST", "comments/resolve", map[string]string{"id": "c2"}), 200)

	fakeRex(t, `{"error":"blocked"}`)
	w := api(t, s, "POST", "agents/send", map[string]any{"block": "b", "text": "c1", "ids": []string{"c1"}})
	requireStatus(t, w, 409)
	if state, _, _ := s.store.Snapshot(); state.Comments[0].SentAt != "" {
		t.Fatal("a refused send marked the comment")
	}

	argsFile := fakeRex(t, `{"sent":true}`)
	w = api(t, s, "POST", "agents/send", map[string]any{"block": "b", "text": "one\x1b[201~two", "ids": []string{"c1", "c2"}})
	requireStatus(t, w, 200)
	args, _ := os.ReadFile(argsFile)
	if !strings.Contains(string(args), `"text":"one[201~two"`) {
		t.Fatalf("escape not removed: %s", args)
	}
	state, _, _ := s.store.Snapshot()
	if state.Comments[0].SentAt == "" || state.Comments[1].SentAt != "" {
		t.Fatalf("only the open comment is sent: %+v", state.Comments)
	}

	// An edited comment goes again with the next send.
	requireStatus(t, api(t, s, "PATCH", "comments", map[string]string{"id": "c1", "body": "changed"}), 200)
	if state, _, _ := s.store.Snapshot(); state.Comments[0].SentAt != "" {
		t.Fatal("edit kept sentAt")
	}
}
