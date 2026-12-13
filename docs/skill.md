# Apprendre Diffdesk à l'agent

Statut : variantes A et D retenues le 13 décembre 2026. Maquettes : [`skill-mockup.html`](./skill-mockup.html), variantes A à D, plus le skill lui-même. Issue : [#204](https://github.com/vmaerten/diffdesk/issues/204).

## Objectif

Aujourd'hui, l'agent ne connaît Diffdesk que par le texte qu'on lui colle : Copy all, Send to agent, ou la consigne de `diffdesk walkthrough guide` quand on pense à la lui donner. Un skill installé depuis l'app lui apprend trois gestes, sur une simple demande :

- **Ouvrir la review** : « show me this in Diffdesk », `/diffdesk`. Il lance `diffdesk` dans son checkout ; la fenêtre montre la branche et il rend la main.
- **Traiter les commentaires** : « go through my review », `/diffdesk comments`. Il lit `diffdesk comments`, corrige, répond dans chaque fil et résout ce qu'il a fait, sans Copy all ni Send.
- **Écrire le walkthrough** : « write a walkthrough », `/diffdesk walkthrough`. Il suit `diffdesk walkthrough guide`.

## Constat

### Les skills

- Un skill est un dossier avec un `SKILL.md` : un en-tête (`name`, `description`) et un corps. L'agent garde seulement la description en contexte et lit le corps quand la demande y correspond, ou quand on l'appelle par son nom.
- Claude Code les lit dans `~/.claude/skills/<nom>/` et les appelle par `/diffdesk` ; Codex dans `~/.codex/skills/<nom>/`, par `$diffdesk`. Le format est le même.

### codiff

- Un skill par agent dans le bundle de l'app, installé depuis le menu **Install Skill** (Codex, Claude Code, Pi, OpenCode, Antigravity) par un lien symbolique vers le bundle : il suit chaque mise à jour sans rien réécrire.
- Le skill ne décrit que la passation ; le format et les règles viennent de `codiff --guide`, qui suit la version.
- Le lien ne marche pas chez nous : mise installe chaque version dans son propre dossier, le lien casserait à la mise à jour. Diffdesk écrit le fichier et le réécrit.

### Diffdesk

- La CLI fait déjà tout : `diffdesk [target]` ouvre la review dans la fenêtre puis rend la main ; `diffdesk comments` liste les commentaires ouverts ; `diffdesk comments reply <id>… "<réponse>" [--resolve]` répond et résout ; `diffdesk walkthrough guide` explique le walkthrough.
- `docs/agent-loop.md` a écarté le skill : la ligne qui termine le texte envoyé suffit pour répondre. Elle ne couvre ni « va voir mes commentaires » sans rien coller, ni l'ouverture de la review, ni le walkthrough.
- `diffdesk` est dans le PATH par Homebrew et mise, et les agents héritent du PATH du shell : le skill l'appelle par son nom.

## Décisions

### Le skill

- Un seul `SKILL.md`, le même pour Claude Code et Codex, embarqué dans le binaire. En anglais, court : quand l'utiliser, puis les trois gestes. Le détail reste dans `diffdesk --help` et `diffdesk walkthrough guide`, qui suivent la version installée. Brouillon en annexe, et dans la maquette.
- La description cite les mots qui doivent le déclencher : Diffdesk, review, review comments, walkthrough.
- L'agent ouvre la review et rend la main sans l'attendre ; il ne résout jamais un commentaire qu'il n'a pas traité, et dit pourquoi quand il n'est pas d'accord.

### Installer, garder à jour

- Diffdesk écrit le fichier, pas un lien : `~/.claude/skills/diffdesk/SKILL.md`, `~/.codex/skills/diffdesk/SKILL.md`. Une ligne le marque (`<!-- Installed by Diffdesk … -->`).
- Au lancement de l'app, un skill marqué qui diffère de celui du binaire est réécrit : une mise à jour de Diffdesk met le skill à jour. Un fichier sans la marque est à l'utilisateur : Diffdesk n'y touche pas et l'affiche « Edited by you ».
- Retirer supprime le dossier, seulement s'il porte la marque.
- L'agent est proposé quand son dossier de config existe (`~/.claude`, `~/.codex`) ; les autres sont grisés avec « Not found ».

### Où l'installer

- **A · Settings → Agent** *(retenue)*. Sous le choix de l'agent, une section **Skill** : une ligne par agent, avec le chemin, l'état (Not installed, Installed, Edited by you) et Install ou Remove. ⌘K **Install Agent Skill…** ouvre ce pane. Tout ce qui touche à l'agent est au même endroit.
- **B · Menu Help**, comme codiff : **Install Agent Skill ▸ Claude Code / Codex**, puis un sheet qui dit où il est et comment l'appeler. Rien à ajouter aux réglages, mais rien ne montre ce qui est installé ni comment le retirer.
- **C · A, plus un rappel dans le panneau Comments** : sous Copy all, une ligne discrète « Claude Code can fetch these itself · Install skill », tant que des commentaires existent et qu'aucun skill n'est installé, avec ✕ pour ne plus la voir. Là où on en a besoin, au prix d'une ligne de plus.
- **D · Un sheet au premier lancement** qui trouve un agent *(retenue, avec A)* : « Teach your agent Diffdesk », les agents trouvés cochés, Install et Not now. Impossible à manquer, mais c'est une interruption au démarrage, une seule fois.

A et D ensemble : le sheet le propose une fois, au premier lancement où Diffdesk trouve un agent sans skill ; Install ou Not now, il ne revient plus (`skillOffered` dans les réglages). Settings → Agent reste le seul endroit pour l'installer plus tard, le voir ou le retirer.

## Questions ouvertes

- **Codex et son sandbox.** Vérifié avec `codex exec --sandbox workspace-write` : `diffdesk comments reply` échoue, `.git/ghl/state.json.lock: operation not permitted`. Ouvrir la fenêtre passe par une socket du dossier temporaire, sans doute refusée aussi. Le skill dit donc de relancer une commande refusée par le sandbox avec l'autorisation de l'utilisateur, hors sandbox.
- **Les autres agents** (OpenCode, Pi, Antigravity) : plus tard, même fichier, autre dossier.
- **Une commande `diffdesk skill install|remove`** pour les dotfiles et les scripts : utile mais pas nécessaire ; à ajouter si quelqu'un la demande.
- **`diffdesk comments check`** (#204) n'existe pas : le skill relit `diffdesk comments` jusqu'à ce qu'il soit vide.

## Découpage en PRs

Préfixe `skill/`, sur la pile #308 au-dessus de #367 : le pane Settings → Agent et `diffdesk walkthrough guide` viennent de là.

### 01 · `skill/01-plan` — Plan et maquettes

- Ce plan et `skill-mockup.html`.

### 02 · `skill/02-go` — Le skill et son installation

- `SKILL.md` embarqué ; état, installation et retrait par agent ; réécriture au lancement d'un skill marqué.
- Tests Go avec un `HOME` temporaire : installer, mettre à jour, ne pas toucher un fichier sans marque, retirer.

### 03 · `skill/03-ui` — Interface

- La variante retenue, l'entrée ⌘K, le guide et le CHANGELOG.

## Annexe : brouillon du skill

```markdown
---
name: diffdesk
description: Open the current branch in Diffdesk, the user's review app, and work through the review comments they left there. Use when the user mentions Diffdesk, asks to see or review the change, says they left review comments, asks you to fetch, address or answer them, or asks for a walkthrough of the change.
---

<!-- Installed by Diffdesk, which rewrites this file when it updates. Remove it from Settings → Agent. -->

# Diffdesk

Diffdesk shows a branch the way its pull request will look, before it is opened. The user reviews it there and leaves comments on lines; you read and answer them from the terminal.

## Open the review

Run `diffdesk` in the checkout you worked in. It opens the branch, uncommitted work included, in the Diffdesk window and returns at once: tell the user it is open, do not wait. `diffdesk <branch>` opens another branch, `--base <ref>` picks the base.

## Work through the comments

1. Run `diffdesk comments`: each open comment with its ID, `path:lines`, its text, and the lines that changed since it was written.
2. Address each one. If one is unclear or you disagree, say so instead of changing the code.
3. Answer in the user's thread: `diffdesk comments reply <id>… "<answer>"`, adding `--resolve` when it is done. Never resolve a comment you did not address.
4. Run `diffdesk comments` again, until it lists none.

## Write a walkthrough

When asked for a walkthrough or a tour of the change, run `diffdesk walkthrough guide` and follow it.

These commands write under `.git` and talk to the Diffdesk app: when a sandbox refuses one (`operation not permitted`), run it again outside the sandbox, with the user's approval.

`diffdesk --help` lists every option.
```
