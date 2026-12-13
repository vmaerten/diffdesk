import type { Picker } from './ComparisonControls.tsx'

/** The commands on one file: the active one from the menus, the clicked one from its context menu. */
export type FileCommand = 'viewed' | 'copy-path' | 'reveal' | 'comment-file'

/**
 * Named commands. Keys send review commands; in the desktop app, every menu
 * item arrives as a `desktop:command` event naming one of these, the names Go
 * writes in desktop/main.go, and so does every command run from the palette.
 * The file context menu sends `desktop:file-command` with the file
 * (desktop/filemenu.go).
 */
export type ReviewCommand =
  | Picker
  | 'next-file'
  | 'previous-file'
  | 'layer-below'
  | 'layer-above'
  | 'refresh'
  | 'comment'
  | 'comment-review'
  | FileCommand
  | 'unified'
  | 'split'
  | 'working-tree'
  | 'untracked'
  | 'whitespace'
  | 'comments'
  | 'walkthrough'
  | 'generate-walkthrough'
  | 'next-stop'
  | 'previous-stop'
  | 'copy-comments'
  | 'send-comments'
  | 'reset-viewed'
  | 'palette'
  | 'go-to-file'
  | 'code-intelligence-status'

/** The pages Go opens in the browser, named as desktop/about.go's links. */
export type LinkCommand = 'website' | 'release-notes' | 'report-issue' | 'sponsor' | 'buy-coffee'

const LINKS: CommandName[] = [
  'website',
  'release-notes',
  'report-issue',
  'sponsor',
  'buy-coffee',
] satisfies LinkCommand[]

export const isLink = (name: CommandName): name is LinkCommand => LINKS.includes(name)

/**
 * Go's menus open a repository, Settings, About and links and check for
 * updates themselves; only the palette sends those.
 */
export type WindowCommand =
  | LinkCommand
  | 'about'
  | 'reload'
  | 'close-tab'
  | 'shortcuts'
  | 'sidebar'
  | 'open-repository'
  | 'settings'
  | 'install-skill'
  | 'check-updates'
  | 'install-update'
  | 'zoom-in'
  | 'zoom-out'
  | 'zoom-reset'
  | 'wrap-lines'

export type CommandName = ReviewCommand | WindowCommand

export interface CommandEntry {
  name: CommandName
  label: string
  /** The menu that holds it; Refresh, which only has a key, goes with Review. */
  group: string
  /** As macOS menus write it, or the review's single key. */
  keys?: string
}

/**
 * The palette's commands, in the order of the menus. Labels and shortcuts
 * repeat desktop/main.go's, and the single keys App's KEY_COMMANDS.
 */
export const COMMANDS: CommandEntry[] = [
  { name: 'install-update', label: 'Update and Restart…', group: 'Diffdesk' },
  { name: 'about', label: 'About Diffdesk', group: 'Diffdesk' },
  { name: 'check-updates', label: 'Check for Updates…', group: 'Diffdesk' },
  { name: 'settings', label: 'Settings…', group: 'Diffdesk', keys: '⌘,' },
  { name: 'install-skill', label: 'Install Agent Skill…', group: 'Diffdesk' },
  { name: 'open-repository', label: 'Open Repository…', group: 'File', keys: '⌘O' },
  { name: 'close-tab', label: 'Close Review', group: 'File', keys: '⌘W' },
  { name: 'sidebar', label: 'Toggle Sidebar', group: 'View', keys: '⌃⌘S' },
  { name: 'reload', label: 'Reload', group: 'View', keys: '⌘R' },
  { name: 'zoom-in', label: 'Zoom In', group: 'View', keys: '⌘+' },
  { name: 'zoom-out', label: 'Zoom Out', group: 'View', keys: '⌘−' },
  { name: 'zoom-reset', label: 'Actual Size', group: 'View', keys: '⌘0' },
  { name: 'unified', label: 'Unified', group: 'View', keys: '⌘1' },
  { name: 'split', label: 'Split', group: 'View', keys: '⌘2' },
  { name: 'wrap-lines', label: 'Wrap Lines', group: 'View', keys: '⌥Z' },
  { name: 'working-tree', label: 'Include Working Tree', group: 'View' },
  { name: 'untracked', label: 'Include Untracked Files', group: 'View' },
  { name: 'whitespace', label: 'Ignore Whitespace', group: 'View', keys: '⌥⌘W' },
  { name: 'comments', label: 'Comments', group: 'View', keys: '⌥⌘0' },
  { name: 'walkthrough', label: 'Walkthrough', group: 'View' },
  { name: 'generate-walkthrough', label: 'Generate Walkthrough…', group: 'Review' },
  { name: 'next-file', label: 'Next File', group: 'Go', keys: 'j' },
  { name: 'previous-file', label: 'Previous File', group: 'Go', keys: 'k' },
  { name: 'next-stop', label: 'Next Stop', group: 'Go', keys: 'n' },
  { name: 'previous-stop', label: 'Previous Stop', group: 'Go', keys: 'p' },
  { name: 'base', label: 'Choose Base…', group: 'Go', keys: 'b' },
  { name: 'target', label: 'Choose Target…', group: 'Go', keys: 't' },
  { name: 'commit', label: 'Choose Commit…', group: 'Go', keys: 'l' },
  { name: 'stack', label: 'Choose Stack Layer…', group: 'Go', keys: 's' },
  { name: 'layer-below', label: 'Layer Below', group: 'Go', keys: '[' },
  { name: 'layer-above', label: 'Layer Above', group: 'Go', keys: ']' },
  { name: 'viewed', label: 'Mark as Viewed', group: 'Review', keys: 'v' },
  { name: 'comment', label: 'Comment on Selection', group: 'Review', keys: 'c' },
  { name: 'comment-file', label: 'Comment on File…', group: 'Review' },
  { name: 'comment-review', label: 'Comment on Review…', group: 'Review' },
  { name: 'copy-path', label: 'Copy File Path', group: 'Review' },
  { name: 'reveal', label: 'Reveal in Finder', group: 'Review' },
  { name: 'reset-viewed', label: 'Reset Viewed', group: 'Review' },
  { name: 'copy-comments', label: 'Copy All Comments', group: 'Review', keys: '⇧⌘C' },
  { name: 'send-comments', label: 'Send Comments to Agent', group: 'Review', keys: '⇧⌘↩' },
  { name: 'refresh', label: 'Refresh', group: 'Review', keys: 'r' },
  { name: 'shortcuts', label: 'Keyboard Shortcuts', group: 'Help' },
  { name: 'website', label: 'Diffdesk Website', group: 'Help' },
  { name: 'release-notes', label: 'Release Notes', group: 'Help' },
  { name: 'report-issue', label: 'Report an Issue…', group: 'Help' },
  { name: 'sponsor', label: 'Sponsor on GitHub', group: 'Help' },
  { name: 'buy-coffee', label: 'Buy Me a Coffee', group: 'Help' },
  { name: 'code-intelligence-status', label: 'Check IntelliSense Status…', group: 'Help' },
]

/** Run a command the way a menu item does: App and DesktopApp each take theirs. */
export const sendCommand = (name: CommandName) =>
  window.dispatchEvent(new CustomEvent('desktop:command', { detail: name }))

export const commandOf = (event: Event) => (event as CustomEvent<CommandName>).detail

export const fileCommandOf = (event: Event) =>
  (event as CustomEvent<{ command: FileCommand; path: string }>).detail
