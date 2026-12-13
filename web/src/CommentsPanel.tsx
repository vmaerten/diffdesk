import { useEffect, useMemo, useState, type ReactNode, type RefObject } from 'react'
import { isQuestion } from '../../src/export.ts'
import type { Agent, ServedComment } from '../../src/types.ts'
import { agentLabel } from './agents.ts'
import type { SaveState } from './commentPersistence.ts'
import CommentCard, { commentLabel } from './CommentCard.tsx'
import Icon from './Icon.tsx'
import { treeOrder } from './fileOrder.ts'
import type { Questions } from './questions.tsx'

/** Sending to a Rex agent; absent without Rex. */
export interface AgentSend {
  target: Agent | null
  /** Open comments not sent yet. */
  unsent: number
  /** Momentary, after a send: how many went. */
  sent: number | null
  onSend: () => void
  onChange: () => void
}

export default function CommentsPanel({
  savedEditor,
  open,
  comments,
  currentRange,
  saving,
  copied,
  copyError,
  onClose,
  onCopy,
  onView,
  canView,
  onUpdate,
  onDelete,
  onResolve,
  agentResolved,
  onReopen,
  onReply,
  onRetry,
  composing,
  onCompose,
  onCreate,
  tabs,
  agent,
  questions,
}: {
  savedEditor?: RefObject<{ editing: string | null; draft: string }>
  open: boolean
  comments: ServedComment[]
  currentRange: string
  saving: Map<string, SaveState>
  copied: string | null
  copyError: string | null
  onClose: () => void
  onCopy: (comment?: ServedComment) => void
  onView: (comment: ServedComment) => void
  canView: (comment: ServedComment) => boolean
  onUpdate: (comment: ServedComment, body: string) => void
  onDelete: (id: string) => void
  onResolve: (id: string) => void
  /** Comments the agent resolved: out of the review, kept here to check. */
  agentResolved: ServedComment[]
  onReopen: (id: string) => void
  onReply: (id: string, body: string) => void
  onRetry: (comment: ServedComment) => void
  /** The file a new comment is being written on; '' for the whole review. */
  composing: string | null
  onCompose: (path: string | null) => void
  /** A new comment on a whole file, or on the whole review for ''. */
  onCreate: (path: string, body: string) => void
  /** Comments and Symbol, in place of the title, while code intelligence shows both. */
  tabs?: ReactNode
  /** Absent while no agent answers questions. */
  questions?: Questions
  agent?: AgentSend
}) {
  const [editing, setEditing] = useState<string | null>(savedEditor?.current.editing ?? null)
  const [draft, setDraft] = useState(savedEditor?.current.draft ?? '')
  const [replying, setReplying] = useState<string | null>(null)
  const replyTo = (comment: ServedComment) => ({
    open: replying === comment.id,
    onOpen: () => setReplying(comment.id),
    onClose: () => setReplying(null),
    onSend: onReply,
  })
  useEffect(() => {
    if (savedEditor) savedEditor.current = { editing, draft }
  }, [savedEditor, editing, draft])
  const [newDraft, setNewDraft] = useState('')
  const groups = useMemo(() => {
    const paths = new Set(comments.map((comment) => comment.path))
    if (composing !== null) paths.add(composing)
    // The review first, then files in the tree's order, as the panel reads.
    const order = treeOrder([...paths].filter(Boolean))
    const rank = (path: string) => (path ? order.get(path)! : -1)
    const result = new Map<string, ServedComment[]>(
      [...paths].toSorted((a, b) => rank(a) - rank(b)).map((path) => [path, []]),
    )
    for (const comment of comments.toSorted(
      (a, b) => a.start - b.start || a.createdAt.localeCompare(b.createdAt),
    ))
      result.get(comment.path)!.push(comment)
    return [...result]
  }, [comments, composing])
  const create = () => {
    if (composing === null || !newDraft.trim()) return
    onCreate(composing, newDraft.trim())
    setNewDraft('')
  }
  const cancelCreate = () => {
    setNewDraft('')
    onCompose(null)
  }
  const update = (comment: ServedComment) => {
    if (!draft.trim()) return
    onUpdate(comment, draft.trim())
    setEditing(null)
  }
  const toolbar = (
    <div className="comments-panel-toolbar">
      <button
        type="button"
        className={agent ? 'button' : 'button primary'}
        disabled={!comments.some((comment) => !isQuestion(comment))}
        onClick={() => onCopy()}
      >
        <Icon name="copy" />
        {copied === 'all' ? 'Copied' : 'Copy all'}
        <kbd>⇧⌘C</kbd>
      </button>
      {agent && (
        <button
          type="button"
          className="button primary agent-send"
          disabled={agent.unsent === 0}
          onClick={agent.onSend}
        >
          {agent.unsent === 0 ? 'All sent' : `Send ${agent.unsent} to agent`}
          <kbd>⇧⌘↩</kbd>
        </button>
      )}
    </div>
  )
  const target = agent && (
    <div className="agent-target">
      <span className={`agent-dot ${agent.target?.state ?? 'none'}`} aria-hidden="true" />
      <span role="status">
        {agent.sent !== null
          ? `Sent ${agent.sent} to ${agent.target ? agentLabel(agent.target) : 'the agent'}`
          : agent.target
            ? `→ ${agentLabel(agent.target)} · ${agent.target.state}`
            : 'No agent chosen'}
      </span>
      <span className="beta-badge">Beta</span>
      <button type="button" className="link" onClick={agent.onChange}>
        {agent.target ? 'Change…' : 'Choose…'}
      </button>
    </div>
  )
  const content = (
    <>
      <div className="comments-panel-head">
        {tabs ?? (
          <h2 id="comments-title">
            <Icon name="comment" /> Comments{' '}
            <span className="counter">
              {comments.filter((comment) => !isQuestion(comment)).length}
            </span>
          </h2>
        )}
        <button
          className="icon-button"
          type="button"
          aria-label="Comment on the review"
          title="Comment on the whole review"
          onClick={() => onCompose('')}
        >
          <Icon name="plus" />
        </button>
        <button className="icon-button" type="button" aria-label="Close comments" onClick={onClose}>
          <Icon name="close" />
        </button>
      </div>
      {copyError && (
        <p className="warning" role="alert">
          {copyError}
        </p>
      )}
      <div className="comments-panel-list">
        {groups.length === 0 && (
          <div className="comments-empty">
            <Icon name="comment" />
            <h3>No comments yet</h3>
            <p>
              Select lines in the diff and press <kbd>c</kbd>, or use the + in the gutter to leave a
              comment. A file's header comments on the whole file, and + above on the whole review.
            </p>
          </div>
        )}
        {open &&
          groups.map(([path, group]) => (
            <section className="comment-file" key={path} aria-label={path || 'Review'}>
              <h3>
                <Icon name={path ? 'file' : 'comment'} />
                <span>{path || 'Review'}</span>
                <span className="counter">{group.length}</span>
              </h3>
              {composing === path && (
                <form
                  className="panel-editor"
                  onSubmit={(event) => {
                    event.preventDefault()
                    create()
                  }}
                >
                  <label>
                    {path ? 'Comment on the whole file' : 'Comment on the whole review'}
                    <textarea
                      autoFocus
                      rows={4}
                      value={newDraft}
                      onChange={(event) => setNewDraft(event.target.value)}
                      onKeyDown={(event) => {
                        if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
                          event.preventDefault()
                          create()
                        } else if (event.key === 'Escape') {
                          event.preventDefault()
                          event.stopPropagation()
                          cancelCreate()
                        }
                      }}
                    />
                  </label>
                  <footer>
                    <button type="button" className="button" onClick={cancelCreate}>
                      Cancel
                    </button>
                    <button type="submit" className="button primary" disabled={!newDraft.trim()}>
                      Comment
                    </button>
                  </footer>
                </form>
              )}
              {group.map((comment) =>
                editing === comment.id ? (
                  <form
                    key={comment.id}
                    className="panel-editor"
                    onSubmit={(event) => {
                      event.preventDefault()
                      update(comment)
                    }}
                  >
                    <label>
                      Edit comment · {commentLabel(comment)}
                      <textarea
                        autoFocus
                        rows={5}
                        value={draft}
                        onChange={(event) => setDraft(event.target.value)}
                        onKeyDown={(event) => {
                          if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
                            event.preventDefault()
                            update(comment)
                          } else if (event.key === 'Escape') {
                            event.preventDefault()
                            event.stopPropagation()
                            setEditing(null)
                          }
                        }}
                      />
                    </label>
                    <footer>
                      <button type="button" className="button" onClick={() => setEditing(null)}>
                        Cancel
                      </button>
                      <button type="submit" className="button primary" disabled={!draft.trim()}>
                        Update
                      </button>
                    </footer>
                  </form>
                ) : (
                  <CommentCard
                    key={comment.id}
                    comment={comment}
                    currentRange={currentRange}
                    state={saving.get(comment.id)}
                    copied={copied === comment.id}
                    onCopy={onCopy}
                    onEdit={(item) => {
                      setEditing(item.id)
                      setDraft(item.body)
                    }}
                    onDelete={onDelete}
                    onResolve={onResolve}
                    onRetry={onRetry}
                    reply={replyTo(comment)}
                    questions={questions}
                  >
                    {comment.path && (
                      <footer className="comment-navigation">
                        {canView(comment) ? (
                          <button className="link" type="button" onClick={() => onView(comment)}>
                            View in diff
                          </button>
                        ) : (
                          <span>Outside the current diff</span>
                        )}
                      </footer>
                    )}
                  </CommentCard>
                ),
              )}
            </section>
          ))}
        {open && agentResolved.length > 0 && (
          <details className="agent-resolved">
            <summary>
              Resolved by the agent <span className="counter">{agentResolved.length}</span>
            </summary>
            {agentResolved.map((comment) => (
              <CommentCard
                key={comment.id}
                comment={comment}
                currentRange={currentRange}
                state={saving.get(comment.id)}
                copied={copied === comment.id}
                onCopy={onCopy}
                onDelete={onDelete}
                onResolve={onResolve}
                // Reopening means the agent got it wrong: say why at once.
                onReopen={(id) => {
                  onReopen(id)
                  setReplying(id)
                }}
                onRetry={onRetry}
              />
            ))}
          </details>
        )}
      </div>
      {toolbar}
      {target}
    </>
  )
  return (
    <aside
      className="comments-panel inline"
      id="comments-panel"
      aria-labelledby={tabs ? undefined : 'comments-title'}
      aria-label={tabs ? 'Comments' : undefined}
      hidden={!open}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && !(event.target instanceof HTMLTextAreaElement)) onClose()
      }}
    >
      {content}
    </aside>
  )
}
