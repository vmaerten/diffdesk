// Simulated Wails bindings, so the desktop UI runs in a browser: the dev server and the UI tests.
import { readFileSync } from 'node:fs'
import type { SavedView } from '../web/src/savedView.ts'
import type { UpdateSnapshot } from '../web/src/updates.ts'
import type { SkillStatus } from '../web/src/skills.ts'

export interface DesktopTab {
  id: string
  name: string
  path: string
  route: string
}

/**
 * The bindings the Go side registers, then the bridge Wails injects, for one document.
 *
 * Without `given` tabs, a document loaded on a review route opens as the only
 * tab, so a review is reached by URL as in a browser. `window.desktopFixture`
 * records what the page asked of the native side. Its settings outlive a
 * reload, as the Go side's file does, and are shared with the other pages of
 * the browser context, as with the Settings window: a save reaches each of
 * them as Go's event. Runs in the page: it must stay self-contained.
 */
export function simulateDesktopRuntime(given: DesktopTab[] | null, bridgeSource: string) {
  const route = location.pathname + location.search
  const repoId = decodeURIComponent(location.pathname.split('/')[2] ?? '')
  const opened =
    given ??
    (location.pathname.startsWith('/r/') ? [{ id: '1', name: repoId, path: '', route }] : [])
  const state = { revision: 1, active: opened[0]?.id ?? '', tabs: opened }
  // oxlint-disable-next-line unicorn/consistent-function-scoping -- serialized into the page, where nothing outside this function exists.
  const debugLogKeys = () =>
    Object.keys(localStorage).filter((key) => key.startsWith('desktopFixture.debugLog.'))
  let update: UpdateSnapshot = JSON.parse(
    sessionStorage.getItem('desktopFixture.update') ?? 'null',
  ) ?? {
    revision: 0,
    status: 'idle',
    version: '',
    manager: '',
    notes: '',
    message: '',
    retry: '',
  }
  // No agent is found unless a suite says so, so the first-launch sheet stays away.
  const skills = (): SkillStatus[] =>
    JSON.parse(localStorage.getItem('desktopFixture.skills') ?? 'null') ??
    [
      ['claude', 'Claude Code', '.claude'],
      ['codex', 'Codex', '.codex'],
    ].map(([id, label, dir]) => ({
      id,
      label,
      path: `~/${dir}/skills/diffdesk`,
      found: false,
      state: 'missing',
    }))
  const setSkill = (id: string, skillState: SkillStatus['state']) => {
    const next = skills().map((agent) =>
      agent.id === id ? { ...agent, state: skillState } : agent,
    )
    localStorage.setItem('desktopFixture.skills', JSON.stringify(next))
    return next
  }
  const fixture = {
    clipboard: '',
    /** What SkillStatus reports from now on, across reloads; null brings the default back. */
    setSkills: (list: SkillStatus[] | null) => {
      if (list) localStorage.setItem('desktopFixture.skills', JSON.stringify(list))
      else localStorage.removeItem('desktopFixture.skills')
    },
    agentSettingsOpened: 0,
    get settings() {
      return localStorage.getItem('desktopFixture.settings') ?? ''
    },
    revealed: [] as string[],
    fileMenus: [] as { path: string; viewed: boolean }[],
    settingsOpened: 0,
    opened: [] as string[],
    aboutOpened: 0,
    links: [] as string[],
    savedViews: {} as Record<string, SavedView>,
    updateInstalls: 0,
    updateChecks: 0,
    updateDismissals: 0,
    updateSkips: 0,
    publishUpdate: (patch: Partial<UpdateSnapshot>) => {
      const next = { ...update, ...patch, revision: patch.revision ?? update.revision + 1 }
      if (next.revision >= update.revision) {
        update = next
        sessionStorage.setItem('desktopFixture.update', JSON.stringify(update))
      }
      emit('desktop:update', structuredClone(next))
      return structuredClone(update)
    },
  }
  type Snapshot = typeof state
  const listeners = new Map<string, Set<(data: unknown) => void>>()
  const emit = (name: string, data: unknown) => {
    for (const listener of listeners.get(name) ?? []) listener(data)
  }
  const windows = new BroadcastChannel('desktopFixture')
  windows.addEventListener('message', (event: MessageEvent<{ name: string; data: unknown }>) =>
    emit(event.data.name, event.data.data),
  )
  const snapshot = (): Snapshot => structuredClone(state)
  const publish = () => {
    state.revision++
    emit('desktop:tabs', snapshot())
    return snapshot()
  }
  const runtime = {
    EventsOn: (name: string, callback: (data: unknown) => void) => {
      if (!listeners.has(name)) listeners.set(name, new Set())
      listeners.get(name)!.add(callback)
      return () => listeners.get(name)!.delete(callback)
    },
    WindowSetTitle: () => {},
    ClipboardSetText: async (text: string) => {
      fixture.clipboard = text
      return true
    },
    ClipboardGetText: async () => fixture.clipboard,
    BrowserOpenURL: async (url: string) => {
      fixture.opened.push(url)
    },
  }
  Object.assign(window, { desktopFixture: fixture, runtime })
  window.go = {
    main: {
      desktopApp: {
        Tabs: async () => snapshot(),
        ActivateTab: async (id) => {
          state.active = id
          return publish()
        },
        CloseTab: async (id) => {
          const index = state.tabs.findIndex((tab) => tab.id === id)
          if (index < 0) return snapshot()
          state.tabs.splice(index, 1)
          if (state.active === id)
            state.active = state.tabs[Math.min(index, state.tabs.length - 1)]?.id ?? ''
          return publish()
        },
        UpdateTabURL: async (id, next) => {
          const tab = state.tabs.find((candidate) => candidate.id === id)
          if (!tab || id !== state.active) return snapshot()
          tab.route = next
          return publish()
        },
        OpenRepository: async () => {},
        OpenSettings: async () => {
          fixture.settingsOpened += 1
        },
        OpenAbout: async () => {
          fixture.aboutOpened += 1
        },
        OpenLink: async (name) => {
          fixture.links.push(name)
        },
        Build: async () => ({ version: '1.2.3', commit: 'abc1234', buildDate: '' }),
        SkillStatus: async () => skills(),
        InstallSkill: async (id) => {
          const agent = skills().find((entry) => entry.id === id)
          if (!agent || agent.state === 'edited') throw new Error(`cannot install for ${id}`)
          return setSkill(id, 'installed')
        },
        RemoveSkill: async (id) => {
          if (skills().find((entry) => entry.id === id)?.state === 'edited')
            throw new Error(`${id}'s skill is the user's`)
          return setSkill(id, 'missing')
        },
        SkillDocument: async () => '---\nname: diffdesk\n---\n\n# Diffdesk\n',
        OpenAgentSettings: async () => {
          fixture.agentSettingsOpened += 1
        },
        SaveTabView: async (id: string, raw: string) => {
          fixture.savedViews[id] = JSON.parse(raw)
        },
        UpdateStatus: async () => structuredClone(update),
        CheckForUpdates: async () => {
          if (['checking', 'installing', 'restarting'].includes(update.status)) return
          fixture.updateChecks++
          fixture.publishUpdate({ status: 'checking', message: '', retry: '' })
        },
        DismissUpdate: async () => {
          if (['checking', 'installing', 'restarting'].includes(update.status))
            return structuredClone(update)
          fixture.updateDismissals++
          return fixture.publishUpdate({ status: 'idle', message: '', retry: '' })
        },
        SkipUpdate: async () => {
          if (update.status !== 'available') return structuredClone(update)
          fixture.updateSkips++
          return fixture.publishUpdate({ status: 'idle', message: '', retry: '' })
        },
        InstallUpdate: async () => {
          if (update.status !== 'available' && update.retry !== 'install')
            throw new Error('No update is available')
          fixture.updateInstalls++
          return fixture.publishUpdate({ status: 'installing', message: '', retry: '' })
        },
        Settings: async () => fixture.settings,
        // One key per page: two windows appending to a shared key race and drop events.
        AppendDebugEvent: async (raw) => {
          const key = `desktopFixture.debugLog.${JSON.parse(raw).page}`
          localStorage.setItem(key, (localStorage.getItem(key) ?? '') + raw + '\n')
        },
        DebugLog: async () =>
          debugLogKeys()
            .flatMap((key) => localStorage.getItem(key)!.split('\n').filter(Boolean))
            .toSorted((a, b) => JSON.parse(a).time.localeCompare(JSON.parse(b).time))
            .map((line) => line + '\n')
            .join(''),
        ClearDebugLog: async () => {
          for (const key of debugLogKeys()) localStorage.removeItem(key)
        },
        RevealDebugLog: async () => {
          fixture.revealed.push('debug.log')
        },
        SaveSettings: async (raw) => {
          localStorage.setItem('desktopFixture.settings', raw)
          // oxlint-disable-next-line unicorn/require-post-message-target-origin -- a BroadcastChannel has no target origin.
          windows.postMessage({ name: 'desktop:settings', data: raw })
          emit('desktop:settings', raw)
        },
        RevealInFinder: async (_tab, path) => {
          fixture.revealed.push(path)
        },
        OpenFileMenu: async (path, _x, _y, viewed) => {
          fixture.fileMenus.push({ path, viewed })
        },
      },
    },
  }
  new Function(bridgeSource)()
}

export const BRIDGE = readFileSync(new URL('./bridge.js', import.meta.url), 'utf8')
