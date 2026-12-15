import { memo, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useStableCallback, useWorkerPool } from '@pierre/diffs/react'
import App from './App.tsx'
import Icon from './Icon.tsx'
import { releaseUrl } from './reviewSelection.ts'
import { sameCapacity, splitTabs, tabSizes } from './tabOverflow.ts'
import { useAppearance } from './appearance.ts'
import { commandOf, isLink } from './commands.ts'
import { languageConfig, sendLanguageConfig } from './codeIntelligence.ts'
import ShortcutsSheet from './ShortcutsSheet.tsx'
import SkillSheet from './SkillSheet.tsx'
import type { SkillAPI } from './skills.ts'
import UpdateSheet from './UpdateSheet.tsx'
import type { UpdateSnapshot } from './updates.ts'
import {
  codeLineHeight,
  codeVariables,
  DEFAULT_SETTINGS,
  readSettings,
  type DesktopSettings,
} from './desktopSettings.ts'
import type { SavedView, SavedViewHandle } from './savedView.ts'
import {
  createRepositoryCommentPersistence,
  type CommentPersistence,
} from './commentPersistence.ts'
import { createRepositoryViewedPersistence, type ViewedPersistence } from './viewedPersistence.ts'
import desktopStyles from './desktop.css?inline'
import { debugLog } from './debugLog.ts'
import { startDebugActions } from './debugActions.ts'

interface ReviewTab {
  id: string
  name: string
  /** The checkout, home-relative: ~/dev/repo. */
  path: string
  route: string
  view?: SavedView
}
interface Tabs {
  revision: number
  active: string
  tabs: ReviewTab[]
}
interface DesktopAPI extends SkillAPI {
  Tabs(): Promise<Tabs>
  ActivateTab(id: string): Promise<Tabs>
  CloseTab(id: string): Promise<Tabs>
  UpdateTabURL(id: string, route: string): Promise<Tabs>
  OpenRepository(): Promise<void>
  OpenSettings(): Promise<void>
  SaveTabView(id: string, raw: string): Promise<void>
  Settings(): Promise<string>
  SaveSettings(raw: string): Promise<void>
  RevealInFinder(tabID: string, path: string): Promise<void>
  OpenFileMenu(path: string, x: number, y: number, viewed: boolean): Promise<void>
  AppendDebugEvent(raw: string): Promise<void>
  DebugLog(): Promise<string>
  ClearDebugLog(): Promise<void>
  RevealDebugLog(): Promise<void>
  UpdateStatus(): Promise<UpdateSnapshot>
  CheckForUpdates(): Promise<void>
  DismissUpdate(): Promise<UpdateSnapshot>
  SkipUpdate(): Promise<UpdateSnapshot>
  InstallUpdate(): Promise<UpdateSnapshot>
  OpenAbout(): Promise<void>
  OpenLink(name: string): Promise<void>
  Build(): Promise<BuildInfo>
}
export interface BuildInfo {
  version: string
  commit: string
  buildDate: string
}
declare global {
  interface Window {
    go?: { main: { desktopApp: DesktopAPI } }
    runtime?: {
      EventsOn<T>(name: string, callback: (data: T) => void): () => void
      WindowSetTitle(title: string): void
    }
  }
}
const EMPTY: Tabs = { revision: 0, active: '', tabs: [] }
const Review = memo(App)

