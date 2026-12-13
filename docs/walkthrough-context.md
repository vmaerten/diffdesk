# Donner du contexte au walkthrough généré

Statut : variantes A retenues pour #354, #357 et #360 le 13 décembre 2026 ; #355 laissée de côté. Maquettes : [`walkthrough-context-mockup.html`](./walkthrough-context-mockup.html), trois sujets, variantes A à C. Issues : [#354](https://github.com/vmaerten/diffdesk/issues/354), [#355](https://github.com/vmaerten/diffdesk/issues/355), [#357](https://github.com/vmaerten/diffdesk/issues/357), [#360](https://github.com/vmaerten/diffdesk/issues/360).

## Objectif

Generate Walkthrough… n'envoie que le diff. L'agent explique donc ce qui change, mais il devine pourquoi, et il choisit seul la langue et le ton. Le lecteur, lui, ne sait pas avant de lire si le changement est risqué. Quatre idées reprises de codiff et du skill dynamic-review :

- **#354 · Consignes** : un texte libre du reviewer, ajouté au prompt (« Write in French »).
- **#357 · Conversation** : la session de l'agent qui a écrit le changement, envoyée avec le diff, pour que le walkthrough sache pourquoi.
- **#360 · Risque et faits** : un niveau de risque et quelques faits en tête du walkthrough.
- **#355 · Alias de hunks** : `h1`…`hN` au lieu de `path#n` dans le prompt.

## Constat

### La génération aujourd'hui

- `generationPrompt` (`go/internal/app/walkthrough_generate.go`) envoie le guide (`walkthrough_guide.md`), puis la sortie de `diffdesk walkthrough hunks --code`. Le prompt est plafonné à 512 Ko.
- La réponse est validée comme `walkthrough set`, puis enregistrée : même format, quel que soit l'auteur.
- Le réglage `codingAgent` (Settings → Agent) choisit Claude Code ou Codex. Il n'y a pas de pane Walkthrough.

### Les transcripts des agents

- **Claude Code** écrit chaque session dans `~/.claude/projects/<cwd encodé>/<session>.jsonl`. Chaque ligne `user` ou `assistant` porte `cwd`, `gitBranch` et `message.content`. Le contenu mélange texte, `tool_use`, `tool_result` et `thinking`. Les sous-agents sont marqués `isSidechain`.
- **Codex** écrit `~/.codex/sessions/AAAA/MM/JJ/rollout-*.jsonl`. La première ligne, `session_meta`, porte `cwd` et `git.branch`. Les messages sont des `response_item` de type `message`, avec un rôle `user`, `assistant` ou `developer`.
- **Le `cwd` ne suffit pas.** Une session lancée dans le checkout principal peut écrire dans un worktree : c'est le cas de toute la pile #308. Son `cwd` et son `gitBranch` restent ceux du checkout principal. Les chemins absolus des `Edit` et des `Write` (`tool_use.input.file_path`), eux, désignent bien le worktree.

### Sans Rex

Rex ne sert qu'à Send to agent, pour coller du texte dans un terminal. Ici, Diffdesk lit les fichiers que les agents écrivent eux-mêmes sur le disque. Ça marche pour qui lance Claude Code ou Codex dans n'importe quel terminal, ou depuis un IDE.

### Mesure pour #355

La pile #308 compte 181 hunks et un diff de 395 Ko. Les ID complets (`path#n`) y font 4 394 caractères, les alias 616. Le prompt perd donc environ 1 %, et la réponse, qui cite chaque hunk une fois, environ 3 800 caractères, soit un millier de tokens de sortie. Aucune génération n'a échoué pour un ID mal recopié.

## Décisions

### #354 · Consignes

