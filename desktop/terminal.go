package main

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"

	"github.com/vmaerten/diffdesk/internal/app"
)

// runTerminal answers the commands that print instead of opening a window.
// It reports false for anything else, which then goes to the app.
func runTerminal(ctx context.Context, args []string, cwd string, stdout, stderr io.Writer) (bool, error) {
	switch {
	case len(args) > 1 && args[0] == "comments" && (args[1] == "resolve" || args[1] == "reopen" || args[1] == "reply"):
		return true, changeComments(ctx, args[1], args[2:], cwd, stdout)
	case len(args) > 0 && args[0] == "comments":
		var options app.ExportOptions
		rest, jsonOutput := withoutFlag(args[1:], "--json")
		rest, all := withoutFlag(rest, "--all")
		rest, code := withoutFlag(rest, "--code")
		options.JSON, options.All, options.Code = jsonOutput, all, code
		request, err := parseLaunch(rest, cwd)
		if err != nil {
			return true, err
		}
		selection := app.Selection{Base: request.base, Target: request.target}
		return true, app.ExportComments(ctx, request.repo, selection, options, stdout, stderr)
	case len(args) > 0 && args[0] == "walkthrough":
		return true, runWalkthrough(ctx, args[1:], cwd, stdout)
	case len(args) > 0 && args[0] == "--version":
		rest, jsonOutput := withoutFlag(args[1:], "--json")
		if len(rest) > 0 {
			return true, fmt.Errorf("--version takes no other option than --json")
		}
		info := app.Build()
		if jsonOutput {
			return true, json.NewEncoder(stdout).Encode(info)
		}
		_, err := fmt.Fprintf(stdout, "diffdesk %s (commit %s; built %s)\n", info.Version, info.Commit, info.BuildDate)
		return true, err
	}
	return false, nil
}

func withoutFlag(args []string, flag string) ([]string, bool) {
	rest := make([]string, 0, len(args))
	found := false
	for _, arg := range args {
		if arg == flag {
			found = true
		} else {
			rest = append(rest, arg)
		}
	}
	return rest, found
}

// changeComments runs `diffdesk comments resolve|reopen <id>…` and
// `reply <id>… <message> [--resolve]`. A comment's ID is all they need, so
// they take no target and no base.
func changeComments(ctx context.Context, verb string, args []string, cwd string, stdout io.Writer) error {
	usage := fmt.Errorf("usage: diffdesk comments %s <id>… [--as reviewer|agent|<harness>] [--repo <path>]", verb)
	if verb == "reply" {
		usage = fmt.Errorf("usage: diffdesk comments reply <id>… <message> [--resolve] [--as reviewer|agent|<harness>] [--repo <path>]")
	}
	var positional, flags []string
	var as string
	resolve := false
	for i := 0; i < len(args); i++ {
		switch arg := args[i]; {
		case arg == "--resolve" && verb == "reply":
			resolve = true
		case arg == "--as" && i+1 < len(args):
			i++
			as = args[i]
		case arg == "--repo" && i+1 < len(args):
			flags = append(flags, arg, args[i+1])
			i++
		case strings.HasPrefix(arg, "-"):
			flags = append(flags, arg)
		default:
			positional = append(positional, arg)
		}
	}
	request, err := parseLaunch(flags, cwd)
	if err != nil {
		return err
	}
	author, harness := commentAuthor(as, os.Getenv)
	if request.base != "" || len(positional) == 0 || (verb == "reply" && len(positional) < 2) {
		return usage
	}
	if verb == "reply" {
		ids, message := positional[:len(positional)-1], positional[len(positional)-1]
		return app.ReplyToComments(ctx, request.repo, ids, author, harness, message, resolve, stdout)
	}
	status := "resolved"
	if verb == "reopen" {
		status = "open"
	}
	for _, id := range positional {
		if err := app.SetCommentStatus(ctx, request.repo, id, status, author, stdout); err != nil {
			return err
		}
	}
	return nil
}

