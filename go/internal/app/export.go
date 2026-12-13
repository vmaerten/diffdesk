package app

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"slices"
	"strings"
	"unicode/utf16"
)

type exportedComment struct {
	ID     string    `json:"id"`
	Path   string    `json:"path"`
	Side   string    `json:"side"`
	Start  int       `json:"start"`
	End    int       `json:"end"`
	Body   string    `json:"body"`
	Code   []string  `json:"code"`
	Was    *[]string `json:"was,omitempty"`
	Status string    `json:"status"`
	// ResolvedBy and Replies are left out until a comment has them, as older
	// scripts saw it.
	ResolvedBy string  `json:"resolvedBy,omitempty"`
	Replies    []Reply `json:"replies,omitempty"`
}

// Use the same locale-independent UTF-16 path order as src/export.ts. A stable
// sort preserves write order for comments at the same path and starting line.
func readingOrder(comments []ServedComment) []ServedComment {
	ordered := slices.Clone(comments)
	slices.SortStableFunc(ordered, func(a, b ServedComment) int {
		if a.Path != b.Path {
			return slices.Compare(utf16.Encode([]rune(a.Path)), utf16.Encode([]rune(b.Path)))
		}
		return a.Start - b.Start
	})
	return ordered
}

// ExportOptions selects what ExportComments writes.
type ExportOptions struct {
	// All includes resolved comments.
	All  bool
	JSON bool
	// Code quotes the current lines of every comment, not only the lines its
	// file no longer has.
	Code bool
}

func writeCommentExport(comments []ServedComment, repo, comparison string, options ExportOptions, out io.Writer) error {
	ordered := readingOrder(comments)
	if options.JSON {
		entries := make([]exportedComment, 0, len(ordered))
		for _, c := range ordered {
			entry := exportedComment{ID: c.ID, Path: c.Path, Side: c.Side, Start: c.Start, End: c.End, Body: c.Body, Code: c.Code, Status: c.Status, ResolvedBy: c.ResolvedBy, Replies: c.Replies}
			if c.Stale {
				entry.Was = &c.Anchor
			}
			entries = append(entries, entry)
		}
		encoder := json.NewEncoder(out)
		encoder.SetIndent("", "  ")
		encoder.SetEscapeHTML(false)
		return encoder.Encode(struct {
			Repo     string            `json:"repo"`
			Range    string            `json:"range"`
			Comments []exportedComment `json:"comments"`
		}{repo, comparison, entries})
	}
	return writeCommentText(ordered, comparison, options.Code, out)
}

// writeCommentText is what an agent is handed, by `diffdesk comments`, Copy and
// Send alike: every line costs it tokens, so a comment quotes only the lines its
// file no longer has, removed or changed since. The last line tells the agent
// how to answer, so no skill has to. src/export.ts writes the same text.
func writeCommentText(ordered []ServedComment, comparison string, withCode bool, out io.Writer) error {
	if len(ordered) == 0 {
		_, err := fmt.Fprintf(out, "No comments on %s.\n", comparison)
		return err
	}
	plural := ""
	if len(ordered) > 1 {
		plural = "s"
	}
	var text strings.Builder
	fmt.Fprintf(&text, "%d comment%s on %s\n", len(ordered), plural, comparison)
	block := func(label string, lines []string) {
		fmt.Fprintf(&text, "%s:\n", label)
		for _, line := range lines {
			fmt.Fprintf(&text, "  %s\n", line)
		}
	}
	for _, c := range ordered {
		// The ID is what `diffdesk comments resolve` and `reopen` take back.
		location := fmt.Sprintf("%s %s:%d", shortID(c.ID), c.Path, c.Start)
		switch {
		case wholeFile(c.Comment) && c.Path == "":
			location = shortID(c.ID) + " (whole review)"
		case wholeFile(c.Comment):
			location = fmt.Sprintf("%s %s (whole file)", shortID(c.ID), c.Path)
		case c.End != c.Start:
			location += fmt.Sprintf("-%d", c.End)
		}
		if c.Side == "deletions" {
			location += " (removed lines)"
		}
		if c.Status != "" && c.Status != statusOpen {
			location += " · " + c.Status
			// The reviewer resolving their own comment is the usual case.
			if c.ResolvedBy == AuthorAgent {
				location += " by agent"
			}
		}
		fmt.Fprintf(&text, "\n%s\n%s\n", location, c.Body)
		for _, reply := range lastReplies(c.Replies) {
			fmt.Fprintf(&text, "%s: %s\n", reply.Author, reply.Body)
		}
		if len(c.Code) > 0 && (withCode || c.Side == "deletions") {
			block("code", c.Code)
		}
		if (c.Stale || len(c.Code) == 0) && len(c.Anchor) > 0 {
			block("was", c.Anchor)
		}
	}
	fmt.Fprintf(&text, "\n%s\n", answerLine)
	_, err := io.WriteString(out, text.String())
	return err
}

