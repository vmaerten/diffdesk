import { useCallback, useEffect, useState } from 'react'
import DesktopSheet from './DesktopSheet.tsx'
import { CODING_AGENT_LABELS, type CodingAgent } from './desktopSettings.ts'
import type { AgentSession, GenerationStatus } from '../../src/types.ts'

type Method = 'GET' | 'POST' | 'DELETE'
type GenerationRequest = { agent: string; instructions?: string; session?: string }

/**
 * The branch's walkthrough generation, which Go runs. Polls while an agent
 * writes, and calls onDone once it has saved the walkthrough.
 */
export function useWalkthroughGeneration(
  repoId: string | null,
  branch: string | undefined,
  query: string | undefined,
  onDone: () => void,
) {
  const [status, setStatus] = useState<GenerationStatus | null>(null)
  const [error, setError] = useState<string | null>(null)
  // Null while Go reads the agents' transcripts, which takes a second.
  const [sessions, setSessions] = useState<AgentSession[] | null>(null)
  const request = useCallback(
    async (method: Method, body?: GenerationRequest): Promise<GenerationStatus | null> => {
      if (!repoId || !branch || query === undefined) return null
      // POST reads the comparison from the selection, GET and DELETE the branch.
      const params = new URLSearchParams(query)
      params.set('branch', branch)
      try {
        const response = await fetch(
          `/r/${repoId}/api/walkthrough/generate?${params}`,
          method === 'POST'
            ? {
                method,
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(body),
              }
            : { method },
        )
        const reply: GenerationStatus & { error?: string } = await response.json()
        if (!response.ok) throw new Error(reply.error ?? `HTTP ${response.status}`)
        setStatus(reply)
        setError(null)
        return reply
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : String(cause))
        return null
      }
    },
    [repoId, branch, query],
  )
  useEffect(() => {
    if (!status?.running) return
    const timer = setTimeout(async () => {
      const next = await request('GET')
      if (next && !next.running && !next.failed) onDone()
    }, 1000)
    return () => clearTimeout(timer)
  }, [status, request, onDone])
  const listSessions = useCallback(async () => {
    if (!repoId) return
    setSessions(null)
    try {
      const response = await fetch(`/r/${repoId}/api/walkthrough/sessions`)
      const body: { sessions?: AgentSession[]; error?: string } = await response.json()
      if (!response.ok) throw new Error(body.error ?? `HTTP ${response.status}`)
      setSessions(body.sessions ?? [])
    } catch {
      // Generating works without: the sheet offers no conversation.
      setSessions([])
    }
  }, [repoId])
  return {
    status,
    error,
    sessions,
    check: () => {
      void request('GET')
      void listSessions()
    },
    start: (agent: string, instructions: string, session: string | null) =>
      void request('POST', {
        agent,
        instructions: instructions.trim() || undefined,
        session: session ?? undefined,
      }),
    /** Stops the agent, or forgets its failure. */
    cancel: () => void request('DELETE'),
  }
}

const AGENT_NAMES: Record<AgentSession['agent'], string> = { claude: 'Claude Code', codex: 'Codex' }
const relative = new Intl.RelativeTimeFormat('en', { numeric: 'auto' })

/** "just now", "2 hours ago", "yesterday". */
function ago(date: string, now = Date.now()): string {
  const minutes = Math.round((Date.parse(date) - now) / 60_000)
  if (minutes > -1) return 'just now'
  if (minutes > -60) return relative.format(minutes, 'minute')
  if (minutes > -24 * 60) return relative.format(Math.round(minutes / 60), 'hour')
  return relative.format(Math.round(minutes / (24 * 60)), 'day')
}

function describe(session: AgentSession): string {
  const parts = [AGENT_NAMES[session.agent], ago(session.updatedAt)]
  if (session.edited > 0)
    parts.push(`edited ${session.edited} ${session.edited === 1 ? 'file' : 'files'} here`)
  return parts.join(' · ')
}

