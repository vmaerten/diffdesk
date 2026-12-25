package main

import (
	"context"
	"flag"
	"fmt"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/wailsapp/wails/v3/pkg/application"
)

const help = `diffdesk — review the PR you are about to open, without opening it (macOS)

Usage:
  diffdesk [target] [--repo <path>] [--base <ref>]
  diffdesk comments [target] [--repo <path>] [--base <ref>] [--json] [--all] [--code]
  diffdesk comments resolve|reopen <id>… [--as <who>] [--repo <path>]
  diffdesk comments reply <id>… <message> [--resolve] [--as <who>] [--repo <path>]
  diffdesk walkthrough hunks|show|clear [target] [--repo <path>] [--base <ref>]
  diffdesk walkthrough set <file|-> [target] [--repo <path>] [--base <ref>]
  diffdesk walkthrough guide

  target     Branch or revision; defaults to the checkout and its working tree.
  comments   Print this comparison's comments for an agent: ID, path:lines and
             text, with only the lines the file no longer has, or all of them
             with --code; JSON with --json; resolved ones only with --all. Use
             refs/heads/<name> for a branch named comments, resolve, reopen
             or reply.
  resolve    Close a comment and keep it; reopen brings it back. <id> is a
             comment ID or any unique prefix of 4 characters or more.
  reply      Answer comments in the window's thread; --resolve closes them too.
             A reviewer's reply reopens them. Run from an agent, it signs with
             the harness found in AI_AGENT or its own variables, such as
             claude-code or codex; --as reviewer, agent or a harness chooses.
  walkthrough
             A tour of the change for its reviewer, written by an agent: guide
             prints how; hunks lists the IDs to cite, with their code with
             --code and as JSON with --json; set checks a document against the
             comparison and saves it for the branch; show prints it; clear
             deletes it.

Options:
  --repo <path>  Repository to review (default: current directory)
  --base <rev>   Compare against <rev> instead of the automatically resolved base
  --version      Print version and build metadata, as JSON with --json
  -h, --help     Show this help

Opens the review in the Diffdesk window, in place of the one shown, then returns
to the terminal.
Relative paths are resolved from the calling terminal, including later launches.
Cmd+O opens another repository; Cmd+W closes the review; Cmd+R reloads; Cmd+Q quits.
Comments and Viewed live in each checkout's .git/ghl/state.json, walkthroughs
in .git/ghl/walkthroughs.
ghl is the same command, under the app's former name.
`

type launch struct {
	repo, base, target string
}

func (request launch) arguments() []string {
	args := []string{"--repo", request.repo}
	if request.base != "" {
		args = append(args, "--base", request.base)
	}
	if request.target != "" {
		args = append(args, request.target)
	}
	return args
}

// Deliveries from other processes are untrusted input; accept only this small CLI surface.
func parseLaunch(args []string, cwd string) (launch, error) {
	result := launch{repo: cwd}
	if !filepath.IsAbs(cwd) {
		return result, fmt.Errorf("the calling directory must be absolute")
	}
	positional := false
	for i := 0; i < len(args); i++ {
		arg := args[i]
		if !positional && (arg == "--help" || arg == "-h") {
			return result, flag.ErrHelp
		}
		if !positional && arg == "--" {
			positional = true
			continue
		}
		if !positional && strings.HasPrefix(arg, "-") {
			name, value, inline := strings.Cut(arg, "=")
			if name != "--repo" && name != "--base" {
				return result, fmt.Errorf("unknown option %q; use --help", arg)
			}
			if !inline {
				i++
				if i == len(args) {
					return result, fmt.Errorf("%s needs a value", name)
				}
				value = args[i]
			}
			if value == "" || strings.HasPrefix(value, "-") || strings.ContainsRune(value, 0) {
				return result, fmt.Errorf("invalid value for %s", name)
			}
			if name == "--repo" {
				result.repo = value
			} else {
				result.base = value
			}
			continue
		}
		if arg == "" || strings.HasPrefix(arg, "-") || strings.ContainsRune(arg, 0) || result.target != "" {
			return result, fmt.Errorf("unexpected target %q", arg)
		}
		result.target = arg
	}
	if !filepath.IsAbs(result.repo) {
		result.repo = filepath.Join(cwd, result.repo)
	}
	result.repo = filepath.Clean(result.repo)
	return result, nil
}

type desktopApp struct {
	app    *application.App
	window *application.WebviewWindow
	// The file menu's Viewed box, ticked for each file it opens on.
	viewedItem *application.MenuItem
	mu         sync.RWMutex
	backend    *reviewBackend
	requests   chan launch
	ready      sync.Once
	tabs       reviewTabs
	settings   *settingsStore
	updater    *nativeUpdater
	// The acceptance tests' script, run in every window; empty in normal launches.
	probe string
	// One Settings window, however fast Cmd+, repeats.
	opening sync.Mutex
}

func (d *desktopApp) startup(app *application.App, window *application.WebviewWindow) {
	d.mu.Lock()
	d.app, d.window = app, window
	d.mu.Unlock()
}

func (d *desktopApp) native() (*application.App, *application.WebviewWindow) {
	d.mu.RLock()
	defer d.mu.RUnlock()
	return d.app, d.window
}

// reveal brings the window back from the Dock or behind other apps.
func (d *desktopApp) reveal() {
	if _, window := d.native(); window != nil {
		window.UnMinimise()
		window.Show()
		window.Focus()
	}
}

// enqueue queues a request for the window without waiting for it to open.
func enqueue(requests chan<- launch, request launch) error {
	select {
	case requests <- request:
		return nil
	default:
		return fmt.Errorf("too many pending openings; retry")
	}
}

// process runs until the app exits: Wails never cancels its context.
func (d *desktopApp) process(ctx context.Context) {
	for request := range d.requests {
		work, cancel := context.WithTimeout(ctx, 30*time.Second)
		route, checkout, err := d.backend.open(work, request)
		cancel()
		if err != nil {
			d.showError(err)
			continue
		}
		d.publish(d.tabs.open(route, checkout))
		d.reveal()
	}
}

func (d *desktopApp) publish(state tabSnapshot) tabSnapshot {
	if app, _ := d.native(); app != nil {
		app.Event.Emit("desktop:tabs", state)
	}
	return state
}

func (d *desktopApp) chooseRepository() {
	app, window := d.native()
	if app == nil {
		return
	}
	path, err := app.Dialog.OpenFile().SetTitle("Open a Git repository").CanChooseFiles(false).
		CanChooseDirectories(true).AttachToWindow(window).PromptForSingleSelection()
	if err != nil {
		d.showError(err)
		return
	}
	if path != "" {
		if err := enqueue(d.requests, launch{repo: path}); err != nil {
			d.showError(err)
		}
	}
}

func (d *desktopApp) showError(err error) {
	fmt.Println("diffdesk:", err)
	if app, window := d.native(); app != nil {
		d.reveal()
		app.Dialog.Error().SetTitle("Could not open repository").SetMessage(err.Error()).AttachToWindow(window).Show()
	}
}
