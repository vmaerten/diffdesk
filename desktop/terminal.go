package main

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"os"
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
	usage := fmt.Errorf("usage: diffdesk comments %s <id>… [--as agent|reviewer] [--repo <path>]", verb)
	if verb == "reply" {
		usage = fmt.Errorf("usage: diffdesk comments reply <id>… <message> [--resolve] [--as agent|reviewer] [--repo <path>]")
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
	author, err := commentAuthor(as)
	if err != nil {
		return err
	}
	if request.base != "" || len(positional) == 0 || (verb == "reply" && len(positional) < 2) {
		return usage
	}
	if verb == "reply" {
		ids, message := positional[:len(positional)-1], positional[len(positional)-1]
		return app.ReplyToComments(ctx, request.repo, ids, author, message, resolve, stdout)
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

// commentAuthor is --as, or the agent when the command runs inside one: Claude
// Code sets CLAUDECODE, and other agents AI_AGENT.
func commentAuthor(as string) (string, error) {
	switch {
	case as == app.AuthorAgent || as == app.AuthorReviewer:
		return as, nil
	case as != "":
		return "", fmt.Errorf("--as takes agent or reviewer, not %q", as)
	case os.Getenv("CLAUDECODE") == "1" || os.Getenv("AI_AGENT") != "":
		return app.AuthorAgent, nil
	}
	return app.AuthorReviewer, nil
}
