import { useEffect, useId, useRef, useState } from 'react'
import { skillOffer, type SkillStatus } from './skills.ts'
import SkillDocument from './SkillDocument.tsx'

/**
 * Offers the agent skill once, at the first launch that finds an agent with no
 * skill yet. Install or Not now, it never comes back: Settings → Agent installs
 * it later.
 */
export default function SkillSheet({
  offered,
  onOffered,
}: {
  /** True until the settings are read, so the sheet never shows before them. */
  offered: boolean
  onOffered: () => void
}) {
  const [agents, setAgents] = useState<SkillStatus[]>([])
  const [chosen, setChosen] = useState<string[]>([])
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const dialog = useRef<HTMLDialogElement>(null)
  const titleId = useId()

  useEffect(() => {
    const api = window.go?.main.desktopApp
    if (offered || !api) return
    let disposed = false
    void (async () => {
      let offer: SkillStatus[]
      try {
        offer = skillOffer(await api.SkillStatus())
      } catch {
        // An offer, not a need: Settings → Agent shows the same error if it lasts.
        return
      }
      if (disposed) return
      setAgents(offer)
      setChosen(offer.map((agent) => agent.id))
    })()
    return () => {
      disposed = true
    }
  }, [offered])

  const shown = !offered && agents.length > 0
  useEffect(() => {
    const element = dialog.current
    if (!element) return
    if (shown && !element.open) element.showModal()
    else if (!shown && element.open) element.close()
  }, [shown])

  const install = async () => {
    const api = window.go?.main.desktopApp
    if (!api) return
    setPending(true)
    setError(null)
    try {
      for (const id of chosen) await api.InstallSkill(id)
      onOffered()
    } catch (cause) {
      setError(String(cause))
    } finally {
      setPending(false)
    }
  }

  return (
    <dialog
      ref={dialog}
      className="desktop-sheet skill-sheet"
      aria-labelledby={titleId}
      onCancel={(event) => {
        event.preventDefault()
        if (!pending) onOffered()
      }}
    >
      {shown && (
        <>
          <h2 id={titleId}>Teach your agent Diffdesk</h2>
          <div className="desktop-sheet-body">
            <p>
              With the Diffdesk skill, your agent opens its branch here when you ask, and works
              through your comments with <code>diffdesk comments</code>, without Copy all. Settings
              → Agent installs or removes it later.
            </p>
            <div className="skill-sheet-agents">
              {agents.map((agent) => (
                <label key={agent.id}>
                  <input
                    type="checkbox"
                    checked={chosen.includes(agent.id)}
                    onChange={(event) =>
                      setChosen((current) =>
                        event.target.checked
                          ? [...current, agent.id]
                          : current.filter((id) => id !== agent.id),
                      )
                    }
                  />
                  {agent.label}
                  <small>{agent.path}</small>
                </label>
              ))}
            </div>
            <SkillDocument />
            {error && (
              <p className="settings-error" role="alert">
                {error}
              </p>
            )}
          </div>
          <footer>
            <button type="button" className="button" disabled={pending} onClick={onOffered}>
              Not Now
            </button>
            <button
              type="button"
              className="button primary"
              disabled={pending || chosen.length === 0}
              onClick={() => void install()}
            >
              Install
            </button>
          </footer>
        </>
      )}
    </dialog>
  )
}
