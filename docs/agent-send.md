# Envoyer les commentaires à l'agent

Statut : plan validé le 12 décembre 2026, variante A retenue. Maquettes : [`agent-send-mockup.html`](./agent-send-mockup.html), variantes A à C, plus le choix de l'agent.

## Objectif

Aujourd'hui, une review se termine par Copy all, un changement de fenêtre et un collage dans le terminal de l'agent. Diffdesk envoie lui-même les commentaires ouverts dans la session de l'agent qui travaille sur la branche revue : un clic ou un raccourci, et le texte arrive dans son prompt, validé.

D'abord par Rex, ensuite par les channels de Claude Code (voir Plus tard).

## Constat

### Rex

- Un pane est un block. `rex block ls --json` les liste ; trois méthodes de block suffisent :
  - `program_status` : Claude Code y publie son état (OSC 7501), `effective_app: "claude-code"`, `state` (`working`, `idle`, `blocked`, `done`…) et le pid qui l'a publié. Le dernier record survit au programme : on ne le garde que si ce pid est encore `process.foreground.pid`, comme `~/.config/rex/agents.lua`.
  - `process` : `foreground.cwd`, le dossier où tourne l'agent.
  - `modes` : si le bracketed paste est actif ; `write` tape du texte comme l'utilisateur.
- `rex do - --args <json>` exécute un script Lua sur le serveur : un seul appel trouve tous les agents, au lieu de trois appels CLI par pane.
- codiff (`codiff setup rex`) colle déjà ses commentaires dans le pane de l'agent en bracketed paste ; c'est la référence.
- Le binaire `rex` est dans `~/Library/Application Support/com.superlogical.rex/RexServer/…`, mis dans le PATH par le shell. Lancé depuis le Finder ou par l'action `open_diffdesk` (PATH nu), Diffdesk le trouve par le shell de login, comme les serveurs LSP (`lsp_env.go`).

### Diffdesk

- Copy all et `diffdesk comments` produisent le même texte compact, pensé pour un agent (`export.go`) : c'est ce qu'on envoie.
- Un commentaire est `open` ou `resolved` (state v2). Rien ne dit s'il a déjà été transmis.
- Le dossier revu est un worktree ou le checkout principal ; l'action Rex `open_diffdesk` passe le cwd du pane, donc un agent lancé dans un worktree a le même cwd que la review qu'il produit.

## Décisions

### Trouver l'agent

- Un agent est un pane Rex où Claude Code tourne au premier plan (record `claude-code` dont le pid est le foreground).
- Il correspond à la review si son cwd est dans le `git rev-parse --show-toplevel` du dossier revu. Un worktree a son propre toplevel : l'agent d'un autre worktree ne correspond pas.
- Un seul agent correspond : il est choisi sans rien demander. Zéro ou plusieurs : le picker les montre tous, ceux du repo d'abord, avec titre du pane, session · onglet, dossier et état.
- Le choix est mémorisé par review, avec la base, dans l'état de vue. Au prochain envoi, s'il ne tourne plus Claude Code, on recommence la recherche.
- Rex absent ou serveur injoignable : rien ne s'affiche, Copy all reste.

### Envoyer

- Le texte : celui de Copy all, restreint aux commentaires ouverts pas encore envoyés.
- Écrit en bracketed paste (`ESC[200~ … ESC[201~`) quand le pane l'a activé, puis `\r` pour valider. Sans bracketed paste, on refuse avec un message : chaque saut de ligne validerait un morceau.
- Agent `working` : on envoie quand même, Claude Code met le message en file. Agent `blocked` (une permission attend) : on refuse, un `\r` répondrait à sa question.
- On ne donne pas le focus au pane : la review continue dans Diffdesk.

### Marquer envoyé

- Un commentaire gagne `sentAt`. Il reste `open` : c'est toujours au reviewer de le résoudre.
- Modifier ou rouvrir un commentaire efface `sentAt`, pour qu'il reparte au prochain envoi.
- Le state reste en version 2 : `sentAt` est optionnel. Une version plus ancienne de Diffdesk qui réécrit le fichier le perd, et le commentaire repartirait une fois ; pas de quoi faire refuser le fichier.
- Copy all et `diffdesk comments` ne changent pas : ils montrent tous les commentaires ouverts, envoyés ou non.

### Interface

Variante A de la maquette :

- Send N to agent à côté de Copy all, N étant les commentaires ouverts pas encore envoyés ; grisé à zéro.
- En dessous, la cible et son état (« Claude · diffdesk · tab 2 · idle ») et Change…, qui ouvre le choix de l'agent.
- Les cartes envoyées portent Sent, l'heure au survol. La ligne de la cible dit « Sent N to … » quelques secondes au lieu du toast de la maquette : c'est là que l'œil est déjà.
- Rejetées : B (l'agent en pill dans la barre de titre, loin du panel où naissent les commentaires) et C (une sheet à chaque envoi, un clic de trop une fois l'agent choisi).

En beta, comme le code intelligence : un badge Beta sur la ligne de la cible, et « beta » dans le guide, les raccourcis et le CHANGELOG. Pas de réglage pour l'activer : sans Rex, rien ne s'affiche.

Partout : Review › Send Comments to Agent (⇧⌘↩), aussi dans ⌘K. Les éditeurs de commentaire valident sur ⌘↩ sans regarder Shift, mais le raccourci du menu passe avant : ⇧⌘↩ dans un éditeur envoie, il ne valide pas.

### Côté Go

`go/internal/app/agent.go`, derrière l'API locale de la review comme les commentaires, pas en bindings Wails : `GET agents` et `POST agents/send`. Un script Lua embarqué (`agent.lua`), lancé par `rex --autostart=false do -`, liste les agents ou, avec un block et un texte, relit l'agent et écrit. La page envoie le texte de Copy all (`asText`) et les IDs ; Go retire les `ESC` du texte, pour qu'un commentaire ne puisse pas fermer le bracketed paste, puis pose `sentAt` sous le verrou du state. `rex` est cherché dans le PATH puis dans le dossier d'installation de Rex ; `DIFFDESK_REX` le remplace par un faux dans les tests, comme `DIFFDESK_GH`.

## Plus tard : channels de Claude Code

Un serveur MCP déclaré comme channel pousse des messages dans une session Claude Code lancée avec `--channels`, sans passer par le terminal : ça marcherait hors de Rex et sans risque de `\r` mal placé. C'est en research preview et propre à Claude Code. À étudier après la version Rex, avec la même interface : seul le transport change.

## Découpage en PRs

Préfixe `agent-send/`, en pile `gh stack` ; ce plan ouvre la pile.

### 01 · `agent-send/01-plan` — Plan et maquettes

- Ce plan et `agent-send-mockup.html`.

### 02 · `agent-send/02-rex` — Trouver et envoyer

- `go/internal/app/agent.go` et `agent.lua` : recherche, envoi, `sentAt` dans le state.
- Routes `GET agents` et `POST agents/send`.
- Tests Go avec un faux `rex`.

### 03 · `agent-send/03-ui` — Interface

- La variante retenue, le picker, le badge Sent, l'entrée de menu et de ⌘K.
- Suite `test/suites/agentSend.ts` avec un faux backend ; README, guide, Keyboard Shortcuts ; CHANGELOG.

## Questions ouvertes

- Préfixer le texte d'une ligne pour l'agent (« Review comments from Diffdesk; reply in the code, I resolve them ») ou envoyer exactement le Copy ?
- Agents autres que Claude Code (Codex, OpenCode) : `program_status` ne les connaît pas ; on les ajouterait au picker par le nom du process ?
