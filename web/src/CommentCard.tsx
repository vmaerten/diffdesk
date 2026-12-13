import { useId, useRef, useState, type ReactNode } from 'react'
import type { ServedComment } from '../../src/types.ts'
import { isQuestion, wholeFile } from '../../src/export.ts'
import type { SaveState } from './commentPersistence.ts'
import Icon from './Icon.tsx'
import { AnswerText, QuestionProgress, type Questions } from './questions.tsx'
import ReplyAuthor from './ReplyAuthor.tsx'

export const lineLabel = (start: number, end: number) =>
  start === end ? `L${start}` : `L${start}–L${end}`

/** Its lines, or what it is about when it has none. */
export const commentLabel = (comment: Pick<ServedComment, 'path' | 'start' | 'end'>) =>
  !wholeFile(comment) ? lineLabel(comment.start, comment.end) : comment.path ? 'File' : 'Review'

function ReplyForm({
  initial = '',
  onDraft,
  onSend,
  onCancel,
  asking = false,
}: {
  initial?: string
  onDraft?: (text: string) => void
  onSend: (body: string) => void
  onCancel: () => void
  /** A follow-up question rather than an answer to the agent. */
  asking?: boolean
}) {
  const [draft, setDraft] = useState(initial)
  return (
    <form
      className="comment-reply-form"
      onSubmit={(event) => {
        event.preventDefault()
        if (draft.trim()) onSend(draft)
      }}
    >
      <textarea
        rows={2}
        autoFocus
        aria-label={asking ? 'Ask a follow-up' : 'Reply to the agent'}
        placeholder={asking ? 'Ask a follow-up…' : 'Reply to the agent…'}
        value={draft}
        onChange={(event) => {
          setDraft(event.target.value)
          onDraft?.(event.target.value)
        }}
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            event.stopPropagation()
            onCancel()
          }
          if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
            event.preventDefault()
            event.currentTarget.form?.requestSubmit()
          }
        }}
      />
      <footer>
        <button type="button" className="button" onClick={onCancel}>
          Cancel
        </button>
        <button type="submit" className="button primary" disabled={!draft.trim()}>
          {asking ? 'Ask' : 'Reply'}
        </button>
      </footer>
    </form>
  )
}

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
  reply,
  collapsed = false,
  onToggle,
  questions,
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
  /** Where the reviewer can answer the agent under its reply. */
  reply?: {
    open: boolean
    onOpen: () => void
    onClose: () => void
    onSend: (id: string, body: string) => void
    /** Kept outside the card where scrolling can unmount it. */
    draft?: string
    onDraft?: (text: string) => void
  }
  collapsed?: boolean
  onToggle?: () => void
  /** Absent while no agent is set to answer questions. */
  questions?: Questions
  children?: ReactNode
}) {
  const menu = useRef<HTMLDetailsElement>(null)
  const question = isQuestion(comment)
  const asking = question ? questions : undefined
  const answering = asking?.status.running === comment.id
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
        {question && (
          <span className="badge question" title="A question to the agent, never sent as a comment">
            Question
          </span>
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
        {!question && (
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
        )}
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
          {/* WebKit does not focus a clicked button: the summary would blur with
              no relatedTarget, closing the menu before the click lands. */}
          <div className="comment-menu-items" onMouseDown={(event) => event.preventDefault()}>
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
            {asking && (
              <button
                type="button"
                onClick={() => {
                  closeMenu()
                  asking.makeComment(comment.id)
                }}
              >
                Make it a comment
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
            {comment.replies.map((answer) => (
              <li
                key={answer.createdAt + answer.author}
                className={`comment-reply ${answer.author}`}
              >
                <ReplyAuthor reply={answer} />
                {asking && answer.author === 'agent' ? (
                  <AnswerText text={answer.body} questions={asking} />
                ) : (
                  <p>{answer.body}</p>
                )}
              </li>
            ))}
          </ol>
        )}
        {asking && <QuestionProgress comment={comment} questions={asking} />}
        {reply?.open ? (
          <ReplyForm
            initial={reply.draft}
            onDraft={reply.onDraft}
            asking={!!asking}
            onCancel={reply.onClose}
            onSend={(body) => {
              reply.onSend(comment.id, body)
              reply.onClose()
            }}
          />
        ) : (
          reply &&
          !answering &&
          comment.replies?.some((item) => item.author === 'agent') && (
            <button type="button" className="link comment-reply-open" onClick={reply.onOpen}>
              {asking ? 'Ask a follow-up' : 'Reply'}
            </button>
          )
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
