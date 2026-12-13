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
