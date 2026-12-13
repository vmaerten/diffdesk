import { useEffect, useState } from 'react'
import { skillCall, type SkillStatus } from './skills.ts'
import SkillDocument from './SkillDocument.tsx'

const STATE_LABELS: Partial<Record<SkillStatus['state'], string>> = {
  installed: 'Installed',
  edited: 'Edited by you',
}

function detail(agent: SkillStatus): string {
  if (!agent.found) return 'Not found'
  if (agent.state === 'installed')
    return `${agent.path} · ask “open this in Diffdesk” or type ${skillCall(agent.id)}`
  if (agent.state === 'edited') return `${agent.path} is your own: Diffdesk leaves it alone`
  return `Writes ${agent.path}`
}

/** Settings → Agent's Skill section: one row per agent, to install or remove it. */
export default function AgentSkills({ onError }: { onError: (message: string) => void }) {
  const [agents, setAgents] = useState<SkillStatus[] | null>(null)
  const [pending, setPending] = useState<string | null>(null)
  useEffect(() => {
    window.go?.main.desktopApp
      .SkillStatus()
      .then(setAgents)
      .catch((cause) => onError(String(cause)))
  }, [onError])

  const run = async (id: string, change: (id: string) => Promise<SkillStatus[]>) => {
    setPending(id)
    try {
      setAgents(await change(id))
    } catch (cause) {
      onError(String(cause))
    } finally {
      setPending(null)
    }
  }
  const api = window.go?.main.desktopApp
  if (!api || !agents) return null
  return (
    <>
      <h2 className="settings-heading">Skill</h2>
      <div className="settings-group agent-skills">
        {agents.map((agent) => (
          <div className="settings-field" data-agent={agent.id} key={agent.id}>
            <span className="settings-label">
              <span>{agent.label}</span>
              <small>{detail(agent)}</small>
            </span>
            {STATE_LABELS[agent.state] && (
              <span className="skill-state" data-state={agent.state}>
                {STATE_LABELS[agent.state]}
              </span>
            )}
            {agent.state === 'installed' ? (
              <button
                type="button"
                className="button"
                disabled={pending !== null}
                onClick={() => void run(agent.id, (id) => api.RemoveSkill(id))}
              >
                Remove
              </button>
            ) : agent.state === 'missing' ? (
              <button
                type="button"
                className="button"
                disabled={pending !== null || !agent.found}
                onClick={() => void run(agent.id, (id) => api.InstallSkill(id))}
              >
                Install
              </button>
            ) : null}
          </div>
        ))}
      </div>
      <p className="settings-note">
        The skill teaches your agent to open its branch in Diffdesk and to work through your
        comments with <code>diffdesk comments</code>. Diffdesk keeps it up to date, and leaves a
        file you edited alone.
      </p>
      <SkillDocument />
    </>
  )
}
