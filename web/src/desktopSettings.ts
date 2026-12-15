import type { CSSProperties } from 'react'
import { DEFAULT_APPEARANCE, type Appearance, type AppearanceSettings } from './appearance.ts'
import { THEMES, type ThemeId } from './theme.ts'

/** Where the pull request shows: a pill in the title bar, or text in the status bar. */
export type PullRequestPlace = 'title-bar' | 'status-bar'

export const CODE_FONTS = ['SF Mono', 'Menlo', 'JetBrains Mono', 'Fira Code'] as const
export const CODE_SIZE = { min: 10, max: 18 } as const

/** The languages the review server knows, each with the choices its setting takes. */
export const LANGUAGE_SERVERS = {
  go: ['auto', 'off'],
  typescript: ['auto', 'tsc', 'tsrs', 'typescript-language-server', 'off'],
  python: ['auto', 'basedpyright', 'pyright', 'ty', 'off'],
  terraform: ['auto', 'off'],
  helm: ['auto', 'off'],
  rust: ['auto', 'off'],
} as const satisfies Record<string, readonly string[]>
export type LanguageId = keyof typeof LANGUAGE_SERVERS

/** The agent CLIs Generate Walkthrough and Ask can run, by the IDs Go knows them by. */
export const CODING_AGENTS = ['off', 'claude', 'codex'] as const
export type CodingAgent = (typeof CODING_AGENTS)[number]
export const CODING_AGENT_LABELS: Record<CodingAgent, string> = {
  off: 'Off',
  claude: 'Claude Code',
  codex: 'Codex',
}

export interface DesktopSettings extends AppearanceSettings {
  version: 1
  /** One of CODE_FONTS, or any font installed on the Mac. */
  codeFont: string
  codeSize: number
  /** Long lines continue below instead of scrolling the file sideways. */
  wrapLines: boolean
  /** Read by the app when it opens its window: a change applies at the next launch. */
  compactTitleBar: boolean
  /** Local action and scroll diagnostics, without source or comment text. */
  debugLogging: boolean
  /** Hover and definitions from the language servers installed on this Mac. */
  codeIntelligence: boolean
  /** References in a Symbol tab beside Comments, under code intelligence. */
  symbolPanel: boolean
  languageServers: Record<LanguageId, string>
  /** Through the GitHub CLI, when it is installed and signed in. */
  showPullRequests: boolean
  pullRequestPlace: PullRequestPlace
  /** Beta: the agent that writes walkthroughs and answers questions. */
  codingAgent: CodingAgent
  /** Added to the prompt of each generated walkthrough, after the guide. */
  walkthroughInstructions: string
  /** The first-launch sheet offered the agent skill: it never comes back. */
  skillOffered: boolean
}

export const DEFAULT_SETTINGS: DesktopSettings = {
  version: 1,
  ...DEFAULT_APPEARANCE,
  codeFont: 'SF Mono',
  codeSize: 12,
  wrapLines: false,
  compactTitleBar: false,
  debugLogging: false,
  codeIntelligence: false,
  symbolPanel: true,
  languageServers: {
    go: 'auto',
    typescript: 'auto',
    python: 'auto',
    terraform: 'auto',
    helm: 'auto',
    rust: 'auto',
  },
  showPullRequests: true,
  pullRequestPlace: 'title-bar',
  codingAgent: 'off',
  walkthroughInstructions: '',
  skillOffered: false,
}

export const MAX_INSTRUCTIONS = 2000

const APPEARANCES: readonly Appearance[] = ['system', 'light', 'dark']
const PULL_REQUEST_PLACES: readonly PullRequestPlace[] = ['title-bar', 'status-bar']

/** A family name that is safe to quote into a CSS font-family list. */
export function isFontName(name: string): boolean {
  return /^[\p{L}\p{N} ._-]{1,64}$/u.test(name)
}

