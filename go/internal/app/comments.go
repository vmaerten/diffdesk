package app

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"time"
)

var errCommentMissing = errors.New("Comment no longer exists")

// A resolved comment is closed but kept, unlike a deleted one.
const (
	statusOpen     = "open"
	statusResolved = "resolved"
)

// Who wrote a reply, or resolved a comment: the agent changing the code, or the
// reviewer who wrote the comment.
const (
	AuthorAgent    = "agent"
	AuthorReviewer = "reviewer"
)

func validAuthor(author string) bool { return author == AuthorAgent || author == AuthorReviewer }

// kindQuestion marks a question put to an agent from the window: it is not a
// comment, so it never goes to the agent as something to fix.
const kindQuestion = "question"

func validKind(kind string) bool { return kind == "" || kind == kindQuestion }

// A harness name is a short identifier, not text to show at length.
const maxHarness = 40

type invalidComment string

func (e invalidComment) Error() string { return string(e) }

// repositoryComments owns comment identity, original anchors and persistence.
// Review supplies current code; Store owns cross-process locking and disk writes.
type repositoryComments struct{ store *Store }

type commentCreation struct {
	Comment  ServedComment `json:"comment"`
	Comments []Comment     `json:"comments"`
}

func (c repositoryComments) create(ctx context.Context, review *Review, draft Comment) (commentCreation, error) {
	if draft.ID == "" || !validTarget(draft) || draft.Range == "" || !validLocation(draft) || !validKind(draft.Kind) {
		return commentCreation{}, invalidComment("A comment ID, path, range and valid line location are required")
	}
	var saved Comment
	state, err := c.store.Mutate(ctx, func(state *StoredState) error {
		for i := range state.Comments {
			if state.Comments[i].ID == draft.ID {
				// A lost response can cause POST to be retried after code moved.
				// Only text changes; the first successful creation owns provenance.
				state.Comments[i].Body = draft.Body
				saved = state.Comments[i]
				return nil
			}
		}
		anchor, err := review.Lines(ctx, draft)
		if err != nil {
			return invalidComment(err.Error())
		}
		draft.Anchor = anchor
		draft.Branch = review.CommentBranch
		draft.CreatedAt = time.Now().UTC().Format("2006-01-02T15:04:05.000Z")
		draft.Status = statusOpen
		state.Comments = append(state.Comments, draft)
		saved = draft
		return nil
	})
	if err != nil {
		return commentCreation{}, err
	}
	return commentCreation{Comment: review.Comments(ctx, []Comment{saved})[0], Comments: state.Comments}, nil
}

// Older comments only recorded a comparison. Its target recovers their branch
// without rewriting provenance or assigning them to whichever branch opens first.
func (r *Review) branchComments(stored []Comment) []Comment {
	comments := make([]Comment, 0, len(stored))
	for _, comment := range stored {
		if commentBranch(comment) == r.CommentBranch {
			comments = append(comments, comment)
		}
	}
	return comments
}

func commentBranch(comment Comment) string {
	if comment.Branch != "" {
		return comment.Branch
	}
	_, branch, _ := strings.Cut(comment.Range, "..")
	return strings.TrimPrefix(branch, "refs/heads/")
}

func (c repositoryComments) edit(ctx context.Context, review *Review, id, body string) (ServedComment, error) {
	body = strings.TrimSpace(body)
	if id == "" || body == "" {
		return ServedComment{}, invalidComment("A comment ID and non-empty body are required")
	}
	var saved Comment
	_, err := c.store.Mutate(ctx, func(state *StoredState) error {
		for i := range state.Comments {
			if state.Comments[i].ID == id {
				state.Comments[i].Body = body
				state.Comments[i].SentAt = ""
				saved = state.Comments[i]
				return nil
			}
		}
		return errCommentMissing
	})
	if err != nil {
		return ServedComment{}, err
	}
	return review.Comments(ctx, []Comment{saved})[0], nil
}

