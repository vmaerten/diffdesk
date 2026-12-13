package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestSkillInstallation(t *testing.T) {
	home := t.TempDir()
	if err := os.Mkdir(filepath.Join(home, ".claude"), 0o755); err != nil {
		t.Fatal(err)
	}
	status := func() map[string]skillStatus {
		t.Helper()
		statuses, err := skillStatuses(home)
		if err != nil {
			t.Fatal(err)
		}
		byID := map[string]skillStatus{}
		for _, status := range statuses {
			byID[status.ID] = status
		}
		return byID
	}
	if got := status(); !got["claude"].Found || got["codex"].Found || got["claude"].State != skillMissing {
		t.Fatalf("before install: %+v", got)
	}

	if err := installSkill(home, "claude"); err != nil {
		t.Fatal(err)
	}
	file := filepath.Join(home, ".claude", "skills", "diffdesk", "SKILL.md")
	if raw, err := os.ReadFile(file); err != nil || string(raw) != skillDocument {
		t.Fatalf("installed %q, %v", raw, err)
	}
	if got := status()["claude"]; got.State != skillInstalled || got.Path != "~/.claude/skills/diffdesk" {
		t.Fatalf("after install: %+v", got)
	}

	// An earlier version's skill is rewritten at launch; one the user took over stays.
	old := strings.Replace(skillDocument, "Diffdesk shows", "Diffdesk showed", 1)
	if err := os.WriteFile(file, []byte(old), 0o644); err != nil {
		t.Fatal(err)
	}
	refreshSkills(home)
	if raw, _ := os.ReadFile(file); string(raw) != skillDocument {
		t.Fatal("an outdated skill was not rewritten")
	}
	mine := "---\nname: diffdesk\n---\nMy own rules.\n"
	if err := os.WriteFile(file, []byte(mine), 0o644); err != nil {
		t.Fatal(err)
	}
	refreshSkills(home)
	if raw, _ := os.ReadFile(file); string(raw) != mine {
		t.Fatal("refresh rewrote the user's own skill")
	}
	if got := status()["claude"]; got.State != skillEdited {
		t.Fatalf("user's file: %+v", got)
	}
	if installSkill(home, "claude") == nil || removeSkill(home, "claude") == nil {
		t.Fatal("install or remove replaced the user's own skill")
	}
	if raw, _ := os.ReadFile(file); string(raw) != mine {
		t.Fatal("the user's own skill changed")
	}

	if err := os.WriteFile(file, []byte(skillDocument), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := removeSkill(home, "claude"); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Dir(file)); !os.IsNotExist(err) {
		t.Fatalf("remove left the skill folder: %v", err)
	}
	if err := removeSkill(home, "claude"); err != nil {
		t.Fatalf("removing a missing skill: %v", err)
	}
	if installSkill(home, "cursor") == nil {
		t.Fatal("an unknown agent was accepted")
	}
}
