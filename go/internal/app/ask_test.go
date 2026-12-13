package app

import (
	"bytes"
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestAskedQuestion(t *testing.T) {
	ctx := context.Background()
	path := t.TempDir()
	gitFixture(t, path, "init", "-q", "-b", "main")
	gitFixture(t, path, "config", "user.name", "Fixture")
	gitFixture(t, path, "config", "user.email", "fixture@example.invalid")
	writeFixture(t, path, "code.txt", "one\n")
	gitFixture(t, path, "add", ".")
	gitFixture(t, path, "commit", "-qm", "base")
	gitFixture(t, path, "checkout", "-qb", "feature")
	writeFixture(t, path, "code.txt", "two\n")
	repo, err := openRepository(ctx, path)
	if err != nil {
		t.Fatal(err)
	}
	review, err := repo.Resolve(ctx, Selection{Base: "main"})
	if err != nil {
		t.Fatal(err)
	}
	store := storeFor(repo)
	comments := repositoryComments{store: store}
	create := func(id, kind, body string) {
		t.Helper()
		draft := Comment{ID: id, Kind: kind, Path: "code.txt", Side: "additions", Start: 1, End: 1, Body: body, Range: review.Range}
		if _, err := comments.create(ctx, review, draft); err != nil {
			t.Fatal(err)
		}
	}
	create("q", kindQuestion, "Why two?")
	create("c", "", "Rename it.")
	var invalid invalidComment
	if _, err := comments.create(ctx, review, Comment{ID: "x", Kind: "note", Path: "code.txt", Side: "additions", Start: 1, End: 1, Range: review.Range}); !errors.As(err, &invalid) {
		t.Fatalf("an unknown kind was saved: %v", err)
	}

	// Questions are not comments: the agent is never asked to act on them.
	var out bytes.Buffer
	if err := writeComments(ctx, review, store, ExportOptions{}, &out, &out); err != nil || !strings.Contains(out.String(), "1 comment on") || strings.Contains(out.String(), "Why two?") {
		t.Fatalf("export: %v\n%s", err, out.String())
	}
	if open, err := comments.reply(ctx, []string{"q"}, AuthorReviewer, "", "And three?", false); err != nil || open != 1 {
		t.Fatalf("open comments counted the question: %d %v", open, err)
	}

	generations := newWalkthroughGenerations()
	defer generations.close()
	args, prompt := filepath.Join(t.TempDir(), "args"), filepath.Join(t.TempDir(), "prompt")
	claude := fakeAgent(t, "claude", `echo "$@" > `+args+`
cat > `+prompt+`
printf '%s' '{"type":"result","is_error":false,"modelUsage":{"claude-test":{}},"result":"Because `+"`code.txt:1`"+` says so.\n"}'
`)
	env := []string{"PATH=" + claude + ":/usr/bin:/bin"}
	if err := generations.ask(ctx, review, store, "c", "claude", "", env, path); !errors.As(err, &invalid) {
		t.Fatalf("a comment was put to the agent: %v", err)
	}
	if err := generations.ask(ctx, review, store, "q", "claude", "gpt", env, path); err == nil {
		t.Fatal("an unknown model was accepted")
	}
	if err := generations.ask(ctx, review, store, "q", "claude", "haiku", env, path); err != nil {
		t.Fatal(err)
	}
	generations.waitKey(askKey(repo.GitDir, "feature"))
	if status := generations.questionStatus(repo.GitDir, "feature"); status.Running != "" || status.Failed != nil {
		t.Fatalf("status: %+v", status)
	}
	if sent, _ := os.ReadFile(args); !strings.Contains(string(sent), "--tools Read,Grep,Glob") || !strings.Contains(string(sent), "--model haiku") {
		t.Fatalf("args: %s", sent)
	}
	if sent, _ := os.ReadFile(prompt); !strings.Contains(string(sent), "reviewer: Why two?\nreviewer: And three?\n") || !strings.Contains(string(sent), "  +two") {
		t.Fatalf("the prompt lacks the thread or the code:\n%s", sent)
	}
	state, _, _ := store.Snapshot()
	question := state.Comments[0]
	last := question.Replies[len(question.Replies)-1]
	if last.Author != AuthorAgent || last.Harness != "claude" || last.Model != "claude-test" || last.Body != "Because `code.txt:1` says so." || question.Status != statusOpen {
		t.Fatalf("answer: %+v, status %s", last, question.Status)
	}

	// A failure names its question until the next one, or Stop, clears it.
	failing := fakeAgent(t, "claude", "cat > /dev/null\necho 'over quota' >&2\nexit 1\n")
	env = []string{"PATH=" + failing + ":/usr/bin:/bin"}
	if err := generations.ask(ctx, review, store, "q", "claude", "", env, path); err != nil {
		t.Fatal(err)
	}
	generations.waitKey(askKey(repo.GitDir, "feature"))
	if status := generations.questionStatus(repo.GitDir, "feature"); status.Failed == nil || status.Failed.ID != "q" || !strings.Contains(status.Failed.Log, "over quota") {
		t.Fatalf("failure: %+v", status)
	}
	generations.cancelKey(askKey(repo.GitDir, "feature"))
	if status := generations.questionStatus(repo.GitDir, "feature"); status.Failed != nil {
		t.Fatalf("Stop kept the failure: %+v", status)
	}

	// An answer that shows something to fix makes the question a comment, thread and all.
	if made, err := comments.makeComment(ctx, "q"); err != nil || made.Kind != "" || len(made.Replies) != 2 {
		t.Fatalf("make comment: %+v %v", made, err)
	}
	out.Reset()
	if err := writeComments(ctx, review, store, ExportOptions{}, &out, &out); err != nil || !strings.Contains(out.String(), "2 comments on") || !strings.Contains(out.String(), "Why two?") {
		t.Fatalf("export after make comment: %v\n%s", err, out.String())
	}
}
