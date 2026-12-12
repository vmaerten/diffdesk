# La boucle avec l'agent

Statut : feuille de route validée le 12 décembre 2026, à la suite de [`agent-send.md`](./agent-send.md). Reprend les décisions du plan `agent-comments` d'octobre (#211, fermé), en les inversant là où on veut maintenant aller plus loin : l'agent résout lui-même.

## Objectif

Une review devient une conversation : Diffdesk envoie les commentaires à l'agent ; l'agent corrige, répond dans son chat comme d'habitude, et la même réponse arrive sous le commentaire dans Diffdesk ; il résout ce qu'il a fait. Le reviewer lit les réponses dans la fenêtre, relance ce qui ne va pas, et la relance repart à l'agent.

## Où on en est

| Étape | Quoi | Transport | État |
|---|---|---|---|
| 0 | Diffdesk envoie les commentaires dans la session de l'agent | Rex (collage) | #338, beta |
| 1 | L'agent répond et résout, la fenêtre l'affiche en direct | CLI `diffdesk comments` | à faire |
| 2 | Le reviewer répond dans la fenêtre, la relance repart | Rex, puis channels | à faire |
| 3 | Aller-retour natif, sans terminal ni Rex | channels de Claude Code | à faire, research preview |

Chaque étape se livre seule et reste utile si on s'arrête là.

## Constat

