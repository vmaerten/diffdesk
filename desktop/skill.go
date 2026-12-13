package main

import (
	_ "embed"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
)

// skillDocument teaches an agent to open the review and work through its
// comments. The details stay in `diffdesk --help` and `walkthrough guide`, which
// follow the installed version.
//
//go:embed skill.md
var skillDocument string

// skillMarker starts the line saying Diffdesk wrote the file. A file without it
// is the user's: Diffdesk neither rewrites nor removes it.
const skillMarker = "<!-- Installed by Diffdesk"

type skillAgent struct {
	id, label string
	// config is the agent's own folder under the home directory; the agent
	// counts as found when it exists.
	config string
}

var skillAgents = []skillAgent{
	{id: "claude", label: "Claude Code", config: ".claude"},
	{id: "codex", label: "Codex", config: ".codex"},
}

func (agent skillAgent) dir(home string) string {
	return filepath.Join(home, agent.config, "skills", "diffdesk")
}

func (agent skillAgent) file(home string) string {
	return filepath.Join(agent.dir(home), "SKILL.md")
}

const (
	skillMissing   = "missing"
	skillInstalled = "installed"
	skillEdited    = "edited"
)

// skillStatus is one agent's row in Settings → Agent.
type skillStatus struct {
	ID    string `json:"id"`
	Label string `json:"label"`
	// Path is home-relative, as the row shows it: ~/.claude/skills/diffdesk.
	Path  string `json:"path"`
	Found bool   `json:"found"`
	State string `json:"state"`
}

func skillStatuses(home string) ([]skillStatus, error) {
	statuses := make([]skillStatus, 0, len(skillAgents))
	for _, agent := range skillAgents {
		state, _, err := readSkill(agent.file(home))
		if err != nil {
			return nil, err
		}
		_, err = os.Stat(filepath.Join(home, agent.config))
		statuses = append(statuses, skillStatus{
			ID:    agent.id,
			Label: agent.label,
			Path:  filepath.Join("~", agent.config, "skills", "diffdesk"),
			Found: err == nil,
			State: state,
		})
	}
	return statuses, nil
}

// readSkill says whose the installed file is, and returns its text.
func readSkill(path string) (string, string, error) {
	raw, err := os.ReadFile(path)
	if errors.Is(err, fs.ErrNotExist) {
		return skillMissing, "", nil
	}
	if err != nil {
		return "", "", err
	}
	if !strings.Contains(string(raw), skillMarker) {
		return skillEdited, string(raw), nil
	}
	return skillInstalled, string(raw), nil
}

func findSkillAgent(id string) (skillAgent, error) {
	for _, agent := range skillAgents {
		if agent.id == id {
			return agent, nil
		}
	}
	return skillAgent{}, fmt.Errorf("unknown agent %q", id)
}

func installSkill(home, id string) error {
	agent, err := findSkillAgent(id)
	if err != nil {
		return err
	}
	path := agent.file(home)
	state, _, err := readSkill(path)
	if err != nil {
		return err
	}
	if state == skillEdited {
		return fmt.Errorf("%s was not written by Diffdesk: remove it first", path)
	}
	if err := os.MkdirAll(agent.dir(home), 0o755); err != nil {
		return err
	}
	return os.WriteFile(path, []byte(skillDocument), 0o644)
}

func removeSkill(home, id string) error {
	agent, err := findSkillAgent(id)
	if err != nil {
		return err
	}
	state, _, err := readSkill(agent.file(home))
	if err != nil || state == skillMissing {
		return err
	}
	if state == skillEdited {
		return fmt.Errorf("%s was not written by Diffdesk: it stays", agent.file(home))
	}
	if err := os.Remove(agent.file(home)); err != nil {
		return err
	}
	// Left in place when the user put other files there.
	os.Remove(agent.dir(home))
	return nil
}

// refreshSkills rewrites each skill Diffdesk installed that an earlier version
// wrote, so an update of the app updates the skill.
func refreshSkills(home string) {
	for _, agent := range skillAgents {
		state, text, err := readSkill(agent.file(home))
		if err == nil && state == skillInstalled && text != skillDocument {
			// Best effort: a skill left as it was still works.
			os.WriteFile(agent.file(home), []byte(skillDocument), 0o644)
		}
	}
}

func (d *desktopApp) SkillStatus() ([]skillStatus, error) {
	home, err := os.UserHomeDir()
	if err != nil {
		return nil, err
	}
	return skillStatuses(home)
}

// InstallSkill writes the skill for the agent and returns every agent's status.
func (d *desktopApp) InstallSkill(id string) ([]skillStatus, error) {
	home, err := os.UserHomeDir()
	if err != nil {
		return nil, err
	}
	if err := installSkill(home, id); err != nil {
		return nil, err
	}
	return skillStatuses(home)
}

// RemoveSkill deletes the skill Diffdesk wrote for the agent and returns every agent's status.
func (d *desktopApp) RemoveSkill(id string) ([]skillStatus, error) {
	home, err := os.UserHomeDir()
	if err != nil {
		return nil, err
	}
	if err := removeSkill(home, id); err != nil {
		return nil, err
	}
	return skillStatuses(home)
}

// OpenAgentSettings is Install Agent Skill… in the command palette.
func (d *desktopApp) OpenAgentSettings() { d.openSettingsPane("agent") }

// SkillDocument is the text Install writes, for Show SKILL.md.
func (d *desktopApp) SkillDocument() string { return skillDocument }