export default function DesktopApp() {
  const [state, setState] = useState(EMPTY)
  const [settings, setSettings] = useState<DesktopSettings | null>(null)
  const [zoom, setZoom] = useState(1)
  const changeZoom = useStableCallback((direction: -1 | 0 | 1) => {
    setZoom((current) =>
      direction === 0 ? 1 : Math.max(5, Math.min(20, Math.round(current * 10) + direction)) / 10,
    )
  })
  useLayoutEffect(() => {
    // Scale the root so dialogs and popovers follow the review. Wails clamps
    // native page zoom to 100% on macOS, including its SetZoom method.
    document.documentElement.style.setProperty('--ui-zoom', String(zoom))
    return () => {
      document.documentElement.style.removeProperty('--ui-zoom')
    }
  }, [zoom])
  // Saved like a change from Settings: Go hands it back to every window, Settings included.
  const toggleWrapLines = useStableCallback(() => {
    if (!settings) return
    const next = { ...settings, wrapLines: !settings.wrapLines }
    setSettings(next)
    window.go?.main.desktopApp
      .SaveSettings(JSON.stringify(next))
      .catch((cause) => setError(String(cause)))
  })
  const markSkillOffered = useStableCallback(() => {
    if (!settings) return
    const next = { ...settings, skillOffered: true }
    setSettings(next)
    window.go?.main.desktopApp
      .SaveSettings(JSON.stringify(next))
      .catch((cause) => setError(String(cause)))
  })
  const [shortcutsOpen, setShortcutsOpen] = useState(false)
  const [toolbar, setToolbar] = useState<HTMLElement | null>(null)
  const [sidebarHidden, setSidebarHidden] = useState(() => {
    try {
      return localStorage.getItem('diffdesk.sidebarHidden') === '1'
    } catch {
      return false
    }
  })
  const toggleSidebar = useStableCallback(() => {
    setSidebarHidden((hidden) => {
      try {
        localStorage.setItem('diffdesk.sidebarHidden', hidden ? '0' : '1')
      } catch {
        // The choice still holds for this session.
      }
      return !hidden
    })
  })
  const syntaxTheme = useAppearance(settings ?? DEFAULT_SETTINGS)
  // The pool highlights with its own options, which nothing else updates: the
  // theme, and the token transformer that hover and ⌘-click need on each token.
  const pool = useWorkerPool()
  const tokens = settings?.codeIntelligence === true
  useEffect(() => {
    void pool?.setRenderOptions({ theme: syntaxTheme, useTokenTransformer: tokens })
  }, [pool, syntaxTheme, tokens])
  const latest = useRef(EMPTY)
  const [error, setError] = useState<string | null>(null)
  const accept = useRef<(state: Tabs) => void>(() => {})
  const apply = useStableCallback((reply: Promise<Tabs> | undefined) => {
    void reply?.then(accept.current).catch((cause) => setError(String(cause)))
  })
  const views = useRef(new Map<string, SavedView>())
  // Writes and retries outlive the mounted review, and are released when its tab closes.
  const commentStores = useRef(new Map<string, CommentPersistence>())
  const viewedStores = useRef(new Map<string, ViewedPersistence>())
  const viewHandle = useRef<SavedViewHandle>(null)
  useEffect(() => {
    debugLog.configure(settings?.debugLogging ?? false)
    if (!settings?.debugLogging) return
    const stopActions = startDebugActions('review')
    const navigation = performance.getEntriesByType('navigation')[0] as
      | PerformanceNavigationTiming
      | undefined
    debugLog.record('window.ready', { navigation: navigation?.type, window: 'review' })
    const hidden = () => debugLog.record('window.visibility', { state: document.visibilityState })
    const leaving = (event: PageTransitionEvent) =>
      debugLog.record('window.pagehide', { persisted: event.persisted })
    const failed = (event: ErrorEvent) =>
      debugLog.record('window.error', {
        name: event.error?.name,
        file: event.filename.split('/').at(-1),
        line: event.lineno,
        column: event.colno,
      })
    const rejected = (event: PromiseRejectionEvent) =>
      debugLog.record('window.rejection', {
        name: event.reason instanceof Error ? event.reason.name : typeof event.reason,
      })
    document.addEventListener('visibilitychange', hidden)
    window.addEventListener('pagehide', leaving)
    window.addEventListener('error', failed)
    window.addEventListener('unhandledrejection', rejected)
    return () => {
      stopActions()
      document.removeEventListener('visibilitychange', hidden)
      window.removeEventListener('pagehide', leaving)
      window.removeEventListener('error', failed)
      window.removeEventListener('unhandledrejection', rejected)
    }
  }, [settings?.debugLogging])
  useEffect(() => {
    const api = window.go?.main.desktopApp
    const runtime = window.runtime
    if (!api || !runtime) {
      setError('Desktop runtime is unavailable')
      return
    }
    let disposed = false
    const save = async () => {
      const id = latest.current.active
      if (
        !id ||
        document.querySelector('.desktop-review')?.getAttribute('data-active-tab') !== id ||
        !viewHandle.current
      )
        return
      const view = viewHandle.current.capture()
      debugLog.record('view.saved', {
        tab: id,
        path: view.activePath,
        scroll: view.scrollTop,
        composer: view.composer?.key,
      })
      views.current.set(id, view)
      await api.SaveTabView(id, JSON.stringify(view))
    }
    const update = (next: Tabs) => {
      if (disposed || next.revision < latest.current.revision) return
      const previous = latest.current
      if (previous.active !== next.active)
        debugLog.record('tab.changed', { previous: previous.active, next: next.active })
      if (
        previous.active &&
        previous.active !== next.active &&
        next.tabs.some((tab) => tab.id === previous.active)
      )
        void save().catch((cause) => setError(String(cause)))
      for (const id of views.current.keys())
        if (!next.tabs.some((tab) => tab.id === id)) views.current.delete(id)
      for (const stores of [commentStores.current, viewedStores.current])
        for (const id of stores.keys())
          if (!next.tabs.some((tab) => tab.id === id)) stores.delete(id)
      latest.current = next
      const active = next.tabs.find((tab) => tab.id === next.active)
      if (active && !commentStores.current.has(active.id)) {
        const repoId = new URL(active.route, location.href).pathname.split('/')[2] ?? null
        commentStores.current.set(active.id, createRepositoryCommentPersistence(repoId))
        viewedStores.current.set(active.id, createRepositoryViewedPersistence(repoId))
      }
      if (active && !views.current.has(active.id))
        views.current.set(
          active.id,
          active.view?.version === 1
            ? active.view
            : {
                version: 1,
                diffStyle: 'unified',
                commentsOpen: false,
                panelEditor: { editing: null, draft: '' },
                scrollTop: 0,
                composer: null,
                drafts: [],
                expansions: [],
              },
        )
      runtime.WindowSetTitle(active ? `Diffdesk — ${active.name}` : 'Diffdesk')
      // The outgoing review stays mounted until the next render, so detach it before
      // seeding the URL that the next App reads at mount.
      if (previous.active !== next.active) {
        releaseUrl()
        history.replaceState(null, '', active?.route ?? '/')
      }
      setState(next)
    }
    accept.current = update
    const unsubscribe = runtime.EventsOn<Tabs>('desktop:tabs', update)
    apply(api.Tabs())
    const reload = () => {
      void save()
        .then(() => debugLog.flush())
        .then(() => location.reload())
        .catch((cause) => setError(String(cause)))
    }
    // A reload nobody asked for, after the renderer dies, restores the last
    // saved view: keep it close behind the reader, not only saved on the way out.
    let pendingSave: number | undefined
    const saveSoon = () => {
      clearTimeout(pendingSave)
      pendingSave = window.setTimeout(
        () => void save().catch((cause) => setError(String(cause))),
        500,
      )
    }
    const activity = ['scroll', 'input', 'pointerup', 'keyup']
    for (const event of activity)
      document.addEventListener(event, saveSoon, { capture: true, passive: true })
    const closeActive = () => apply(api.CloseTab(latest.current.active))
    const cycle = (event: KeyboardEvent) => {
      if (!event.ctrlKey || event.key !== 'Tab' || latest.current.tabs.length < 2) return
      event.preventDefault()
      const tabs = latest.current.tabs
      const index = tabs.findIndex((tab) => tab.id === latest.current.active)
      const next = tabs[(index + tabs.length + (event.shiftKey ? -1 : 1)) % tabs.length]
      if (next) apply(api.ActivateTab(next.id))
    }
    const failed = (cause: unknown) => setError(String(cause))
    // The window's menu commands; App takes the review's from the same event.
    const runCommand = (event: Event) => {
      const command = commandOf(event)
      debugLog.record('command', { command })
      if (command === 'reload') reload()
      else if (command === 'close-tab') closeActive()
      else if (command === 'shortcuts') setShortcutsOpen(true)
      else if (command === 'sidebar') toggleSidebar()
      else if (command === 'open-repository') api.OpenRepository().catch(failed)
      else if (command === 'settings') api.OpenSettings().catch(failed)
      else if (command === 'about') api.OpenAbout().catch(failed)
      else if (command === 'install-skill') api.OpenAgentSettings().catch(failed)
      else if (isLink(command)) api.OpenLink(command).catch(failed)
      else if (command === 'zoom-in') changeZoom(1)
      else if (command === 'zoom-out') changeZoom(-1)
      else if (command === 'zoom-reset') changeZoom(0)
      else if (command === 'wrap-lines') toggleWrapLines()
    }
    window.addEventListener('desktop:command', runCommand)
    window.addEventListener('keydown', cycle)
    return () => {
      disposed = true
      clearTimeout(pendingSave)
      for (const event of activity) document.removeEventListener(event, saveSoon, { capture: true })
      unsubscribe()
      window.removeEventListener('desktop:command', runCommand)
      window.removeEventListener('keydown', cycle)
    }
  }, [apply, toggleSidebar, changeZoom, toggleWrapLines])
  // The Settings window saves each change, and Go sends it to every window. A
  // change that arrives before the first read is the newer of the two.
  useEffect(() => {
    const unsubscribe = window.runtime?.EventsOn<string>('desktop:settings', (raw) =>
      setSettings(readSettings(raw)),
    )
    window.go?.main.desktopApp
      .Settings()
      .then((raw) => setSettings((current) => current ?? readSettings(raw)))
      .catch((cause) => {
        setError(String(cause))
        setSettings((current) => current ?? DEFAULT_SETTINGS)
      })
    return () => unsubscribe?.()
  }, [])
  // Bumped each time the review server has the settings, so status reads follow them.
  const [languageRevision, setLanguageRevision] = useState(0)
  const languagesSent = useRef(false)
  const languages = settings ? languageConfig(settings) : null
  useEffect(() => {
    if (languages === null) return
    // Off is the review server's default, so a window that never turned code
    // intelligence on has nothing to send. The UI tests share one server
    // between pages, which would otherwise turn it off under each other.
    if (!languagesSent.current && !(JSON.parse(languages) as { enabled: boolean }).enabled) return
    languagesSent.current = true
    let current = true
    const send = async () => {
      await sendLanguageConfig(languages)
      if (current) setLanguageRevision((revision) => revision + 1)
    }
    send().catch((cause) => setError(String(cause)))
    return () => {
      current = false
    }
  }, [languages])
  const tabsArea = useRef<HTMLDivElement>(null)
  const [tabsWidth, setTabsWidth] = useState(Infinity)
  useEffect(() => {
    const area = tabsArea.current
    if (!area) return
    const observer = new ResizeObserver(([entry]) => {
      const width = entry!.contentRect.width
      setTabsWidth((current) => (sameCapacity(current, width) ? current : width))
    })
    observer.observe(area)
    return () => observer.disconnect()
  }, [])
  const focusTab = useRef<string | null>(null)
  useEffect(() => {
    if (!focusTab.current || focusTab.current !== state.active) return
    document.getElementById(`review-tab-${state.active}`)?.focus()
    focusTab.current = null
  }, [state.active])
  const reveal = useStableCallback(async (path: string) =>
    window.go?.main.desktopApp.RevealInFinder(latest.current.active, path),
  )
  const fileMenu = useStableCallback(async (path: string, x: number, y: number, viewed: boolean) =>
    window.go?.main.desktopApp.OpenFileMenu(path, Math.round(x), Math.round(y), viewed),
  )
  const routeChanged = useStableCallback((route: string) => {
    const active = latest.current.tabs.find((tab) => tab.id === latest.current.active)
    if (active && active.route !== route)
      apply(window.go?.main.desktopApp.UpdateTabURL(active.id, route))
  })
  const activate = (id: string) => apply(window.go?.main.desktopApp.ActivateTab(id))
  const close = (id: string) => apply(window.go?.main.desktopApp.CloseTab(id))
  const open = () => {
    void window.go?.main.desktopApp.OpenRepository().catch((cause) => setError(String(cause)))
  }
  const active = state.tabs.find((tab) => tab.id === state.active)
  const layout = splitTabs(
    state.tabs.length,
    state.tabs.findIndex((tab) => tab.id === state.active),
    tabsWidth,
  )
  return (
    <div className="desktop-shell" style={settings ? codeVariables(settings) : undefined}>
      <style>{desktopStyles}</style>
      <header className="desktop-titlebar">
        <div className="titlebar-start">
          <button
            className="titlebar-button"
            aria-label={sidebarHidden ? 'Show sidebar' : 'Hide sidebar'}
            title={`${sidebarHidden ? 'Show' : 'Hide'} sidebar (⌃⌘S)`}
            aria-pressed={!sidebarHidden}
            disabled={!active}
            onClick={toggleSidebar}
          >
            <Icon name="sidebar" />
          </button>
          <button
            className="titlebar-button"
            aria-label="Open repository"
            title="Open repository (⌘O)"
            onClick={open}
          >
            <Icon name="plus" />
          </button>
          <div className="desktop-tabs-area" ref={tabsArea} style={tabSizes}>
            <div
              role="tablist"
              aria-label="Open reviews"
              className={`desktop-tabs${state.tabs.length > 1 ? ' multi' : ''}`}
            >
              {layout.shown.map((index) => {
                const tab = state.tabs[index]!
                const query = new URL(tab.route, location.href).searchParams
                const comparison = `${query.get('base') ?? 'Auto base'} ← ${query.get('target') ?? 'Working tree'}`
                const cut = tab.path.lastIndexOf('/') + 1
                return (
                  <div
                    className={`desktop-tab ${tab.id === state.active ? 'active' : ''}`}
                    key={tab.id}
                  >
                    <button
                      role="tab"
                      id={`review-tab-${tab.id}`}
                      aria-selected={tab.id === state.active}
                      aria-controls="desktop-review"
                      tabIndex={tab.id === state.active ? 0 : -1}
                      title={`${tab.path || tab.name} · ${comparison}`}
                      onClick={() => activate(tab.id)}
                      onKeyDown={(event) => {
                        let next: number | undefined
                        if (event.key === 'ArrowRight') next = (index + 1) % state.tabs.length
                        if (event.key === 'ArrowLeft')
                          next = (index + state.tabs.length - 1) % state.tabs.length
                        if (event.key === 'Home') next = 0
                        if (event.key === 'End') next = state.tabs.length - 1
                        if (next === undefined) return
                        event.preventDefault()
                        event.stopPropagation()
                        const nextTab = state.tabs[next]
                        if (!nextTab) return
                        // It may sit in the » menu until the activation renders it.
                        focusTab.current = nextTab.id
                        activate(nextTab.id)
                      }}
                    >
                      {/* One review reads as its checkout; several, by name. */}
                      {state.tabs.length === 1 && tab.path ? (
                        <>
                          <span className="tab-dir">{tab.path.slice(0, cut)}</span>
                          <span className="tab-name">{tab.path.slice(cut)}</span>
                        </>
                      ) : (
                        <span className="tab-name">{tab.name}</span>
                      )}
                    </button>
                    <button
                      className="desktop-tab-close"
                      aria-label={`Close ${tab.name}`}
                      title="Close review (⌘W)"
                      onClick={() => close(tab.id)}
                    >
                      <Icon name="close" />
                    </button>
                  </div>
                )
              })}
            </div>
            {layout.hidden.length > 0 && (
              <label className="titlebar-more" title="More reviews">
                <Icon name="more" />
                <select
                  aria-label="More reviews"
                  value=""
                  onChange={(event) => activate(event.target.value)}
                >
                  <option value="" disabled>
                    More reviews
                  </option>
                  {layout.hidden.map((index) => {
                    const tab = state.tabs[index]!
                    return (
                      <option key={tab.id} value={tab.id}>
                        {tab.name}
                      </option>
                    )
                  })}
                </select>
              </label>
            )}
          </div>
        </div>
        <div className="titlebar-review" ref={setToolbar} />
      </header>
      {error ? (
        <p role="alert" className="desktop-error">
          {error}
          <button onClick={() => setError(null)}>Dismiss</button>
        </p>
      ) : null}
      {active ? (
        <div
          role="tabpanel"
          id="desktop-review"
          className="desktop-review"
          aria-labelledby={`review-tab-${active.id}`}
          data-active-tab={active.id}
        >
          {settings && (
            <Review
              key={active.id}
              savedView={views.current.get(active.id)}
              viewHandle={viewHandle}
              commentStore={commentStores.current.get(active.id)}
              viewedStore={viewedStores.current.get(active.id)}
              onRouteChange={routeChanged}
              syntaxTheme={syntaxTheme}
              codeLineHeight={codeLineHeight(settings.codeSize)}
              wrapLines={settings.wrapLines}
              toolbar={toolbar}
              sidebarHidden={sidebarHidden}
              onReveal={reveal}
              onFileMenu={fileMenu}
              languageRevision={
                settings.codeIntelligence && languageRevision > 0 ? languageRevision : null
              }
              symbolPanel={settings.symbolPanel}
              codeIntelligenceEnabled={settings.codeIntelligence}
              pullRequests={settings.showPullRequests ? settings.pullRequestPlace : null}
              codingAgent={settings.codingAgent === 'off' ? null : settings.codingAgent}
              walkthroughInstructions={settings.walkthroughInstructions}
            />
          )}
        </div>
      ) : (
        <div className="desktop-empty">
          <h1>Diffdesk</h1>
          <p>Open a repository to start a review.</p>
          <button className="button primary" onClick={open}>
            Open Repository… <kbd>⌘O</kbd>
          </button>
        </div>
      )}
      <UpdateSheet />
      <SkillSheet offered={settings?.skillOffered ?? true} onOffered={markSkillOffered} />
      <ShortcutsSheet open={shortcutsOpen} onClose={() => setShortcutsOpen(false)} />
    </div>
  )
}
