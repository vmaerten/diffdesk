import { useCallback, useState } from 'react'
import type { Agent } from '../../src/types.ts'

export interface AgentList {
  /** Rex answered; without it, Copy all stays the only way out. */
  available: boolean
  agents: Agent[]
}

const NONE: AgentList = { available: false, agents: [] }

/** The agent comments go to: the one picked for this review, else the only one in its checkout. */
export function agentTarget(agents: Agent[], picked: string | null): Agent | null {
  const chosen = agents.find((agent) => agent.block === picked)
  if (chosen) return chosen
  const matching = agents.filter((agent) => agent.matches)
  return matching.length === 1 ? matching[0]! : null
}

export const agentLabel = (agent: Agent) => `${agent.title} · ${agent.session} · tab ${agent.tab}`

/** The Rex agents, and the one picked for the review of `branch`, remembered across launches. */
export function useAgents(repoId: string | null, branch: string | undefined) {
  const [list, setList] = useState<AgentList>(NONE)
  const [, setPicks] = useState(0)
  const storageKey = repoId && branch !== undefined ? `diffdesk.agent.${repoId}.${branch}` : null
  const picked = storageKey ? localStorage.getItem(storageKey) : null
  const refresh = useCallback(async (): Promise<AgentList> => {
    if (!repoId) return NONE
    try {
      const response = await fetch(`/r/${repoId}/api/agents`)
      const body: AgentList = response.ok ? await response.json() : NONE
      setList(body)
      return body
    } catch {
      setList(NONE)
      return NONE
    }
  }, [repoId])
  const pick = useCallback(
    (block: string) => {
      if (storageKey) localStorage.setItem(storageKey, block)
      setPicks((count) => count + 1)
    },
    [storageKey],
  )
  return {
    ...list,
    picked,
    target: agentTarget(list.agents, picked),
    refresh,
    pick,
  }
}