// commentAuthor says who runs the command, and for an agent its harness:
// --as reviewer, agent or a harness name such as codex, or else what the
// harness exports. Nothing found means the reviewer typed it.
func commentAuthor(as string, getenv func(string) string) (author, harness string) {
	switch as {
	case app.AuthorReviewer:
		return app.AuthorReviewer, ""
	case app.AuthorAgent:
		return app.AuthorAgent, detectHarness(getenv)
	case "":
		if harness := detectHarness(getenv); harness != "" {
			return app.AuthorAgent, harness
		}
		return app.AuthorReviewer, ""
	}
	return app.AuthorAgent, as
}

// detectHarness names the agent from what harnesses export: AI_AGENT, such as
// claude-code_2-1-346_agent, then each one's own marker.
func detectHarness(getenv func(string) string) string {
	if agent := getenv("AI_AGENT"); agent != "" {
		name, _, _ := strings.Cut(agent, "_")
		return name
	}
	for _, marker := range []struct{ env, harness string }{
		{"CLAUDECODE", "claude-code"},
		{"CODEX_SANDBOX", "codex"},
		{"CODEX_SANDBOX_NETWORK_DISABLED", "codex"},
		{"GEMINI_CLI", "gemini-cli"},
		{"CURSOR_AGENT", "cursor"},
		{"OPENCODE_CLIENT", "opencode"},
	} {
		if getenv(marker.env) != "" {
			return marker.harness
		}
	}
	return ""
}

const walkthroughUsage = "usage: diffdesk walkthrough hunks|guide|set|show|clear; see diffdesk --help"

// runWalkthrough answers `diffdesk walkthrough <verb>`. Every verb but guide works
// on a comparison, chosen as for `diffdesk comments`.
func runWalkthrough(ctx context.Context, args []string, cwd string, stdout io.Writer) error {
	if len(args) == 0 {
		return fmt.Errorf(walkthroughUsage)
	}
	verb, rest := args[0], args[1:]
	if verb == "guide" {
		if len(rest) > 0 {
			return fmt.Errorf("diffdesk walkthrough guide takes no argument")
		}
		return app.WalkthroughGuide(stdout)
	}
	var source string
	if verb == "set" {
		source, rest = documentArgument(rest)
		if source == "" {
			return fmt.Errorf("usage: diffdesk walkthrough set <file|-> [target] [--repo <path>] [--base <ref>]")
		}
	}
	rest, jsonOutput := withoutFlag(rest, "--json")
	rest, code := withoutFlag(rest, "--code")
	if (jsonOutput || code) && verb != "hunks" {
		return fmt.Errorf("--json and --code apply to diffdesk walkthrough hunks")
	}
	request, err := parseLaunch(rest, cwd)
	if err != nil {
		return err
	}
	selection := app.Selection{Base: request.base, Target: request.target}
	switch verb {
	case "hunks":
		return app.WalkthroughHunks(ctx, request.repo, selection, jsonOutput, code, stdout)
	case "set":
		input := io.Reader(os.Stdin)
		if source != "-" {
			if !filepath.IsAbs(source) {
				source = filepath.Join(cwd, source)
			}
			file, err := os.Open(source)
			if err != nil {
				return err
			}
			defer file.Close()
			input = file
		}
		return app.SetWalkthrough(ctx, request.repo, selection, input, stdout)
	case "show":
		return app.ShowWalkthrough(ctx, request.repo, selection, stdout)
	case "clear":
		return app.ClearWalkthrough(ctx, request.repo, selection, stdout)
	}
	return fmt.Errorf(walkthroughUsage)
}

// documentArgument takes set's first positional argument, the document, and
// leaves the comparison's arguments.
func documentArgument(args []string) (string, []string) {
	for i, arg := range args {
		value := i > 0 && (args[i-1] == "--repo" || args[i-1] == "--base")
		if !value && (arg == "-" || !strings.HasPrefix(arg, "-")) {
			return arg, append(append([]string{}, args[:i]...), args[i+1:]...)
		}
	}
	return "", args
}
