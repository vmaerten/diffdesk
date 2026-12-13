/**
 * Turning comments into something to hand over.
 *
 * What Copy puts on the clipboard. Shared golden fixtures keep it identical to
 * what `diffdesk comments` prints for the same review.
 */

import type { Comment, Reply, ServedComment } from './types.ts'

/** A comment on no lines: on its whole file, or on the whole review when it has no path either. */
export const isQuestion = (comment: Pick<Comment, 'kind'>) => comment.kind === 'question'

export const wholeFile = (comment: Pick<Comment, 'start' | 'end'>) =>
  comment.start === 0 && comment.end === 0

/**
 * Path first, then line: the order a reader would take the file in.
 *
 * UTF-16 path order keeps exports identical across locales and runtimes.
 * Not the tree's order. That one exists so `j`/`k` follow the eye down a rendered
 * pane, and there is no pane here.
 */
const inReadingOrder = (comments: ServedComment[]): ServedComment[] =>
  comments.toSorted(
    (left, right) =>
      (left.path < right.path ? -1 : left.path > right.path ? 1 : 0) || left.start - right.start,
  )

/**
 * The last reply of each author, in the thread's order: what the agent last
 * said and what the reviewer answered is enough to act on.
 */
const lastReplies = (replies: Reply[]) =>
  replies.filter(
    (reply, index) => replies.findLastIndex((other) => other.author === reply.author) === index,
  )

/**
 * The same thing to read rather than to parse, sized for an agent.
 *
 * Each comment gives its ID, `path:lines` and text. Its lines are quoted only
 * when the file no longer has them: removed by the change (`code:`), or changed
 * since the remark was written (`was:`). An agent reads the rest in the file it
 * is about to edit, and every quoted line would cost it tokens twice.
 *
 * One instruction closes it: how to post an answer back, which the agent
 * cannot guess. What to do with the comments stays the prompt of whoever sends
 * them.
 */
export function asText(all: ServedComment[], { range }: { range: string }): string {
  // A question is the reviewer's own: the agent must not take it for a request.
  const comments = all.filter((comment) => !isQuestion(comment))
  if (comments.length === 0) return `No comments on ${range}.\n`

  const out = [`${comments.length} comment${comments.length > 1 ? 's' : ''} on ${range}`]
  const block = (label: string, lines: string[]) =>
    out.push(`${label}:`, ...lines.map((line) => `  ${line}`))

  for (const comment of inReadingOrder(comments)) {
    // The ID is what `diffdesk comments resolve` and `reopen` take back.
    const lines = comment.start === comment.end ? comment.start : `${comment.start}-${comment.end}`
    const location = !wholeFile(comment)
      ? `${comment.path}:${lines}`
      : comment.path
        ? `${comment.path} (whole file)`
        : '(whole review)'
    const removed = comment.side === 'deletions' ? ' (removed lines)' : ''
    // The reviewer resolving their own comment is the usual case.
    const by = comment.resolvedBy === 'agent' ? ' by agent' : ''
    const status = comment.status && comment.status !== 'open' ? ` · ${comment.status}${by}` : ''
    out.push('', `${comment.id.slice(0, 8)} ${location}${removed}${status}`)
    out.push(comment.body)
    for (const reply of lastReplies(comment.replies ?? []))
      out.push(`${reply.author}: ${reply.body}`)
    if (comment.side === 'deletions' && comment.code.length > 0) block('code', comment.code)
    if ((comment.stale || comment.code.length === 0) && comment.anchor.length > 0)
      block('was', comment.anchor)
  }

  out.push('', ANSWER_LINE)
  return out.join('\n') + '\n'
}

/** As go/internal/app/export.go's answerLine. */
const ANSWER_LINE =
  'Answer each comment here as usual, then post the same answer: diffdesk comments reply <id> "<answer>", with --resolve once it is done.'
