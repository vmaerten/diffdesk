import { Fragment, useCallback, useEffect, useState } from 'react'

import type { QuestionStatus, ServedComment } from '../../src/types.ts'
import { CODING_AGENT_LABELS, type CodingAgent } from './desktopSettings.ts'

/** Claude Code's model aliases; Codex answers with its own. */
export const ASK_MODELS = ['sonnet', 'opus', 'haiku'] as const
export type AskModel = (typeof ASK_MODELS)[number]
const MODEL_KEY = 'diffdesk.askModel'

const NO_STATUS: QuestionStatus = {}

/** What a thread needs to put questions to the agent, and to show where they stand. */
export interface Questions {
  agent: Exclude<CodingAgent, 'off'>
  status: QuestionStatus
  model: AskModel
  onModel: (model: AskModel) => void
  ask: (id: string) => void
  stop: () => void
  makeComment: (id: string) => void
  canReveal: (path: string, line: number) => boolean
  reveal: (path: string, line: number) => void
}

/**
 * The branch's question, which Go has the agent answer. Polls while it runs and
 * calls onAnswer once the answer is saved, so the thread shows it at once.
 */
export function useQuestionAnswers(
  repoId: string | null,
  branch: string | undefined,
  query: string | undefined,
  agent: Exclude<CodingAgent, 'off'> | null,
  onAnswer: () => void,
) {
  const [status, setStatus] = useState<QuestionStatus>(NO_STATUS)
  const [model, setModel] = useState<AskModel>(() => {
    const saved = localStorage.getItem(MODEL_KEY)
    return ASK_MODELS.find((value) => value === saved) ?? 'sonnet'
  })
  const request = useCallback(
    async (method: 'GET' | 'POST' | 'DELETE', id?: string): Promise<QuestionStatus | null> => {
      if (!repoId || !branch || query === undefined || !agent) return null
      // POST reads the comparison from the selection, GET and DELETE the branch.
      const params = new URLSearchParams(query)
      params.set('branch', branch)
      try {
        const response = await fetch(
          `/r/${repoId}/api/comments/ask?${params}`,
          method === 'POST'
            ? {
                method,
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ id, agent, model: agent === 'claude' ? model : '' }),
              }
            : { method },
        )
        const body: QuestionStatus & { error?: string } = await response.json()
        if (!response.ok) throw new Error(body.error ?? `HTTP ${response.status}`)
        // Every thread renders from the status: keep it while nothing changed.
        setStatus((current) => (JSON.stringify(current) === JSON.stringify(body) ? current : body))
        return body
      } catch (cause) {
        // Said on the question, as the agent's own failure would be.
        if (id) {
          const log = cause instanceof Error ? cause.message : String(cause)
          setStatus({ failed: { id, agent: CODING_AGENT_LABELS[agent], log } })
        }
        return null
      }
    },
    [repoId, branch, query, agent, model],
  )
  useEffect(() => {
    void request('GET')
  }, [request])
  useEffect(() => {
    if (!status.running) return
    const timer = setTimeout(async () => {
      const next = await request('GET')
      if (next && !next.running) onAnswer()
    }, 1000)
    return () => clearTimeout(timer)
  }, [status, request, onAnswer])
  const onModel = useCallback((next: AskModel) => {
    setModel(next)
    localStorage.setItem(MODEL_KEY, next)
  }, [])
  const ask = useCallback(
    (id: string) => {
      if (!agent) return
      // At once, so the card does not offer Ask again while the request is out.
      setStatus({ running: id, agent: CODING_AGENT_LABELS[agent] })
      void request('POST', id)
    },
    [agent, request],
  )
  /** Stops the agent, or forgets its failure. */
  const stop = useCallback(() => void request('DELETE'), [request])
  return { status, model, onModel, ask, stop }
}

/** Under a question: the agent at work, its failure, or a way to ask again. */
export function QuestionProgress({
  comment,
  questions,
}: {
  comment: ServedComment
  questions: Questions
}) {
  const { status } = questions
  if (status.running === comment.id)
    return (
      <div className="question-progress" role="status">
        <span className="install-spinner" aria-hidden="true" />
        <span>{status.agent} reads the code and answers…</span>
        <span className="spacer" />
        <button type="button" className="button" onClick={questions.stop}>
          Stop
        </button>
      </div>
    )
  if (comment.replies?.at(-1)?.author === 'agent') return null
  const failed = status.failed?.id === comment.id ? status.failed : null
  return (
    <div className={`question-progress${failed ? ' failed' : ''}`}>
      {failed ? (
        <details>
          <summary>{failed.agent} could not answer</summary>
          <pre>{failed.log}</pre>
        </details>
      ) : (
        <span>Not answered</span>
      )}
      <span className="spacer" />
      <button type="button" className="button" onClick={() => questions.ask(comment.id)}>
        Ask again
      </button>
    </div>
  )
}

const REFERENCE = /^([^\s:]+):(\d+)(?:[-–]\d+)?$/

/** An answer, its inline code shown as code and its `path:line` references as links into the diff. */
export function AnswerText({ text, questions }: { text: string; questions: Questions }) {
  return (
    <p>
      {text.split('`').map((part, i) => {
        if (i % 2 === 0) return <Fragment key={i}>{part}</Fragment>
        const [, path = '', line = '0'] = REFERENCE.exec(part) ?? []
        if (path && questions.canReveal(path, Number(line)))
          return (
            <button
              key={i}
              type="button"
              className="answer-reference"
              onClick={() => questions.reveal(path, Number(line))}
            >
              {part}
            </button>
          )
        return <code key={i}>{part}</code>
      })}
    </p>
  )
}
