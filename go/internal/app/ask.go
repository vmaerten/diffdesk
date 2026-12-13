package app

import (
	"context"
	"errors"
	"fmt"
	"io"
	"slices"
	"strings"
	"time"
)

const askTimeout = 3 * time.Minute

// askModels are the Claude Code aliases the composer offers; Codex keeps its own.
var askModels = []string{"sonnet", "opus", "haiku"}

// askReadTools let Claude Code look around the checkout, never change it.
const askReadTools = "Read,Grep,Glob"

// The style comes from OVS's dynamic-review skill: a reviewer asks to unblock
// a reading, so the answer leads and stays short enough to read beside the code.
const askSystem = `You answer a code reviewer's question about a change, inside Diffdesk. You may read the repository, never change it.
Answer first, in plain words, then at most two sentences of why: 60 words in all. Cite one or two places you checked as ` + "`path:line`" + `.
No preamble, no headings, no restating the question. When the code does not tell, say so. Answer in the language of the question.`

// askStatus is what the page polls while a branch's question is answered.
type askStatus struct {
	// Running is the ID of the question being answered.
	Running string     `json:"running,omitempty"`
	Agent   string     `json:"agent,omitempty"`
	Failed  *askFailed `json:"failed,omitempty"`
}

type askFailed struct {
	ID    string `json:"id"`
	Agent string `json:"agent"`
	Log   string `json:"log"`
}

// A question runs beside the branch's walkthrough generation, not instead of it.
func askKey(gitDir, branch string) string { return generationKey(gitDir, branch) + "\x00ask" }

// ask has agentID answer the question id, the last reviewer message of its
// thread, and saves the answer as the agent's reply.
func (g *walkthroughGenerations) ask(ctx context.Context, review *Review, store *Store, id, agentID, model string, env []string, dir string) error {
	agent, ok := findAgent(agentID)
	if !ok {
		return fmt.Errorf("Unknown agent %q", agentID)
	}
	if model != "" && (agent.ID != "claude" || !slices.Contains(askModels, model)) {
		return fmt.Errorf("Unknown model %q for %s", model, agent.Label)
	}
	command := lookIn(environmentValue(env, "PATH"), agent.Command)
	if command == "" {
		return fmt.Errorf("%s is not installed: %s is not on your login shell's PATH", agent.Label, agent.Command)
	}
	state, _, err := store.Snapshot()
	if err != nil {
		return err
	}
	i, err := findComment(state.Comments, id)
	if err != nil {
		return err
	}
	if state.Comments[i].Kind != kindQuestion {
		return invalidComment("Only a question can be put to the agent")
	}
	question := review.Comments(ctx, state.Comments[i:i+1])[0]
	request := agentRequest{prompt: questionPrompt(review, question), system: askSystem, tools: askReadTools, model: model}
	if len(request.prompt) > maxGenerationPrompt {
		return fmt.Errorf("This question's file is too large to send: %d KB, %d KB at most", len(request.prompt)/1024, maxGenerationPrompt/1024)
	}
	return g.launch(askKey(review.repo.GitDir, review.CommentBranch), agent, id, "an answer", askTimeout,
		func(ctx context.Context, log io.Writer) error {
			body, used, err := agent.run(ctx, command, dir, env, request, log)
			if err != nil {
				return err
			}
			return (repositoryComments{store: store}).answer(ctx, id, agent.ID, used, body)
		})
}