- Le collage dans le prompt marche (vérifié le 12 décembre dans un vrai pane Claude Code), mais rien ne revient : l'agent ne peut ni répondre ni dire ce qu'il a fait.
- `diffdesk comments resolve|reopen <id>` existe déjà, avec les préfixes d'ID de 4 caractères. Il ne manque que la réponse.
- `state.json` s'écrit sans risque depuis un autre processus (verrou et renommage atomique). Un Diffdesk plus ancien réécrit chaque commentaire avec les seuls champs qu'il connaît : de nouveaux champs qui comptent demandent une version d'état.
- La fenêtre ne relit l'état qu'au chargement de la review : une réponse écrite par l'agent n'apparaît qu'après R.
- Les channels de Claude Code ([doc](https://code.claude.com/docs/en/channels.md), [référence](https://code.claude.com/docs/en/channels-reference.md)) :
  - un serveur MCP déclare `capabilities.experimental['claude/channel']` et pousse `notifications/claude/channel` ; l'agent reçoit un message `<channel source=…>` ;
  - c'est bidirectionnel : le serveur expose des outils, un `reply` est le modèle documenté ;
  - session inactive, l'évènement lance un tour ; en plein travail, il attend le tour suivant, plusieurs regroupés ;
  - un serveur maison demande `claude --dangerously-load-development-channels server:<nom>` ; seuls les plugins passent par `--channels plugin:…` (qu'un plugin hors marketplace officielle y ait droit n'est pas confirmé) ;
  - research preview ; en Team ou Enterprise, un Owner doit activer les channels pour l'organisation ;
  - la doc fait écouter le serveur en HTTP sur `127.0.0.1`, en refusant un `Host` autre que localhost ou un en-tête `Origin` : c'est par là qu'une app extérieure parle à la session.

## Étape 1 · L'agent répond et résout

### Modèle

- Un commentaire gagne un fil : `replies: [{author, body, createdAt}]`, `author` valant `agent` ou `reviewer`.
- Et qui l'a résolu : `resolvedBy: "agent" | "reviewer"`. Le plan d'octobre interdisait à l'agent de résoudre ; ici il le peut, parce que le reviewer voit tout ce que l'agent a résolu et le rouvre d'un clic (voir Fenêtre).
- État en version 3 : un Diffdesk plus ancien refuse le fichier au lieu d'effacer les réponses, comme en version 2.

### CLI

```
diffdesk comments reply <id>… <message> [--resolve]   l'agent répond, et résout s'il a fini
diffdesk comments resolve <id>…                      résoudre sans rien dire
```

- `reply` accepte plusieurs IDs pour une même réponse (« fait dans les trois ») et répond une ligne : `ok, 2 open left`.
- `--resolve` et `resolve` lancés depuis un agent marquent `resolvedBy: agent`. Diffdesk le sait par l'environnement : `CLAUDECODE=1` pour Claude Code, `AI_AGENT` sinon, `--as reviewer` pour forcer.
- Rien d'autre à apprendre : pas de skill ni d'outil MCP.

### Le texte envoyé dit quoi faire

Le texte de Send, de Copy all et de `diffdesk comments` finit par une ligne :

```
Answer each here as usual, then post it: diffdesk comments reply <id> "<answer>" [--resolve]
```

C'est ce qui fait « répondre dans le chat et dans Diffdesk » : l'agent répond à l'utilisateur comme il le ferait, puis poste la même réponse, en un seul appel pour tout le lot (`reply a "…" && reply b "…" --resolve`). Une ligne de plus par envoi, pas de schéma d'outil permanent dans le contexte.

### Fenêtre

- Sous chaque carte, le fil en lecture seule ; la réponse de l'agent porte sa marque.
- Un commentaire résolu par l'agent quitte le diff et le compteur, comme un résolu. Le panel garde une section repliée « Resolved by the agent (N) », avec la réponse et Reopen : c'est là que le reviewer vérifie.
- La fenêtre suit `state.json` : le serveur regarde sa date de modification une fois par seconde tant qu'une review est ouverte, la page relit les commentaires quand elle change. Les réponses apparaissent pendant que l'agent travaille.

## Étape 2 · Le reviewer répond dans la fenêtre

- Un champ Reply sous le fil. Répondre à un commentaire le rouvre s'il était résolu et efface `sentAt` : il repartira au prochain Send.
- Un commentaire relancé part avec son texte, la dernière réponse de l'agent et celle du reviewer, pas tout le fil :

```
1c02e40b go/internal/app/export.go:41
Nom pas clair, renomme en entries.
agent: Renommé en items.
reviewer: Toujours trop vague, entries.
```

- Reopen sur un commentaire résolu par l'agent ouvre directement le champ Reply.

## Étape 3 · Channels

Le collage Rex a trois limites : il faut Rex, il faut deviner le bon pane, et rien ne revient sans passer par le CLI. Un channel les lève.

- `diffdesk channel` est un serveur MCP en stdio, lancé par Claude Code. Il écoute sur `127.0.0.1`, port libre, et s'annonce à Diffdesk dans `~/Library/Application Support/Diffdesk/channels/<pid>.json` : port, secret partagé, cwd de la session.
- Diffdesk liste ces sessions dans le même picker que les panes Rex ; à cwd égal, le channel passe devant. Send pousse le texte en `notifications/claude/channel`, avec `meta` : `repo`, `range`.
- Le serveur expose `reply(ids, text, resolve)`, qui écrit dans `state.json` comme le CLI. L'agent répond dans son chat et appelle l'outil : la réponse est aux deux endroits sans ligne d'instruction.
- Le schéma de l'outil n'est dans le contexte que pour une session lancée avec le channel : on paie seulement quand on s'en sert.
- Diffdesk refuse une requête sans le secret, en plus des contrôles `Host` et `Origin` de la doc : n'importe qui atteignant le port pourrait sinon écrire dans le prompt.
- Pas de relais de permissions : Diffdesk n'approuve pas les outils de l'agent.

Ce qui bloque aujourd'hui, à revérifier avant de commencer :

- `--dangerously-load-development-channels` à chaque lancement, avec un dialogue de confirmation, tant que Diffdesk n'est pas un plugin admis par `--channels` ;
- l'organisation Team doit activer les channels ;
- le protocole peut changer pendant la research preview.

Si ça reste ainsi, l'étape 3 reste une option pour qui veut, et Rex plus le CLI restent le chemin par défaut.

## Hors périmètre

- Agents autres que Claude Code dans le picker : le CLI de l'étape 1 marche déjà avec tous, seul le repérage du pane est propre à Claude Code.
- Publier le fil sur GitHub comme review (#235).
- Plusieurs agents nommés sur une même review.

## Découpage

Une pile par étape, préfixe `agent-loop/` :

- **1** : `01-state` (v3, `replies`, `resolvedBy`, `reply`, `--as`, goldens d'export), `02-window` (fil, section résolus par l'agent, suivi de `state.json`), `03-instruction` (la ligne de fin, guide, CHANGELOG).
- **2** : `04-reply` (champ Reply, relance, texte de relance).
- **3** : un spike d'abord, `05-channel-spike` : un channel minimal lancé à la main, pour mesurer ce que la research preview permet vraiment ; puis le plan détaillé.

## Tranché le 12 décembre

- Un commentaire résolu par l'agent est caché comme un résolu, et reste dans la section repliée du panel pour être vérifié.
- La ligne d'instruction termine les trois textes : Send, Copy all et `diffdesk comments`. Un seul texte, et un agent qui reçoit les commentaires par n'importe quel chemin sait répondre.
- Send n'attend pas la fin du tour de l'agent : Claude Code met le message en file.
