import { useRef, type RefObject } from 'react'

import type { Comment, ServedComment } from '../../src/types.ts'
import type { SaveState } from './commentPersistence.ts'
import CommentCard, { lineLabel } from './CommentCard.tsx'
import { ASK_MODELS, type Questions } from './questions.tsx'

/** Where a comment is being written, or which one is being rewritten. */
export interface Composer {
  /** The annotation this belongs to: path, side and anchor line. */
  key: string
  path: string
  side: 'deletions' | 'additions'
  start: number
  end: number
  /** Id of the comment being edited, or null when writing a new one. */
  editing: string | null
}

interface Props {
  comments: ServedComment[]
  copied: string | null
  onCopy: (comment: ServedComment) => void
  composing: Composer | null
  /** What the diff on screen compares, to spot comments written against another. */
  currentRange: string
  saving: Map<string, SaveState>
  collapsed: Set<string>
  onToggle: (comment: ServedComment) => void
  /**
   * Drafts, held outside this component on purpose.
   *
   * The pane drops an item's element once it leaves the virtual window, which
   * unmounts this card — a draft kept in its own state would be lost to a scroll.
   */
  drafts: RefObject<Map<string, string>>
  /** kind is 'question' for Ask, which the agent answers in the thread. */
  onSubmit: (body: string, kind?: 'question') => void
  onCancel: () => void
  onEdit: (comment: Comment) => void
  onDelete: (id: string) => void
  onResolve: (id: string) => void
  onRetry: (comment: ServedComment) => void
  /** The comment whose reply field is open, if one in this review is. */
  replying: string | null
  onReplying: (id: string | null) => void
  onReply: (id: string, body: string) => void
  /** Absent while no agent is set to answer questions. */
  questions?: Questions
}

export default function CommentThread({
  comments,
  copied,
  onCopy,
  composing,
  currentRange,
  saving,
  collapsed,
  onToggle,
  drafts,
  onSubmit,
  onCancel,
  onEdit,
  onDelete,
  onResolve,
  onRetry,
  replying,
  onReplying,
  onReply,
  questions,
}: Props) {
  const area = useRef<HTMLTextAreaElement>(null)
  const draftKey = composing ? `${composing.key}:${composing.editing ?? 'new'}` : ''

  const submit = (kind?: 'question') => {
    const body = area.current?.value.trim() ?? ''
    if (body) onSubmit(body, kind)
  }
  // Editing keeps what the text is: a comment stays one, a question too.
  const ask = composing && !composing.editing ? questions : undefined

  return (
    <div className="comment-thread">
      {comments.map((comment) => {
        if (composing?.editing === comment.id) return null
        return (
          <CommentCard
            key={comment.id}
            comment={comment}
            currentRange={currentRange}
            state={saving.get(comment.id)}
            collapsed={collapsed.has(comment.id)}
            onToggle={() => onToggle(comment)}
            copied={copied === comment.id}
            onCopy={onCopy}
            onEdit={onEdit}
            onDelete={onDelete}
            onResolve={onResolve}
            onRetry={onRetry}
            questions={questions}
            reply={{
              open: replying === comment.id,
              onOpen: () => onReplying(comment.id),
              onClose: () => {
                drafts.current.delete(`reply:${comment.id}`)
                onReplying(null)
              },
              onSend: onReply,
              draft: drafts.current.get(`reply:${comment.id}`),
              onDraft: (text) => drafts.current.set(`reply:${comment.id}`, text),
            }}
          />
        )
      })}

      {composing && (
        <div className="comment-composer">
          <label>
            <span className="comment-lines">{lineLabel(composing.start, composing.end)}</span>
            <textarea
              // Keyed by target: remounting is what re-reads defaultValue, so an
              // uncontrolled field follows the composer from one line to the next.
              key={draftKey}
              ref={area}
              rows={3}
              autoFocus
              placeholder="What should change here?"
              defaultValue={drafts.current?.get(draftKey) ?? ''}
              // Into the ref, not into state: a keystroke must not re-render the
              // application, and the pane re-measures items only on its own passes.
              onChange={(event) => drafts.current?.set(draftKey, event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Escape') {
                  // The global handler treats Escape as nothing, but the picker
                  // pattern is to stop it here rather than rely on that.
                  event.stopPropagation()
                  onCancel()
                } else if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
                  event.preventDefault()
                  submit(event.altKey && ask ? 'question' : undefined)
                }
              }}
            />
          </label>
          <footer>
            {ask?.agent === 'claude' ? (
              <span className="segmented ask-model" role="group" aria-label="Model">
                {ASK_MODELS.map((model) => (
                  <button
                    key={model}
                    type="button"
                    aria-pressed={ask.model === model}
                    onClick={() => ask.onModel(model)}
                  >
                    {model.charAt(0).toUpperCase() + model.slice(1)}
                  </button>
                ))}
              </span>
            ) : (
              <span className="hint">
                <kbd>⌘</kbd>
                <kbd>↵</kbd> save · <kbd>esc</kbd> cancel
              </span>
            )}
            <span className="spacer" />
            <button type="button" onClick={onCancel}>
              Cancel
            </button>
            <button type="button" className={ask ? undefined : 'primary'} onClick={() => submit()}>
              {composing.editing ? 'Update' : 'Comment'}
              {ask && <kbd>⌘↵</kbd>}
            </button>
            {ask && (
              <button
                type="button"
                className="primary"
                title="The agent reads the code and answers in this thread"
                onClick={() => submit('question')}
              >
                Ask <kbd>⌥⌘↵</kbd>
              </button>
            )}
          </footer>
        </div>
      )}
    </div>
  )
}