- Un réglage `walkthroughInstructions`, vide par défaut.
- Dans le prompt, il vient après le guide, sous `# The reviewer's instructions`, avec « Follow them unless they break the rules above ». Les limites restent vérifiées par la validation.
- Où le saisir :
  - **A · Settings → Agent** *(retenue)* : un champ « Instructions » dans une section Walkthroughs. On l'écrit une fois, il vaut partout.
  - **B · A, plus le sheet** : le texte, pré-rempli par le réglage, est modifiable pour cette génération seulement.
  - **C · Le sheet seul** : le texte est retenu par dépôt.
- Les questions (Ask) ne le reçoivent pas : leur prompt est différent. On l'étendra si « Write in French » y manque.

### #357 · Conversation

- **Trouver les sessions.** Diffdesk retient les transcripts modifiés depuis 14 jours qui, au choix :
  - ont travaillé dans le checkout revu : un `cwd` dans sa racine ;
  - ou y ont écrit : un `file_path` d'`Edit`, `Write` ou `MultiEdit` dans sa racine.

  Il les trie du plus récent au plus ancien. Chacune est titrée par sa première demande de l'utilisateur et décrite par l'agent, la date et « edited N files in this checkout ».
- **L'extrait.** Il garde les messages texte de l'utilisateur et de l'agent, sans `tool_use`, `tool_result`, `thinking`, sous-agents, `<system-reminder>` ni messages méta.
  - Il est plafonné à 48 Ko : les 8 premiers Ko, qui portent la demande, puis les 40 derniers, avec une ligne `[…]` entre les deux.
  - Il arrive dans le prompt sous `# The conversation that wrote the change`, avant le diff, avec « Use it for intent; describe only what the diff shows ».
- **Le choix**, dans le sheet :
  - **A · Un menu « Conversation »** *(retenue)* : les sessions trouvées, la plus récente cochée, et « None ». Le choix sert quand une session a écrit plusieurs branches, ou que la dernière n'est pas la bonne.
  - **B · Une case**, cochée quand une session est trouvée, avec son titre. Pas de choix : on peut seulement décocher.
  - **C · Automatique**, par un réglage dans Settings → Agent. C'est le mauvais défaut : une conversation peut contenir un secret collé ou un autre sujet, et elle partirait sans geste.
- **Ce que dit le sheet.** La phrase sur la confidentialité nomme ce qui part : « The diff and that conversation's messages, without tool output, go to … ».
- **Quand l'agent écrit lui-même** (`diffdesk walkthrough set`), il a déjà sa conversation : rien à faire.

### #360 · Risque et faits

- **Le format** gagne deux champs facultatifs :
  - `risk` : `low`, `medium`, `high` ou `critical` ;
  - `facts` : 5 phrases au plus, de 80 caractères au plus chacune.

  `version` reste à 1 : un ancien walkthrough sans ces champs reste valide.
- **Le guide** demande de ne citer que des faits visibles dans le diff : une migration, une API publique, l'authentification, une dépendance, un réglage. Le risque mesure ce qu'une erreur casserait, pas la taille du diff.
- **L'affichage :**
  - **A · Sous le focus** *(retenue)* : une pastille de risque, puis les faits en liste.
  - **B · À droite du titre** : la pastille, avec les faits en pastilles. C'est compact, mais une phrase coupe mal.
  - **C · Un bloc « Before you read »** avant le focus.

  Dans tous les cas, sans barre de couleur sur le bord.

### #355 · Alias de hunks

Laissée de côté pour l'instant : le gain mesuré est faible, et l'échec qu'il évite n'a jamais été vu. L'issue reste ouverte, avec la mesure. Si on le fait, ça reste interne au Go : le prompt numérote `h1`…`hN`, et `saveGenerated` traduit les alias avant de valider.

## Découpage

Les PR seraient empilées sur ce plan :

1. **Consignes (#354)** : le réglage, le prompt, le champ de Settings, le guide utilisateur.
2. **Risque et faits (#360)** : le format, la validation, le guide de l'agent, la tête du panneau.
3. **Conversation, Go (#357)** : trouver les sessions, faire l'extrait, une route qui les liste, et le prompt.
4. **Conversation, UI (#357)** : le menu du sheet et sa phrase.
