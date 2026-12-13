/** Whose the skill file is: none yet, Diffdesk's, or the user's own. */
export type SkillState = 'missing' | 'installed' | 'edited'

/** One agent's row in Settings → Agent, from desktop/skill.go. */
export interface SkillStatus {
  id: string
  label: string
  /** Home-relative: ~/.claude/skills/diffdesk. */
  path: string
  /** The agent's own folder exists, so it runs on this Mac. */
  found: boolean
  state: SkillState
}

export interface SkillAPI {
  SkillStatus(): Promise<SkillStatus[]>
  InstallSkill(id: string): Promise<SkillStatus[]>
  RemoveSkill(id: string): Promise<SkillStatus[]>
  SkillDocument(): Promise<string>
  OpenAgentSettings(): Promise<void>
}

/** The agents the first-launch sheet offers the skill to: none once any agent has a skill file. */
export function skillOffer(statuses: SkillStatus[]): SkillStatus[] {
  if (statuses.some((status) => status.state !== 'missing')) return []
  return statuses.filter((status) => status.found)
}

/** How an agent calls the skill by name. */
export const skillCall = (id: string) => (id === 'codex' ? '$diffdesk' : '/diffdesk')