func (c repositoryComments) remove(ctx context.Context, id string) ([]Comment, error) {
	if id == "" {
		return nil, invalidComment("missing id")
	}
	state, err := c.store.Mutate(ctx, func(state *StoredState) error {
		kept := make([]Comment, 0, len(state.Comments))
		for _, comment := range state.Comments {
			if comment.ID != id {
				kept = append(kept, comment)
			}
		}
		state.Comments = kept
		return nil
	})
	return state.Comments, err
}

// findComment accepts a whole ID or, as Git does for commits, a unique prefix
// of at least four characters: the terminal shows IDs shortened.
func findComment(comments []Comment, id string) (int, error) {
	found := -1
	for i, comment := range comments {
		if comment.ID == id {
			return i, nil
		}
		if len(id) >= 4 && strings.HasPrefix(comment.ID, id) {
			if found >= 0 {
				return -1, invalidComment(fmt.Sprintf("Comment ID %s is ambiguous; give more characters", id))
			}
			found = i
		}
	}
	if found < 0 {
		return -1, errCommentMissing
	}
	return found, nil
}

// setStatus resolves or reopens the comment whose ID starts with id; by says
// who resolves it.
func (c repositoryComments) setStatus(ctx context.Context, id, status, by string) (Comment, error) {
	if status != statusOpen && status != statusResolved {
		return Comment{}, invalidComment(fmt.Sprintf("Unknown comment status %q", status))
	}
	if status == statusResolved && !validAuthor(by) {
		return Comment{}, invalidComment(fmt.Sprintf("Unknown author %q", by))
	}
	var saved Comment
	_, err := c.store.Mutate(ctx, func(state *StoredState) error {
		i, err := findComment(state.Comments, id)
		if err != nil {
			return err
		}
		if state.Comments[i].Status != status {
			state.Comments[i].SentAt = ""
		}
		state.Comments[i].Status = status
		state.Comments[i].ResolvedBy = ""
		if status == statusResolved {
			state.Comments[i].ResolvedBy = by
		}
		saved = state.Comments[i]
		return nil
	})
	return saved, err
}

// reply adds the same reply to every comment whose ID starts with one of ids,
// all or none. The agent's reply can resolve them; the reviewer's reopens them,
// so they go to the agent again. It reports how many comments of their branch
// are still open.
func (c repositoryComments) reply(ctx context.Context, ids []string, author, harness, body string, resolve bool) (int, error) {
	body, harness = strings.TrimSpace(body), strings.TrimSpace(harness)
	if len(ids) == 0 || body == "" {
		return 0, invalidComment("Comment IDs and a non-empty reply are required")
	}
	if !validAuthor(author) {
		return 0, invalidComment(fmt.Sprintf("Unknown author %q", author))
	}
	if len(harness) > maxHarness || (harness != "" && author != AuthorAgent) {
		return 0, invalidComment("A harness is an agent's, of 40 characters at most")
	}
	open := 0
	_, err := c.store.Mutate(ctx, func(state *StoredState) error {
		found := make([]int, 0, len(ids))
		for _, id := range ids {
			i, err := findComment(state.Comments, id)
			if err != nil {
				return err
			}
			found = append(found, i)
		}
		now := time.Now().UTC().Format("2006-01-02T15:04:05.000Z")
		for _, i := range found {
			comment := &state.Comments[i]
			comment.Replies = append(comment.Replies, Reply{Author: author, Harness: harness, Body: body, CreatedAt: now})
			switch {
			case resolve:
				comment.Status, comment.ResolvedBy = statusResolved, author
			case author == AuthorReviewer:
				comment.Status, comment.ResolvedBy, comment.SentAt = statusOpen, "", ""
			}
		}
		branch := commentBranch(state.Comments[found[0]])
		for _, comment := range state.Comments {
			if comment.Status == statusOpen && comment.Kind == "" && commentBranch(comment) == branch {
				open++
			}
		}
		return nil
	})
	return open, err
}