/** Says what Generate sends and to whom, then follows the agent writing. */
export default function GenerateWalkthrough({
  agent,
  status,
  error,
  files,
  additions,
  deletions,
  replaces,
  instructed,
  sessions,
  onGenerate,
  onCancel,
  onClose,
}: {
  agent: Exclude<CodingAgent, 'off'>
  status: GenerationStatus | null
  error: string | null
  files: number
  additions: number
  deletions: number
  replaces: boolean
  /** Settings → Agent holds instructions, which go with the diff. */
  instructed: boolean
  /** The conversations that worked in the checkout, latest first; null while loading. */
  sessions: AgentSession[] | null
  /** With the chosen conversation's ID, or null to send the diff alone. */
  onGenerate: (session: string | null) => void
  onCancel: () => void
  onClose: () => void
}) {
  // The latest conversation, until the reviewer picks another or None.
  const [picked, setPicked] = useState<string | null | undefined>(undefined)
  const session =
    picked === undefined
      ? (sessions?.[0] ?? null)
      : (sessions?.find((entry) => entry.id === picked) ?? null)
  const generate = () => onGenerate(session?.id ?? null)
  const found = status?.agents.find((entry) => entry.id === agent)
  const label = CODING_AGENT_LABELS[agent]
  const failed = status?.failed
  let action = (
    <button
      type="button"
      className="button primary"
      disabled={!found?.found || sessions === null}
      onClick={generate}
    >
      Generate
    </button>
  )
  if (status?.running)
    action = (
      <button type="button" className="button" onClick={onCancel}>
        Stop
      </button>
    )
  else if (failed)
    action = (
      <button type="button" className="button primary" onClick={generate}>
        Try Again
      </button>
    )
  return (
    <DesktopSheet
      open
      title="Generate Walkthrough"
      className="generate-sheet"
      onClose={onClose}
      actions={action}
      // Done would read as the go-ahead: before the agent runs, the sheet asks.
      dismiss={status?.running ? 'done' : 'cancel'}
    >
      {status?.running ? (
        <p className="generate-running" role="status">
          <span className="install-spinner" aria-hidden="true" />
          {status.running} is writing the walkthrough… It opens here once saved; you can close this
          sheet meanwhile.
        </p>
      ) : failed ? (
        <>
          <p role="alert">{failed.agent} couldn’t write it.</p>
          <pre className="generate-log">{failed.log}</pre>
        </>
      ) : (
        <>
          <p>
            {label} reads this diff, {files} {files === 1 ? 'file' : 'files'} with +{additions} −
            {deletions} lines, and writes a tour of it.
            {replaces && ' It replaces this branch’s walkthrough.'}
            {instructed && ' It follows your instructions from Settings → Agent.'}
          </p>
          {sessions === null ? (
            <p className="generate-note" role="status">
              Looking for the conversation that wrote this change…
            </p>
          ) : (
            sessions.length > 0 && (
              <label className="generate-session">
                <span>Conversation</span>
                <select
                  aria-label="Conversation"
                  value={session?.id ?? ''}
                  onChange={(event) => setPicked(event.target.value || null)}
                >
                  {sessions.map((entry) => (
                    <option key={entry.id} value={entry.id}>
                      {entry.title}
                    </option>
                  ))}
                  <option value="">None: send the diff alone</option>
                </select>
                {session && <small>{describe(session)}</small>}
              </label>
            )
          )}
          <p className="generate-note">
            {session
              ? 'The diff and that conversation’s messages, without tool output, go'
              : 'The diff goes'}{' '}
            to {label}’s provider, signed in as you: Diffdesk keeps no key. The agent gets no tool
            that writes.
          </p>
          {found && !found.found && (
            <p className="generate-missing" role="alert">
              {label} isn’t installed: <code>{agent}</code> isn’t on your login shell’s PATH.
            </p>
          )}
        </>
      )}
      {error && (
        <p className="generate-missing" role="alert">
          {error}
        </p>
      )}
    </DesktopSheet>
  )
}
