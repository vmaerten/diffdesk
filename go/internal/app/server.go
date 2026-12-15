package app

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"mime"
	"net/http"
	"net/url"
	"os"
	"strconv"
	"strings"
	"time"
)

type Server struct {
	repo         Repository
	id           string
	store        *Store
	assets       fs.FS
	lsp          *languageServers
	walkthroughs *walkthroughGenerations
}

func reply(w http.ResponseWriter, status int, body any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(body)
}
func fail(w http.ResponseWriter, status int, err error) {
	reply(w, status, map[string]string{"error": err.Error()})
}
func failComment(w http.ResponseWriter, err error) {
	status := http.StatusInternalServerError
	var invalid invalidComment
	if errors.As(err, &invalid) {
		status = http.StatusBadRequest
	} else if errors.Is(err, errCommentMissing) {
		status = http.StatusNotFound
	}
	fail(w, status, err)
}
func allowedName(raw string) bool {
	u, err := url.Parse(raw)
	// The desktop document's wails://localhost names localhost too.
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") {
		return false
	}
	switch strings.ToLower(u.Hostname()) {
	case "localhost", "127.0.0.1", "::1":
		return true
	}
	return false
}
func decode(w http.ResponseWriter, r *http.Request, body any) error {
	r.Body = http.MaxBytesReader(w, r.Body, 2*1024*1024)
	decoder := json.NewDecoder(r.Body)
	if err := decoder.Decode(body); err != nil {
		return fmt.Errorf("Invalid JSON body: %w", err)
	}
	if err := decoder.Decode(new(any)); err != io.EOF {
		return fmt.Errorf("Expected one JSON object")
	}
	return nil
}
func (s *Server) selection(r *http.Request) (Selection, error) {
	q := r.URL.Query()
	for _, key := range []string{"base", "target", "commit"} {
		if q.Has(key) && !validRef(q.Get(key)) {
			return Selection{}, fmt.Errorf("Invalid %s ref", key)
		}
	}
	return Selection{Base: q.Get("base"), Target: q.Get("target"), Commit: q.Get("commit"), Committed: q.Has("committed"), IncludeUntracked: q.Has("untracked"), IgnoreWhitespace: q.Get("w") == "1"}, nil
}
func allowedRequest(w http.ResponseWriter, r *http.Request) bool {
	if !allowedName("http://" + r.Host) {
		fail(w, 403, fmt.Errorf("unexpected Host header"))
		return false
	}
	if origin, ok := r.Header["Origin"]; r.Method != "GET" && ok && (len(origin) != 1 || !allowedName(origin[0])) {
		fail(w, 403, fmt.Errorf("unexpected Origin header"))
		return false
	}
	// Any page, including one on another localhost port, can POST text or a form
	// without a preflight. Every write here carries JSON, which it cannot.
	if r.Method == "POST" || r.Method == "PATCH" || r.Method == "PUT" {
		if media, _, err := mime.ParseMediaType(r.Header.Get("Content-Type")); err != nil || media != "application/json" {
			fail(w, 415, fmt.Errorf("expected a JSON body"))
			return false
		}
	}
	return true
}
func (s *Server) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if !allowedRequest(w, r) {
		return
	}
	prefix := "/r/" + s.id
	if r.URL.Path == prefix || r.URL.Path == prefix+"/" {
		if r.Method == "GET" {
			s.static(w, r, "index.html")
			return
		}
	}
	if !strings.HasPrefix(r.URL.Path, prefix+"/api/") {
		if r.Method == "GET" && strings.HasPrefix(r.URL.Path, "/assets/") {
			s.static(w, r, strings.TrimPrefix(r.URL.Path, "/"))
			return
		}
		fail(w, 404, fmt.Errorf("not found"))
		return
	}
	selection, err := s.selection(r)
	if err != nil {
		fail(w, 400, err)
		return
	}
	route := strings.TrimPrefix(r.URL.Path, prefix+"/api/")
	// Only routes that read a comparison pay for Git. Every reader uses this result.
	var review *Review
	if (r.Method == "GET" && (route == "diff" || route == "diff-files" || route == "comments")) || (route == "comments" && (r.Method == "POST" || r.Method == "PATCH")) || ((route == "walkthrough/generate" || route == "comments/ask") && r.Method == "POST") {
		review, err = s.repo.Resolve(r.Context(), selection)
		if err != nil {
			fail(w, 422, err)
			return
		}
	}
	switch {
	case route == "image" && r.Method == "GET":
		q := r.URL.Query()
		source, err := s.repo.imageSource(r.Context(), q.Get("revision"), q.Get("path"))
		var data []byte
		if err == nil {
			data, err = source.read(r.Context())
		}
		if err != nil {
			fail(w, 404, fmt.Errorf("Image preview unavailable"))
			return
		}
		w.Header().Set("Content-Type", imageType(q.Get("path")))
		w.Header().Set("Content-Length", strconv.Itoa(len(data)))
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("X-Content-Type-Options", "nosniff")
		w.Header().Set("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; sandbox")
		w.WriteHeader(200)
		_, _ = w.Write(data)
	case route == "lsp" && r.Method == "GET" && s.lsp != nil:
		revision := r.URL.Query().Get("revision")
		if revision != "" && !objectIDRE.MatchString(revision) {
			fail(w, 400, fmt.Errorf("Expected a full commit ID"))
			return
		}
		scope := s
		s.lsp.mu.Lock()
		enabled := s.lsp.config.Enabled
		s.lsp.mu.Unlock()
		if revision != "" && enabled {
			scope, err = s.intelligenceScope(r.Context(), revision)
			if err != nil {
				fail(w, 422, err)
				return
			}
		}
		status := s.lsp.status(scope.repo.Path, scope.chartTemplates(r.Context()))
		status.Workspace = &intelligenceWorkspace{Kind: "working-tree", Path: s.repo.Path}
		if revision != "" {
			status.Workspace = &intelligenceWorkspace{Kind: "revision", Revision: revision}
			if enabled {
				status.Workspace.Path = scope.repo.Path
			}
		}
		reply(w, 200, status)
	case route == "lsp/install" && r.Method == "POST" && s.lsp != nil:
		var body struct {
			Language string `json:"language"`
			Manager  string `json:"manager"`
		}
		if err := decode(w, r, &body); err != nil {
			fail(w, 400, err)
			return
		}
		if err := s.lsp.install(s.repo.Path, body.Language, body.Manager); err != nil {
			fail(w, 409, err)
			return
		}
		reply(w, 202, struct{}{})
	case (route == "lsp/symbol" || route == "lsp/references") && r.Method == "GET" && s.lsp != nil:
		q := r.URL.Query()
		revision := q.Get("revision")
		if revision != "" && !objectIDRE.MatchString(revision) {
			fail(w, 400, fmt.Errorf("Expected a full commit ID"))
			return
		}
		line, lineErr := strconv.Atoi(q.Get("line"))
		character, characterErr := strconv.Atoi(q.Get("character"))
		query := symbolQuery{Path: q.Get("path"), Line: line, Character: character, Token: q.Get("token")}
		if lineErr != nil || characterErr != nil || !query.valid() {
			fail(w, 400, fmt.Errorf("A path, line, character and identifier token are required"))
			return
		}
		ctx, cancel := context.WithTimeout(r.Context(), lspQueryTimeout)
		defer cancel()
		scope, err := s.intelligenceScope(ctx, revision)
		if err != nil {
			fail(w, 422, err)
			return
		}
		var answer any
		if route == "lsp/symbol" {
			answer, err = scope.symbol(ctx, query)
		} else {
			answer, err = scope.references(ctx, query)
		}
		if err != nil {
			status := 422
			if errors.Is(err, errStaleSymbol) {
				status = 409
			}
			fail(w, status, err)
			return
		}
		reply(w, 200, answer)
	case route == "refs" && r.Method == "GET":
		refs, err := s.repo.refs(r.Context())
		if err != nil {
			fail(w, 422, err)
			return
		}
		trunk, err := s.repo.trunk(r.Context())
		if err != nil {
			fail(w, 422, err)
			return
		}
		branch, err := s.repo.currentBranch(r.Context())
		if err != nil {
			fail(w, 422, err)
			return
		}
		reply(w, 200, map[string]any{"refs": refs, "trunk": trunk, "branch": branch})
	case route == "commits" && r.Method == "GET":
		base, err := s.repo.resolveBase(r.Context(), selection.Base, selection.Target)
		if err != nil {
			fail(w, 422, err)
			return
		}
		target := "HEAD"
		if base.Branch != nil {
			target = *base.Branch
		}
		commits, err := s.repo.commits(r.Context(), base.Ref, target)
		if err != nil {
			fail(w, 422, err)
			return
		}
		reply(w, 200, map[string]any{"commits": commits})
	case route == "pull-request" && r.Method == "GET":
		branch := r.URL.Query().Get("branch")
		if !validRef(branch) {
			fail(w, 400, fmt.Errorf("Invalid branch"))
			return
		}
		status, err := s.repo.pullRequest(r.Context(), branch)
		if err != nil {
			fail(w, 422, err)
			return
		}
		reply(w, 200, status)
	case route == "diff" && r.Method == "GET":
		if err := review.attachImages(r.Context(), s.id); err != nil {
			fail(w, 422, err)
			return
		}
		if s.lsp != nil && review.Comparison.After == nil {
			s.lsp.changed(s.repo.Path, review.Files)
		}
		state, notice, err := s.store.Snapshot()
		if err != nil {
			fail(w, 500, err)
			return
		}
		viewed := ViewedMap{}
		for _, file := range review.Files {
			hash, ok := state.Viewed[viewedRange(review.Range, selection.IgnoreWhitespace)][file.Path]
			if ok && file.Hash != nil && hash != nil && *file.Hash == *hash {
				viewed[file.Path] = hash
			}
		}
		walkthrough, err := review.walkthrough()
		if err != nil {
			// An unreadable walkthrough must not take the diff down with it.
			message := err.Error()
			if review.Notice != nil {
				message = *review.Notice + " — " + message
			}
			review.Notice = &message
		}
		messages := []string{}
		if notice != nil {
			messages = append(messages, *notice)
		}
		if review.Notice != nil {
			messages = append(messages, *review.Notice)
		}
		if len(messages) > 0 {
			joined := strings.Join(messages, " — ")
			notice = &joined
		}
		reply(w, 200, map[string]any{
			"comparison": review.Comparison, "repo": map[string]string{"id": s.id, "path": s.repo.Path},
			"base": review.Resolution,
			"head": map[string]any{"branch": review.Branch, "sha": review.Head}, "target": map[string]any{"ref": review.Target, "workingTree": review.Comparison.After == nil},
			"commit": review.Commit, "range": review.Range, "state": map[string]any{"operation": review.Operation, "conflicted": review.Conflicted},
			"untracked": review.Untracked, "untrackedIncluded": review.UntrackedIncluded, "files": review.Files, "totals": review.Totals,
			"viewed": viewed, "comments": review.Comments(r.Context(), review.branchComments(state.Comments)), "commentBranch": review.CommentBranch, "notice": notice, "patch": review.Patch,
			"walkthrough": walkthrough,
		})
	case route == "diff-files" && r.Method == "GET":
		q := r.URL.Query()
		if q.Get("path") == "" || q.Get("hash") == "" {
			fail(w, 400, fmt.Errorf("Missing path or expected file hash"))
			return
		}
		if !validPath(q.Get("path")) {
			fail(w, 422, fmt.Errorf("Unsupported file path"))
			return
		}
		expected, _ := json.Marshal(review.Comparison)
		if q.Has("comparison") && q.Get("comparison") != string(expected) {
			fail(w, 409, changed())
			return
		}
		files, err := review.Context(r.Context(), q.Get("path"), q.Get("hash"))
		if err != nil {
			status := 422
			if strings.Contains(err.Error(), "refresh") {
				status = 409
			}
			fail(w, status, err)
			return
		}
		reply(w, 200, files)
	case route == "viewed" && r.Method == "POST":
		var body struct {
			Range  string  `json:"range"`
			Path   string  `json:"path"`
			Hash   *string `json:"hash"`
			Viewed *bool   `json:"viewed"`
			Clear  bool    `json:"clear"`
		}
		if err := decode(w, r, &body); err != nil {
			fail(w, 400, err)
			return
		}
		if body.Range == "" || (!body.Clear && (!validPath(body.Path) || body.Viewed == nil)) {
			fail(w, 400, fmt.Errorf("A range, path and viewed boolean are required"))
			return
		}
		body.Range = viewedRange(body.Range, selection.IgnoreWhitespace)
		state, err := s.store.Mutate(r.Context(), func(state *StoredState) error {
			if state.Viewed[body.Range] == nil || body.Clear {
				state.Viewed[body.Range] = ViewedMap{}
			}
			if !body.Clear {
				if *body.Viewed {
					state.Viewed[body.Range][body.Path] = body.Hash
				} else {
					delete(state.Viewed[body.Range], body.Path)
				}
			}
			return nil
		})
		if err != nil {
			fail(w, 500, err)
			return
		}
		reply(w, 200, map[string]any{"viewed": state.Viewed[body.Range]})
	case route == "comments" && r.Method == "POST":
		var c Comment
		if err := decode(w, r, &c); err != nil {
			fail(w, 400, err)
			return
		}
		created, err := (repositoryComments{store: s.store}).create(r.Context(), review, c)
		if err != nil {
			failComment(w, err)
			return
		}
		reply(w, 200, created)
	case route == "comments" && r.Method == "PATCH":
		var body struct {
			ID   string `json:"id"`
			Body string `json:"body"`
		}
		if err := decode(w, r, &body); err != nil {
			fail(w, 400, err)
			return
		}
		saved, err := (repositoryComments{store: s.store}).edit(r.Context(), review, body.ID, body.Body)
		if err != nil {
			failComment(w, err)
			return
		}
		reply(w, 200, map[string]any{"comment": saved})
	case route == "state" && r.Method == "GET":
		// Polled by the window: a reply written from the terminal changes the file.
		modified := ""
		if info, err := os.Stat(s.store.path); err == nil {
			modified = strconv.FormatInt(info.ModTime().UnixNano(), 10)
		}
		reply(w, 200, map[string]string{"modified": modified})
	case route == "comments" && r.Method == "GET":
		state, _, err := s.store.Snapshot()
		if err != nil {
			fail(w, 500, err)
			return
		}
		reply(w, 200, map[string]any{"comments": review.Comments(r.Context(), review.branchComments(state.Comments)), "commentBranch": review.CommentBranch})
	case (route == "comments/resolve" || route == "comments/reopen") && r.Method == "POST":
		var body struct {
			ID string `json:"id"`
		}
		if err := decode(w, r, &body); err != nil {
			fail(w, 400, err)
			return
		}
		status, by := statusResolved, AuthorReviewer
		if route == "comments/reopen" {
			status, by = statusOpen, ""
		}
		saved, err := (repositoryComments{store: s.store}).setStatus(r.Context(), body.ID, status, by)
		if err != nil {
			failComment(w, err)
			return
		}
		reply(w, 200, map[string]any{"comment": saved})
	case route == "comments/reply" && r.Method == "POST":
		var body struct {
			ID   string `json:"id"`
			Body string `json:"body"`
		}
		if err := decode(w, r, &body); err != nil {
			fail(w, 400, err)
			return
		}
		comments := repositoryComments{store: s.store}
		if _, err := comments.reply(r.Context(), []string{body.ID}, AuthorReviewer, "", body.Body, false); err != nil {
			failComment(w, err)
			return
		}
		state, _, err := s.store.Snapshot()
		if err != nil {
			fail(w, 500, err)
			return
		}
		i, err := findComment(state.Comments, body.ID)
		if err != nil {
			failComment(w, err)
			return
		}
		reply(w, 200, map[string]any{"comment": state.Comments[i]})
	case route == "agents" && r.Method == "GET":
		found, err := agents(r.Context(), s.repo.Path)
		if err != nil {
			// Without Rex the window offers Copy all alone.
			reply(w, 200, map[string]any{"available": false, "agents": []Agent{}, "error": err.Error()})
			return
		}
		reply(w, 200, map[string]any{"available": true, "agents": found})
	case route == "agents/send" && r.Method == "POST":
		var body struct {
			Block string   `json:"block"`
			Text  string   `json:"text"`
			IDs   []string `json:"ids"`
		}
		if err := decode(w, r, &body); err != nil {
			fail(w, 400, err)
			return
		}
		if body.Block == "" || strings.TrimSpace(body.Text) == "" || len(body.IDs) == 0 {
			fail(w, 400, fmt.Errorf("An agent, a text and comment IDs are required"))
			return
		}
		if err := sendToAgent(r.Context(), body.Block, body.Text); err != nil {
			fail(w, 409, err)
			return
		}
		sent, err := (repositoryComments{store: s.store}).markSent(r.Context(), body.IDs, time.Now())
		if err != nil {
			fail(w, 500, err)
			return
		}
		reply(w, 200, map[string]any{"comments": sent})
	case route == "walkthrough/read" && r.Method == "POST":
		var body struct {
			Branch    string `json:"branch"`
			CreatedAt string `json:"createdAt"`
			Read      []int  `json:"read"`
		}
		if err := decode(w, r, &body); err != nil {
			fail(w, 400, err)
			return
		}
		if body.Branch == "" || body.CreatedAt == "" || body.Read == nil {
			fail(w, 400, fmt.Errorf("A branch, createdAt and read list are required"))
			return
		}
		if err := markRead(s.repo.GitDir, body.Branch, body.CreatedAt, body.Read); err != nil {
			fail(w, 500, err)
			return
		}
		reply(w, 200, map[string]any{"read": body.Read})
	case route == "walkthrough/sessions" && r.Method == "GET":
		sessions := findSessions(agentHome(), s.repo.Path, time.Now())
		if sessions == nil {
			sessions = []agentSession{}
		}
		reply(w, 200, map[string]any{"sessions": sessions})
	case route == "walkthrough/generate" && s.walkthroughs != nil && s.lsp != nil:
		// The agents' CLIs are found like the language servers, by the login shell.
		env := s.lsp.env(s.repo.Path)
		branch := r.URL.Query().Get("branch")
		switch r.Method {
		case "GET":
		case "POST":
			var body generationRequest
			if err := decode(w, r, &body); err != nil {
				fail(w, 400, err)
				return
			}
			if err := s.walkthroughs.start(review, body, env, s.repo.Path); err != nil {
				fail(w, 422, err)
				return
			}
			branch = review.CommentBranch
		case "DELETE":
			s.walkthroughs.cancel(s.repo.GitDir, branch)
		default:
			fail(w, 405, fmt.Errorf("method not allowed"))
			return
		}
		reply(w, 200, s.walkthroughs.status(s.repo.GitDir, branch, env))
	case route == "comments/make-comment" && r.Method == "POST":
		var body struct {
			ID string `json:"id"`
		}
		if err := decode(w, r, &body); err != nil {
			fail(w, 400, err)
			return
		}
		saved, err := (repositoryComments{store: s.store}).makeComment(r.Context(), body.ID)
		if err != nil {
			failComment(w, err)
			return
		}
		reply(w, 200, map[string]any{"comment": saved})
	case route == "comments/ask" && s.walkthroughs != nil && s.lsp != nil:
		branch := r.URL.Query().Get("branch")
		switch r.Method {
		case "GET":
		case "POST":
			var body struct {
				ID    string `json:"id"`
				Agent string `json:"agent"`
				Model string `json:"model"`
			}
			if err := decode(w, r, &body); err != nil {
				fail(w, 400, err)
				return
			}
			if err := s.walkthroughs.ask(r.Context(), review, s.store, body.ID, body.Agent, body.Model, s.lsp.env(s.repo.Path), s.repo.Path); err != nil {
				var invalid invalidComment
				if errors.As(err, &invalid) || errors.Is(err, errCommentMissing) {
					failComment(w, err)
				} else {
					fail(w, 422, err)
				}
				return
			}
			branch = review.CommentBranch
		case "DELETE":
			s.walkthroughs.cancelKey(askKey(s.repo.GitDir, branch))
		default:
			fail(w, 405, fmt.Errorf("method not allowed"))
			return
		}
		reply(w, 200, s.walkthroughs.questionStatus(s.repo.GitDir, branch))
	case route == "comments" && r.Method == "DELETE":
		comments, err := (repositoryComments{store: s.store}).remove(r.Context(), r.URL.Query().Get("id"))
		if err != nil {
			failComment(w, err)
			return
		}
		reply(w, 200, map[string]any{"comments": comments})
	default:
		fail(w, 404, fmt.Errorf("not found"))
	}
}
func (s *Server) static(w http.ResponseWriter, r *http.Request, name string) {
	if s.assets == nil || !fs.ValidPath(name) {
		fail(w, 404, fmt.Errorf("not found"))
		return
	}
	file, err := s.assets.Open(name)
	if err != nil {
		fail(w, 404, fmt.Errorf("not found"))
		return
	}
	defer file.Close()
	stat, err := file.Stat()
	if err != nil || stat.IsDir() {
		fail(w, 404, fmt.Errorf("not found"))
		return
	}
	w.Header().Set("Cache-Control", "no-cache")
	http.ServeContent(w, r, name, stat.ModTime(), file.(io.ReadSeeker))
}
