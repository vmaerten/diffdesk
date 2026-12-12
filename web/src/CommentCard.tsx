import { useId, useRef, type ReactNode } from 'react'
import type { ServedComment } from '../../src/types.ts'
import { wholeFile } from '../../src/export.ts'
import type { SaveState } from './commentPersistence.ts'
import Icon from './Icon.tsx'

export const lineLabel = (start: number, end: number) =>
  start === end ? `L${start}` : `L${start}–L${end}`

/** Its lines, or what it is about when it has none. */
export const commentLabel = (comment: Pick<ServedComment, 'path' | 'start' | 'end'>) =>
  !wholeFile(comment) ? lineLabel(comment.start, comment.end) : comment.path ? 'File' : 'Review'

export default function CommentCard({
  comment,
  currentRange,
  state,
  copied,
  onCopy,
  onEdit,
  onDelete,
  onResolve,
  onReopen,
  onRetry,
  collapsed = false,
  onToggle,
  children,
}: {
  comment: ServedComment
  currentRange: string
  state?: SaveState
  copied: boolean
  onCopy: (comment: ServedComment) => void
  /** Absent where the comment cannot be edited in place. */
  onEdit?: (comment: ServedComment) => void
  onDelete: (id: string) => void
  onResolve: (id: string) => void
  /** Offered on a resolved comment in place of Resolve. */
  onReopen?: (id: string) => void
  onRetry: (comment: ServedComment) => void
  collapsed?: boolean
  onToggle?: () => void
  children?: ReactNode
}) {
  const menu = useRef<HTMLDetailsElement>(null)
  const contentId = useId()
  const closeMenu = () => {
    if (menu.current) menu.current.open = false
  }
  return (
    <article
      className={`comment${comment.stale ? ' stale' : ''}${collapsed ? ' collapsed' : ''}`}
      data-comment-id={comment.id}
    >
      <header>
        {onToggle ? (
          <button
            type="button"
            className="comment-collapse"
            onClick={onToggle}
            aria-expanded={!collapsed}
            aria-controls={contentId}
            aria-label={`${collapsed ? 'Expand' : 'Collapse'} comment at ${commentLabel(comment)}`}
            title={collapsed ? 'Expand comment' : 'Collapse comment'}
          >
            <svg
              className="comment-chevron"
              width="12"
              height="12"
              viewBox="0 0 12 12"
              aria-hidden="true"
            >
              <path
                d="m4 2 4 4-4 4"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.5"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
            <span className="comment-lines">{commentLabel(comment)}</span>
            {collapsed && (
              <span className="comment-preview">{comment.body.replace(/\s+/g, ' ')}</span>
            )}
          </button>
        ) : (
          <span className="comment-lines">{commentLabel(comment)}</span>
        )}
        {comment.stale && (
          <span className="badge" title="The code has changed since this comment was written">
            Lines changed
          </span>
        )}
        {comment.sentAt && (
          <span
            className="badge on"
            title={`Sent to the agent ${new Date(comment.sentAt).toLocaleString()}`}
          >
            Sent
          </span>
        )}
        {!onToggle && <span className="spacer" />}
        {state === 'saving' && (
          <span className="comment-state" role="status">
            Saving…
          </span>
        )}
        {state === 'failed' && (
          <>
            <span className="comment-state failed" role="status">
              Not saved
            </span>
            <button type="button" onClick={() => onRetry(comment)}>
              Retry
            </button>
          </>
        )}
        {comment.status === 'resolved' && onReopen ? (
          <button
            type="button"
            className="comment-reopen"
            title="Bring this comment back into the review"
            onClick={() => onReopen(comment.id)}
          >
            Reopen
          </button>
        ) : (
          <button
            type="button"
            className="comment-resolve"
            title="Close this comment and keep it"
            onClick={() => onResolve(comment.id)}
          >
            Resolve
          </button>
        )}
        <button
          type="button"
          className="comment-copy"
          onClick={() => onCopy(comment)}
          title="Copy comment"
          aria-label={copied ? 'Copied comment' : 'Copy comment'}
        >
          <Icon name="copy" />
          {copied && <span role="status">Copied</span>}
        </button>
        <details
          className="comment-menu"
          ref={menu}
          onBlur={(event) => {
            if (!event.currentTarget.contains(event.relatedTarget)) closeMenu()
          }}
          onKeyDown={(event) => {
            if (event.key === 'Escape' && menu.current?.open) {
              event.stopPropagation()
              closeMenu()
              menu.current.querySelector('summary')?.focus()
            }
          }}
        >
          <summary className="icon-button" aria-label="Comment actions">
            <Icon name="more" />
          </summary>
          <div className="comment-menu-items">
            {onEdit && (
              <button
                type="button"
                onClick={() => {
                  closeMenu()
                  onEdit(comment)
                }}
              >
                Edit
              </button>
            )}
            <button
              type="button"
              className="danger-action"
              onClick={() => {
                closeMenu()
                onDelete(comment.id)
              }}
            >
              Delete
            </button>
          </div>
        </details>
      </header>
      <div id={contentId} hidden={collapsed}>
        {comment.range !== currentRange && (
          <div className="comment-provenance">
            Written in <code>{comment.range}</code>
          </div>
        )}
        <p>{comment.body}</p>
        {comment.replies && comment.replies.length > 0 && (
          <ol className="comment-replies" aria-label="Replies">
            {comment.replies.map((reply) => (
              <li key={reply.createdAt + reply.author} className={`comment-reply ${reply.author}`}>
                <span className="comment-reply-author">
                  {reply.author === 'agent' ? 'Agent' : 'You'}
                </span>
                <p>{reply.body}</p>
              </li>
            ))}
          </ol>
        )}
        {(comment.stale || comment.code.length === 0) && comment.anchor.length > 0 && (
          <details className="comment-original">
            <summary>Original code</summary>
            <pre className="comment-anchor" aria-label="the lines as they were">
              {comment.anchor.join('\n')}
            </pre>
          </details>
        )}
        {children}
      </div>
    </article>
  )
}
