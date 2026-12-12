import type { Agent } from '../../src/types.ts'
import DesktopSheet from './DesktopSheet.tsx'
import { agentLabel } from './agents.ts'

/** Choose the Rex pane that comments go to; those in the reviewed checkout come first. */
export default function AgentPicker({
  open,
  agents,
  picked,
  sending,
  onPick,
  onRefresh,
  onClose,
}: {
  open: boolean
  agents: Agent[]
  picked: string | null
  /** How many comments go out once an agent is picked; 0 when only changing it. */
  sending: number
  onPick: (agent: Agent) => void
  onRefresh: () => void
  onClose: () => void
}) {
  const matching = agents.filter((agent) => agent.matches)
  const others = agents.filter((agent) => !agent.matches)
  const row = (agent: Agent) => (
    <li key={agent.block}>
      <button
        type="button"
        className="agent-row"
        aria-current={agent.block === picked || undefined}
        // Enter would answer the question Claude Code is asking.
        disabled={agent.state === 'blocked'}
        onClick={() => onPick(agent)}
      >
        <span className={`agent-dot ${agent.state}`} aria-hidden="true" />
        <span className="agent-what">
          {agentLabel(agent)}
          <small>
            {agent.cwd} · {agent.state === 'blocked' ? 'waiting for an answer' : agent.state}
          </small>
        </span>
      </button>
    </li>
  )
  return (
    <DesktopSheet
      open={open}
      title={sending > 0 ? `Send ${sending} to which agent?` : 'Choose an agent'}
      className="agent-picker"
      onClose={onClose}
      actions={
        <button type="button" className="button" onClick={onRefresh}>
          Refresh
        </button>
      }
    >
      {agents.length === 0 ? (
        <p>
          No Claude Code session runs in Rex. Start <code>claude</code> in a pane, then refresh.
        </p>
      ) : (
        <>
          <p>Diffdesk remembers the choice for this review.</p>
          {matching.length > 0 && <ul aria-label="In this checkout">{matching.map(row)}</ul>}
          {others.length > 0 && (
            <>
              <h3>Other agents</h3>
              <ul aria-label="Other agents">{others.map(row)}</ul>
            </>
          )}
        </>
      )}
    </DesktopSheet>
  )
}