// answerLine closes the text: the agent answers in its chat as usual and posts
// the same answer under the comment. src/export.ts repeats it.
const answerLine = `Answer each comment here as usual, then post the same answer: diffdesk comments reply <id> "<answer>", with --resolve once it is done.`

// ExportComments writes the branch's comments on the files of a comparison, as
// text or JSON. Untracked files count as part of it.
func ExportComments(ctx context.Context, repoPath string, selection Selection, options ExportOptions, stdout, stderr io.Writer) error {
	repo, err := openRepository(ctx, repoPath)
	if err != nil {
		return err
	}
	selection.IncludeUntracked = true
	review, err := repo.Resolve(ctx, selection)
	if err != nil {
		return err
	}
	return writeComments(ctx, review, storeFor(repo), options, stdout, stderr)
}

func writeComments(ctx context.Context, review *Review, store *Store, options ExportOptions, stdout, stderr io.Writer) error {
	state, notice, err := store.Snapshot()
	if err != nil {
		return err
	}
	for _, notice := range []*string{notice, review.Notice} {
		if notice == nil {
			continue
		}
		if _, err := fmt.Fprintln(stderr, "diffdesk:", *notice); err != nil {
			return err
		}
	}
	// Keep the branch's comments on files in this comparison, even if the base
	// changed since creation. The UI also retains this branch's outside comments.
	paths := make(map[string]bool, len(review.Files))
	for _, file := range review.Files {
		paths[file.Path] = true
	}
	selected := make([]Comment, 0, len(state.Comments))
	for _, comment := range review.branchComments(state.Comments) {
		// A comment on the whole review has no path: it belongs to every comparison.
		if (paths[comment.Path] || comment.Path == "") && (options.All || comment.Status != statusResolved) && comment.Kind == "" {
			selected = append(selected, comment)
		}
	}
	comments := review.Comments(ctx, selected)
	if err := ctx.Err(); err != nil {
		return err
	}
	return writeCommentExport(comments, review.repo.Path, review.Range, options, stdout)
}

// lastReplies keeps the last reply of each author, in the thread's order: what
// the agent last said and what the reviewer answered is enough to act on, and
// the whole thread would cost tokens on every read.
func lastReplies(replies []Reply) []Reply {
	last := map[string]int{}
	for i, reply := range replies {
		last[reply.Author] = i
	}
	kept := []Reply{}
	for i, reply := range replies {
		if last[reply.Author] == i {
			kept = append(kept, reply)
		}
	}
	return kept
}

// The first group of a UUID: findComment takes any unique prefix back.
func shortID(id string) string {
	if len(id) > 8 {
		return id[:8]
	}
	return id
}

// SetCommentStatus resolves or reopens, from the terminal, the comment whose ID
// starts with id; by says who resolves it.
func SetCommentStatus(ctx context.Context, repoPath, id, status, by string, stdout io.Writer) error {
	repo, err := openRepository(ctx, repoPath)
	if err != nil {
		return err
	}
	store := storeFor(repo)
	saved, err := (repositoryComments{store: store}).setStatus(ctx, id, status, by)
	if err != nil {
		return notInCheckout(err, store, repo, []string{id})
	}
	_, err = fmt.Fprintf(stdout, "%s %s\n", shortID(saved.ID), saved.Status)
	return err
}

// ReplyToComments adds the same reply to every comment whose ID starts with one
// of ids, from the terminal. One line comes back, so an agent need not list the
// comments again to know whether it is done.
func ReplyToComments(ctx context.Context, repoPath string, ids []string, author, harness, body string, resolve bool, stdout io.Writer) error {
	repo, err := openRepository(ctx, repoPath)
	if err != nil {
		return err
	}
	store := storeFor(repo)
	open, err := (repositoryComments{store: store}).reply(ctx, ids, author, harness, body, resolve)
	if err != nil {
		return notInCheckout(err, store, repo, ids)
	}
	_, err = fmt.Fprintf(stdout, "ok, %d open left\n", open)
	return err
}

// notInCheckout names the IDs the checkout lacks: each worktree keeps its own
// comments, so an agent run from another one finds none of the reviewer's.
func notInCheckout(err error, store *Store, repo Repository, ids []string) error {
	if !errors.Is(err, errCommentMissing) {
		return err
	}
	state, _, readErr := store.Snapshot()
	if readErr != nil {
		return err
	}
	var missing []string
	for _, id := range ids {
		if _, findErr := findComment(state.Comments, id); errors.Is(findErr, errCommentMissing) {
			missing = append(missing, id)
		}
	}
	return fmt.Errorf("No comment %s in %s: run from the checkout under review, or pass --repo", strings.Join(missing, ", "), repo.Path)
}