/** Keeps each stored value that is still valid, and the default for the rest. */
export function readSettings(raw: string): DesktopSettings {
  let stored: Record<string, unknown> = {}
  try {
    const parsed: unknown = JSON.parse(raw)
    if (parsed && typeof parsed === 'object') stored = parsed as Record<string, unknown>
  } catch {
    // Nothing stored yet, or nothing readable: the defaults stand.
  }
  const theme = (mode: 'light' | 'dark'): ThemeId => {
    const entry = THEMES.find((option) => option.id === stored[mode] && option.mode === mode)
    return entry ? entry.id : DEFAULT_SETTINGS[mode]
  }
  const {
    appearance,
    codeFont,
    codeSize,
    wrapLines,
    compactTitleBar,
    debugLogging,
    codeIntelligence,
    symbolPanel,
    languageServers,
    showPullRequests,
    pullRequestPlace,
    codingAgent,
    walkthroughInstructions,
    skillOffered,
  } = stored
  const servers = (
    languageServers && typeof languageServers === 'object' ? languageServers : {}
  ) as Record<string, unknown>
  return {
    version: 1,
    appearance: APPEARANCES.find((value) => value === appearance) ?? DEFAULT_SETTINGS.appearance,
    light: theme('light'),
    dark: theme('dark'),
    codeFont:
      typeof codeFont === 'string' && isFontName(codeFont.trim())
        ? codeFont.trim()
        : DEFAULT_SETTINGS.codeFont,
    codeSize:
      Number.isInteger(codeSize) &&
      (codeSize as number) >= CODE_SIZE.min &&
      (codeSize as number) <= CODE_SIZE.max
        ? (codeSize as number)
        : DEFAULT_SETTINGS.codeSize,
    wrapLines: typeof wrapLines === 'boolean' ? wrapLines : DEFAULT_SETTINGS.wrapLines,
    compactTitleBar:
      typeof compactTitleBar === 'boolean' ? compactTitleBar : DEFAULT_SETTINGS.compactTitleBar,
    debugLogging: typeof debugLogging === 'boolean' ? debugLogging : DEFAULT_SETTINGS.debugLogging,
    codeIntelligence:
      typeof codeIntelligence === 'boolean' ? codeIntelligence : DEFAULT_SETTINGS.codeIntelligence,
    symbolPanel: typeof symbolPanel === 'boolean' ? symbolPanel : DEFAULT_SETTINGS.symbolPanel,
    languageServers: Object.fromEntries(
      Object.entries(LANGUAGE_SERVERS).map(([id, choices]) => {
        const choice = servers[id]
        return [id, (choices as readonly unknown[]).includes(choice) ? choice : 'auto']
      }),
    ) as Record<LanguageId, string>,
    showPullRequests:
      typeof showPullRequests === 'boolean' ? showPullRequests : DEFAULT_SETTINGS.showPullRequests,
    pullRequestPlace:
      PULL_REQUEST_PLACES.find((value) => value === pullRequestPlace) ??
      DEFAULT_SETTINGS.pullRequestPlace,
    codingAgent:
      CODING_AGENTS.find((value) => value === codingAgent) ?? DEFAULT_SETTINGS.codingAgent,
    walkthroughInstructions:
      typeof walkthroughInstructions === 'string'
        ? walkthroughInstructions.slice(0, MAX_INSTRUCTIONS)
        : DEFAULT_SETTINGS.walkthroughInstructions,
    skillOffered: typeof skillOffered === 'boolean' ? skillOffered : DEFAULT_SETTINGS.skillOffered,
  }
}

/**
 * Saves one document at a time, and only the latest of those that came in the
 * meantime: Wails runs each call on its own goroutine, so two saves in flight
 * could land in either order.
 */
export function latestSaver(
  save: (raw: string) => Promise<void>,
  failed: (cause: unknown) => void,
): (raw: string) => void {
  let next: string | null = null
  let saving = false
  return (raw) => {
    next = raw
    if (saving) return
    saving = true
    void (async () => {
      while (next !== null) {
        const current = next
        next = null
        await save(current).catch(failed)
      }
      saving = false
    })()
  }
}

/** SF Mono is the system stack (--mono in desktop.css); any other family falls back to it. */
function codeFontFamily(font: string): string {
  return font === 'SF Mono' ? 'var(--mono)' : `"${font}", var(--mono)`
}

export function codeLineHeight(size: number): number {
  return Math.round(size * 1.65)
}

/** The code font and size, as the --code-* properties desktop.css reads. */
export function codeVariables(settings: DesktopSettings): CSSProperties {
  return {
    '--code-font': codeFontFamily(settings.codeFont),
    '--code-size': `${settings.codeSize}px`,
    '--code-line-height': `${codeLineHeight(settings.codeSize)}px`,
  } as CSSProperties
}