// questionPrompt carries the thread, where it sits, its file's hunks and what
// the walkthrough says of that file; the agent may read the rest itself.
func questionPrompt(review *Review, question ServedComment) string {
	var text strings.Builder
	text.WriteString("# The thread\n\nOldest first; answer the reviewer's last message.\n\n")
	fmt.Fprintf(&text, "reviewer: %s\n", question.Body)
	for _, reply := range question.Replies {
		fmt.Fprintf(&text, "%s: %s\n", reply.Author, reply.Body)
	}
	text.WriteString("\n# Where\n\n")
	switch {
	case question.Path == "":
		fmt.Fprintf(&text, "The whole change, %s.\n", review.Range)
	case wholeFile(question.Comment):
		fmt.Fprintf(&text, "The whole of %s, in %s.\n", question.Path, review.Range)
	default:
		side := "new"
		if question.Side == "deletions" {
			side = "old, removed"
		}
		fmt.Fprintf(&text, "%s lines %d-%d (%s side), in %s:\n\n", question.Path, question.Start, question.End, side, review.Range)
		for _, line := range question.Code {
			fmt.Fprintf(&text, "  %s\n", line)
		}
	}
	text.WriteString("\n# Changed files\n\n")
	for _, file := range review.Files {
		fmt.Fprintf(&text, "%s\n", file.Path)
	}
	if question.Path == "" {
		return text.String()
	}
	var hunks []hunk
	for _, h := range review.hunks() {
		if h.Path == question.Path {
			hunks = append(hunks, h)
		}
	}
	if len(hunks) > 0 {
		fmt.Fprintf(&text, "\n# The change to %s\n\n%s", question.Path, listHunks(hunks, review.Range, true))
	}
	if stored, err := readWalkthrough(walkthroughPath(review.repo.GitDir, review.CommentBranch)); err == nil && stored != nil {
		var stops strings.Builder
		for _, chapter := range stored.Walkthrough.Chapters {
			for _, stop := range chapter.Stops {
				if slices.ContainsFunc(stop.Hunks, func(id string) bool { return strings.HasPrefix(id, question.Path+"#") }) {
					fmt.Fprintf(&stops, "%s: %s %s\n", stop.Title, stop.Summary, stop.Prose)
				}
			}
		}
		if stops.Len() > 0 {
			fmt.Fprintf(&text, "\n# What the walkthrough says of this file\n\n%s", stops.String())
		}
	}
	return text.String()
}

// answer adds the agent's reply to the question; the question stays open.
func (c repositoryComments) answer(ctx context.Context, id, harness, model, body string) error {
	body = strings.TrimSpace(body)
	if body == "" {
		return errors.New("The agent gave an empty answer")
	}
	_, err := c.store.Mutate(ctx, func(state *StoredState) error {
		i, err := findComment(state.Comments, id)
		if err != nil {
			return err
		}
		if len(model) > maxHarness {
			model = ""
		}
		state.Comments[i].Replies = append(state.Comments[i].Replies, Reply{
			Author: AuthorAgent, Harness: harness, Model: model, Body: body,
			CreatedAt: time.Now().UTC().Format("2006-01-02T15:04:05.000Z"),
		})
		return nil
	})
	return err
}

// makeComment turns a question into a comment, its thread kept: the answer
// showed something to fix.
func (c repositoryComments) makeComment(ctx context.Context, id string) (Comment, error) {
	var saved Comment
	_, err := c.store.Mutate(ctx, func(state *StoredState) error {
		i, err := findComment(state.Comments, id)
		if err != nil {
			return err
		}
		state.Comments[i].Kind = ""
		saved = state.Comments[i]
		return nil
	})
	return saved, err
}

// questionStatus says which question of the branch is being answered, or
// which failed last.
func (g *walkthroughGenerations) questionStatus(gitDir, branch string) askStatus {
	g.mu.Lock()
	job := g.running[askKey(gitDir, branch)]
	g.mu.Unlock()
	if job == nil {
		return askStatus{}
	}
	select {
	case <-job.done:
		if job.err == nil {
			return askStatus{}
		}
		log := job.err.Error()
		if tail := job.log.String(); tail != "" {
			log += "\n\n" + tail
		}
		return askStatus{Failed: &askFailed{ID: job.subject, Agent: job.agent.Label, Log: log}}
	default:
		return askStatus{Running: job.subject, Agent: job.agent.Label}
	}
}
