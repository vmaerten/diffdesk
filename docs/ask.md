# Poser une question sur une ligne

Statut : variante A retenue le 13 décembre, construite dans #366 (Go) et #367 (interface). Issue #356. Maquette : [`ask-mockup.html`](./ask-mockup.html), variantes A à D, chacune en trois états (question, en cours, réponse).

## Objectif

Le reviewer qui ne comprend pas une ligne doit aujourd'hui quitter Diffdesk : ouvrir son agent, recoller le code, poser la question. Il doit pouvoir sélectionner des lignes, poser sa question et lire la réponse à côté du code, en quelques secondes, sans que l'agent ne touche au dépôt.

## Constat

- Codiff (`askAgent`, `Mod+Alt+Enter`) pose la question depuis le composer de commentaire et range la réponse dans le fil.
- Le skill dynamic-review d'OVS propose **Ask** sur n'importe quel texte sélectionné, avec un choix Haiku, Sonnet ou Opus, et impose un style : la réponse d'abord, deux phrases de pourquoi au plus (60 mots), une ou deux références `file:line` vérifiées, sans préambule.
- Diffdesk a déjà presque tout :
  - le lanceur d'agent de la génération de walkthrough (`claude -p` ou `codex exec`, trouvés par le shell de login, sans outil d'écriture, annulables, un délai max) ;
  - les fils de commentaires avec des réponses signées par l'agent et sa marque (#344) ;
  - la sélection de lignes et le composer.

## Décisions proposées

- **Variante A**, retenue : la question est un fil comme un commentaire. Le composer gagne **Ask** (`⌥⌘↩`) à côté de **Comment** (`⌘↩`). La réponse arrive dans le même fil, comme une réponse d'agent, avec ses références cliquables. **Reply** pose une question de suite avec le fil en contexte.
- Une question n'est pas un commentaire : elle porte `kind: "question"`, se marque **Question**, et reste hors de Copy, Send to agent, `diffdesk comments` et du compteur de commentaires ouverts. **Make it a comment** la convertit, réponse comprise, quand elle révèle un vrai problème.
- L'agent répond en lecture seule : Claude Code avec les seuls outils de lecture (Read, Grep, Glob) passés à `--tools`, `--safe-mode` et `--strict-mcp-config` comme la génération, Codex avec `--sandbox read-only`, depuis le checkout. Il reçoit la question, les lignes sélectionnées avec leur fichier, le hunk, la liste des fichiers modifiés et le walkthrough s'il existe.
- Le style de réponse est celui de dynamic-review, dans le prompt système.
- Un réglage unique **Settings › Agent** remplace **Settings › Walkthrough** : la CLI (Claude Code, Codex, off) sert à la génération et aux questions. Le modèle se choisit dans le composer, Sonnet par défaut, retenu d'une question à l'autre.
- Une question à la fois par review ; **Stop** l'annule. Délai max : 3 minutes.

## Variantes

- **A · Dans le fil** (retenue). Même geste, même endroit que les commentaires ; la question se retrouve au rechargement.
- **B · Popover éphémère.** Une pastille Ask sur toute sélection de texte, la réponse dans un popover ; rien n'est gardé, sauf avec **Save as comment**. Le plus léger, mais sans historique.
- **C · Onglet Ask.** Un chat dans le panneau, la sélection en puce de contexte. Bon pour enchaîner les questions, mais loin du code et dans un panneau déjà chargé.
- **D · Agent vivant.** La question part à la session Claude Code du pane Rex par Send to agent, qui répond avec `diffdesk comments reply`. La meilleure réponse sur le pourquoi, mais elle interrompt l'agent et dépend de Rex. Elle peut venir plus tard comme second destinataire de A.

## Questions ouvertes

- Donner à l'agent un extrait de sa session d'origine (#357) quand on le connaît, pour répondre sur le pourquoi sans passer par D.
- Garder les questions résolues dans le panneau Comments, repliées comme **Resolved by the agent**, ou les masquer.
- Poser une question sur un texte hors du diff (walkthrough, commentaire) : B le permet, A non.

## Découpage en PRs

Au-dessus de la pile walkthrough (#308), qui apporte le lanceur d'agent :

### 01 · `ask/01-plan` — Plan et maquette

### 02 · `ask/02-go` — Questions côté Go

- `kind` des commentaires (version d'état suivante), exclusion de Copy, Send et `diffdesk comments`.
- Lanceur partagé avec la génération, prompt, outils en lecture seule, annulation ; route `comments/ask`.
- Tests avec les faux `claude` et `codex`.

### 03 · `ask/03-ui` — Composer, fil et réglage

- **Ask** et `⌥⌘↩` dans le composer, choix du modèle, état en cours avec **Stop**, réponse et références, **Reply**, **Make it a comment**.
- Réglage **Agent** à la place de `walkthroughAgent`, avec migration : il ne vit que côté page, donc dans cette couche.
- Settings › Agent ; palette ; suite UI ; guide ; CHANGELOG.
