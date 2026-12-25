// Injected only by smoke.py into temporary fixture reviews, in the real WebView.
;(() => {
  const run = async (tabId) => {
    const check = (condition, message) => {
      if (!condition) throw new Error(message)
    }
    const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
    const wait = async (fn, message) => {
      for (let i = 0; i < 300; i++) {
        const value = await fn()
        if (value) return value
        await sleep(100)
      }
      throw new Error(message)
    }
    await wait(
      () => document.querySelector('.desktop-review')?.dataset.activeTab === tabId,
      'Tab never mounted',
    )
    const api = location.pathname.replace(/\/$/, '') + '/api/'
    const diff = async () => (await fetch(api + 'diff' + location.search)).json()
    const report = async (data) => {
      await fetch(window.smokeCollector, {
        method: 'POST',
        mode: 'no-cors',
        body: JSON.stringify(data),
      })
    }
    const host = () => document.querySelector('.diff diffs-container')
    const text = (selector, value) => {
      const area = document.querySelector(selector)
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(area, value)
      area.dispatchEvent(new Event('input', { bubbles: true }))
    }
    try {
      const tabState = await window.go.main.desktopApp.Tabs()
      const expected = tabState.tabs.find((tab) => tab.id === tabId)
      await wait(
        () => document.querySelector('.desktop-review .app')?.dataset.repo === expected.name,
        'Wrong review rendered',
      )
      await wait(() => document.querySelector('.viewed-toggle input'), 'UI never rendered')
      const dark = matchMedia('(prefers-color-scheme: dark)').matches
      const root = document.documentElement
      check(
        root.dataset.theme === (dark ? 'github-dimmed' : 'github-light'),
        'Theme does not follow the macOS appearance',
      )
      check(
        getComputedStyle(root).getPropertyValue('--bg').trim() === (dark ? '#141414' : '#f8f8f6'),
        'Editor palette overrides the desktop palette',
      )
      check(!document.querySelector('.theme-picker'), 'Desktop shows the browser theme picker')
      check(document.querySelectorAll('.app').length === 1, 'Inactive React reviews stay mounted')
      await wait(
        () =>
          host()?.shadowRoot?.querySelector('[data-line]') ||
          document.querySelector('.viewed-toggle input')?.checked,
        'No diff lines',
      )
      check(typeof window.runtime?.ClipboardSetText === 'function', 'No native clipboard runtime')
      const data = await diff()
      const health = await (await fetch('/api/health')).json()
      const name = data.repo.path.split('/').at(-1)
      if (name === 'first' && health.repos.length === 1) {
        const { Window } = await import('/wails/runtime.js')
        const fillsScreen = async () => {
          const size = await Window.Size()
          return (
            (await Window.IsMaximised()) &&
            Math.abs(size.width - screen.availWidth) <= 4 &&
            Math.abs(size.height - screen.availHeight) <= 4
          )
        }
        if (!data.comments.some((c) => c.body === 'persistent desktop fixture')) {
          await wait(fillsScreen, 'Window did not start maximised')
        }
        // Keep the scrolling fixture's viewport fixed across screen sizes,
        // including when the persisted review returns after a restart.
        await Window.UnMaximise()
        await wait(async () => {
          const size = await Window.Size()
          return Math.abs(size.width - 1280) <= 4 && Math.abs(size.height - 800) <= 4
        }, 'Unmaximising did not restore the default window size')
      }
      const minimized = await window.runtime.WindowIsMinimised()
      const baseReport = {
        tabs: tabState.tabs.length,
        tabId,
        mountedReviews: document.querySelectorAll('.app').length,
        name,
        pid: health.pid,
        build: { version: health.version, commit: health.commit, buildDate: health.buildDate },
        repos: health.repos.length,
        minimized,
        path: location.pathname,
        userAgent: navigator.userAgent,
      }
      if (name === 'second é space') {
        check(data.files[0].path === 'other.txt', 'Second repository not selected')
        await report({ ...baseReport, phase: 'second' })
        if (window.smokeSecondAgain)
          window.dispatchEvent(
            new KeyboardEvent('keydown', { key: 'Tab', ctrlKey: true, bubbles: true }),
          )
        window.smokeSecondAgain = true
        return
      }
      if (data.comments.some((c) => c.body === 'persistent desktop fixture')) {
        check('context.txt' in data.viewed, 'Viewed did not persist')
        if (health.repos.length > 1) {
          await wait(
            () =>
              document.querySelector('.comment-composer textarea')?.value ===
              'draft survives desktop tabs',
            'Inline draft not restored',
          )
          await sleep(700)
          const pane = [...document.querySelector('.diff').querySelectorAll('*')].find(
            (el) =>
              ['auto', 'scroll'].includes(getComputedStyle(el).overflowY) &&
              el.scrollHeight > el.clientHeight,
          )
          check(
            pane && Math.abs(pane.scrollTop - expected.view.scrollTop) < 8,
            'Scroll not restored: ' + pane?.scrollTop + ' expected ' + expected.view.scrollTop,
          )
          check(
            document.querySelector('.comment-composer .comment-lines').textContent.includes('20'),
            'Context anchor not restored',
          )
        }
        if (!document.querySelector('.comments-panel:not([hidden])'))
          document.querySelector('.comments-trigger').click()
        await wait(
          () => document.querySelector('.comments-panel:not([hidden])'),
          'Panel did not open',
        )
        // The panel sits beside the diff: the review's shortcuts still work.
        if (!document.querySelector('.comment-composer')) {
          window.dispatchEvent(new KeyboardEvent('keydown', { key: 'b', bubbles: true }))
          await wait(() => document.querySelector('.picker'), 'The comments panel blocks shortcuts')
          document
            .querySelector('.picker-backdrop')
            .dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
          await wait(() => !document.querySelector('.picker'), 'Base picker did not close')
        }
        check(
          document
            .querySelector('.comments-panel')
            .textContent.includes('persistent desktop fixture') ||
            document.querySelector('.panel-editor textarea')?.value === 'panel draft survives',
          'Comment not restored in UI',
        )
        if (health.repos.length > 1 && expected.view?.panelEditor?.editing) {
          await wait(
            () =>
              document.querySelector('.panel-editor textarea')?.value === 'panel draft survives',
            'Panel draft not restored',
          )
          const flag = 'diffdesk-smoke-reload:' + api
          if (!sessionStorage.getItem(flag)) {
            sessionStorage.setItem(flag, '1')
            await report({ ...baseReport, phase: 'restored-editor', panelDraft: true })
            window.dispatchEvent(new CustomEvent('desktop:command', { detail: 'reload' }))
            return
          }
          sessionStorage.removeItem(flag)
          await report({ ...baseReport, phase: 'reloaded-editor', panelDraft: true })
          return
        }
        if (health.repos.length > 1) {
          document.querySelector('.comments-panel .comment-menu-items button').click()
          await wait(
            () => document.querySelector('.panel-editor textarea'),
            'Panel editor unavailable',
          )
          text('.panel-editor textarea', 'panel draft survives')
          await sleep(100)
        }
        await report({
          ...baseReport,
          phase: 'restored',
          viewed: true,
          comment: true,
          draft: health.repos.length > 1,
          viewBytes: JSON.stringify(expected.view ?? {}).length,
        })
        if (health.repos.length === 1) document.querySelector('.desktop-tab-close').click()
        return
      }
      // Settings saves from its own window, and Go hands each save to every
      // window: save as it would, check the review follows and Go kept it, then
      // put them back for the rest of the run.
      const desktopApp = window.go.main.desktopApp
      // Menus and the palette scale the whole document, including the file
      // tree and shadow-root code. Native traffic lights keep their own size.
      await wait(() => innerWidth === 1280, 'WebView did not follow the restored window size')
      const sidebarWidth = document.querySelector('.sidebar').getBoundingClientRect().width
      const lineHeight = () =>
        host()?.shadowRoot?.querySelector('[data-line]')?.getBoundingClientRect().height
      const originalLineHeight = lineHeight()
      const originalSettings = await desktopApp.Settings()
      const pageZoom = () => Number(getComputedStyle(root).zoom)
      const zoom = (detail) => window.dispatchEvent(new CustomEvent('desktop:command', { detail }))
      zoom('zoom-out')
      await wait(() => pageZoom() === 0.9, 'Zoom Out did not reduce page scale')
      zoom('zoom-out')
      await wait(() => pageZoom() === 0.8, 'Repeated Zoom Out did not reduce page scale')
      await wait(
        () => lineHeight() > 0 && lineHeight() < originalLineHeight * 0.85,
        'Code did not follow page zoom',
      )
      check(
        Math.abs(
          document.querySelector('.sidebar').getBoundingClientRect().width - sidebarWidth * 0.8,
        ) < 1,
        'File tree did not follow page zoom',
      )
      check(
        document.querySelector('.titlebar-button').getBoundingClientRect().left >= 80,
        'Zoom moved toolbar controls under the native window buttons',
      )
      check(
        Math.abs(
          document.querySelector('.desktop-shell').getBoundingClientRect().bottom - innerHeight,
        ) < 1,
        'Zoom left an empty area at the bottom of the window',
      )
      zoom('zoom-in')
      await wait(() => pageZoom() === 0.9, 'Zoom In did not increase page scale')
      zoom('zoom-reset')
      await wait(() => pageZoom() === 1, 'Actual Size did not reset page scale')
      await wait(() => lineHeight() === originalLineHeight, 'Actual Size did not restore code size')
      check((await desktopApp.Settings()) === originalSettings, 'Zoom changed saved preferences')
      // Leave the review at 80% while the remaining checks exercise context
      // expansion, pointer selection, comments and saved views under zoom.
      zoom('zoom-out')
      zoom('zoom-out')
      await wait(() => pageZoom() === 0.8, 'Page zoom did not settle before review checks')
      check(
        (await desktopApp.UpdateStatus()).status === 'idle',
        'Unexpected update prompt at startup',
      )
      await desktopApp.CheckForUpdates()
      await wait(
        () => document.querySelector('.update-details'),
        'Native update state did not reach the sheet',
      )
      check(
        (await desktopApp.UpdateStatus()).status === 'error',
        'Test check reached a real updater',
      )
      document.querySelector('.update-sheet footer button').click()
      await wait(
        () => !document.querySelector('dialog.update-sheet[open]'),
        'Dismiss did not clear native update state',
      )
      check(
        (await desktopApp.UpdateStatus()).status === 'idle',
        'Dismiss did not reach the updater',
      )
      const original = (await desktopApp.Settings()) || JSON.stringify({ version: 1 })
      await desktopApp.SaveSettings(
        JSON.stringify({
          ...JSON.parse(original),
          appearance: dark ? 'light' : 'dark',
          codeSize: 13,
          debugLogging: true,
        }),
      )
      await wait(
        () => root.dataset.theme === (dark ? 'github-light' : 'github-dimmed'),
        'Appearance did not apply',
      )
      check(root.dataset.material === 'opaque', 'Chrome stays translucent over the other mode')
      await wait(
        () =>
          document.querySelector('.desktop-shell').style.getPropertyValue('--code-size') === '13px',
        'Code size did not apply',
      )
      check(JSON.parse(await desktopApp.Settings()).codeSize === 13, 'Settings not saved')
      await wait(
        async () => (await desktopApp.DebugLog()).includes('window.ready'),
        'Debug logging did not reach the native file',
      )
      await desktopApp.SaveSettings(original)
      await wait(
        async () => (await desktopApp.DebugLog()).includes('logging.disabled'),
        'Debug logging did not turn off',
      )
      await desktopApp.ClearDebugLog()
      check((await desktopApp.DebugLog()) === '', 'Native debug log did not clear')
      await wait(
        () => root.dataset.theme === (dark ? 'github-dimmed' : 'github-light'),
        'System appearance did not return',
      )
      check(root.dataset.material === 'translucent', 'Chrome stays opaque under System')
      // A menu command reaches the review: Go dispatches it as an event.
      const layout = () => document.querySelector('.segmented [aria-pressed="true"]')?.textContent
      window.dispatchEvent(new CustomEvent('desktop:command', { detail: 'split' }))
      await wait(() => layout() === 'Split', 'Split command did not apply')
      window.dispatchEvent(new CustomEvent('desktop:command', { detail: 'unified' }))
      await wait(() => layout() === 'Unified', 'Unified command did not apply')
      let contextRequests = 0
      const realFetch = window.fetch
      window.fetch = (...args) => {
        if (String(args[0]).includes('/api/diff-files')) contextRequests++
        return realFetch(...args)
      }
      await wait(
        () => host()?.shadowRoot?.querySelector('[data-expand-index="1"] [data-expand-up]'),
        'No context expansion control',
      )
      host().shadowRoot.querySelector('[data-expand-index="1"] [data-expand-up]').click()
      const cell = await wait(
        () => host()?.shadowRoot?.querySelector('[data-column-number="20"]'),
        'Context did not expand',
      )
      const bounds = cell.getBoundingClientRect()
      const eventOptions = {
        bubbles: true,
        composed: true,
        pointerType: 'mouse',
        pointerId: 1,
        button: 0,
        clientX: bounds.x + 4,
        clientY: bounds.y + bounds.height / 2,
      }
      cell.dispatchEvent(new PointerEvent('pointerdown', { ...eventOptions, buttons: 1 }))
      cell.dispatchEvent(new PointerEvent('pointerup', eventOptions))
      document.activeElement?.blur()
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'c', bubbles: true }))
      await wait(
        () => document.querySelector('.comment-composer textarea'),
        'Composer did not open',
      )
      text('.comment-composer textarea', 'created in native WebView')
      document.querySelector('.comment-composer footer button:last-child').click()
      await wait(
        async () => (await diff()).comments.some((c) => c.body === 'created in native WebView'),
        'UI comment was not saved',
      )
      document.querySelector('.comments-trigger').click()
      await wait(
        () => document.querySelector('.comments-panel:not([hidden]) .comment-menu-items button'),
        'Comment panel not populated',
      )
      document.querySelector('.comments-panel .comment-menu-items button').click()
      await wait(() => document.querySelector('.panel-editor textarea'), 'Editor not opened')
      text('.panel-editor textarea', 'edited in native WebView')
      await sleep(100)
      document.querySelector('.panel-editor button[type="submit"]').click()
      await wait(
        async () => (await diff()).comments.some((c) => c.body === 'edited in native WebView'),
        'Edit not saved',
      )
      document.querySelector('.comments-panel-toolbar button').click()
      await wait(
        () =>
          document.querySelector('.comments-panel-toolbar button').textContent.includes('Copied'),
        'Copy failed',
      )
      const clipboard = await navigator.clipboard.readText()
      check(
        clipboard.includes('edited in native WebView') && clipboard.includes('context.txt:20'),
        'Native clipboard lacks the comment or its location',
      )
      // The Copy All Comments menu item (⇧⌘C) reaches the same clipboard.
      await window.runtime.ClipboardSetText('before the menu copy')
      window.dispatchEvent(new CustomEvent('desktop:command', { detail: 'copy-comments' }))
      await wait(
        async () => (await navigator.clipboard.readText()).includes('edited in native WebView'),
        'Copy command did not reach the clipboard',
      )
      document.querySelector('.comments-panel .danger-action').click()
      await wait(async () => (await diff()).comments.length === 0, 'Delete not saved')
      document.querySelector('[aria-label="Close comments"]').click()
      const fresh = await diff()
      const response = await fetch(api + 'comments' + location.search, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: 'persistent-fixture',
          path: 'context.txt',
          range: fresh.range,
          side: 'additions',
          start: 10,
          end: 10,
          body: 'persistent desktop fixture',
        }),
      })
      check(response.ok, 'Persistence fixture did not save')
      // Leave a draft on expanded context, not on a changed line.
      const draftCell = host().shadowRoot.querySelector('[data-column-number="20"]')
      const draftBounds = draftCell.getBoundingClientRect()
      const draftEvents = {
        ...eventOptions,
        clientX: draftBounds.x + 4,
        clientY: draftBounds.y + draftBounds.height / 2,
      }
      draftCell.dispatchEvent(new PointerEvent('pointerdown', { ...draftEvents, buttons: 1 }))
      draftCell.dispatchEvent(new PointerEvent('pointerup', draftEvents))
      document.activeElement?.blur()
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'c', bubbles: true }))
      await wait(
        () => document.querySelector('.comment-composer textarea'),
        'Draft composer not opened',
      )
      text('.comment-composer textarea', 'draft survives desktop tabs')
      await sleep(100)
      document.querySelector('.viewed-toggle input').click()
      await wait(async () => 'context.txt' in (await diff()).viewed, 'Viewed not saved')
      const scrollPane = [...document.querySelector('.diff').querySelectorAll('*')].find(
        (el) =>
          ['auto', 'scroll'].includes(getComputedStyle(el).overflowY) &&
          el.scrollHeight > el.clientHeight,
      )
      check(scrollPane, 'No scroll pane for session')
      scrollPane.scrollTop = 260
      await sleep(500)
      check(contextRequests > 0, 'Context did not use the API')
      await report({
        ...baseReport,
        phase: 'initial',
        created: true,
        edited: true,
        deleted: true,
        clipboard,
        contextRequests,
        viewed: true,
      })
      window.runtime.WindowMinimise()
    } catch (error) {
      await report({
        phase: 'error',
        error: String(error),
        text: document.body.textContent.slice(0, 2000),
        path: location.pathname,
      })
    }
  }
  let active = ''
  let completed = false
  let duplicateClosed = false
  const report = (data) =>
    fetch(window.smokeCollector, { method: 'POST', mode: 'no-cors', body: JSON.stringify(data) })
  // The Settings window runs this script too, once the last tab is closed.
  const clickSettingsPanes = async () => {
    const find = async (selector, message) => {
      for (let i = 0; i < 50; i++) {
        const found = document.querySelector(selector)
        if (found) return found
        await new Promise((resolve) => setTimeout(resolve, 100))
      }
      throw new Error(message)
    }
    await find('.settings-pane > *', 'Settings never rendered')
    const panes = [...document.querySelectorAll('.settings-panes button')]
    for (const button of panes) {
      const pane = button.textContent
      button.click()
      // A native call that throws blanks the window just after the pane renders.
      await new Promise((resolve) => setTimeout(resolve, 200))
      const content = pane === 'Agent' ? '.agent-skills' : '.settings-pane > *'
      await find(content, `Settings → ${pane} is blank`)
      const error = document.querySelector('.settings-error')
      if (error) throw new Error(`Settings → ${pane}: ${error.textContent}`)
    }
    await report({ phase: 'settings', panes: panes.map((button) => button.textContent) })
  }
  if (location.pathname === '/settings') {
    void clickSettingsPanes().catch((error) => report({ phase: 'error', error: String(error) }))
    return
  }
  const inspect = (state) => {
    if (!state.active) {
      if (active)
        void (async () => {
          for (let i = 0; i < 30 && !document.querySelector('.desktop-empty'); i++)
            await new Promise((resolve) => setTimeout(resolve, 100))
          await report({
            phase: 'empty',
            tabs: state.tabs.length,
            mountedReviews: document.querySelectorAll('.app').length,
            welcome: Boolean(document.querySelector('.desktop-empty')),
          })
          await window.go.main.desktopApp.OpenSettings()
        })()
      active = ''
      return
    }
    if (state.active === active) {
      if (completed)
        void report({
          phase: 'same-tab',
          tabs: state.tabs.length,
          tabId: state.active,
          mountedReviews: document.querySelectorAll('.app').length,
        }).then(() => {
          const tab = state.tabs.find((tab) => tab.id === state.active)
          if (tab?.name === 'second é space' && !duplicateClosed) {
            duplicateClosed = true
            document.querySelector('[aria-label="Close second é space"]').click()
          }
        })
      return
    }
    active = state.active
    completed = false
    void run(state.active)
      .then(() => {
        completed = true
      })
      .catch((error) => report({ phase: 'error', error: String(error) }))
  }
  window.runtime.EventsOn('desktop:tabs', inspect)
  void window.go.main.desktopApp.Tabs().then(inspect)
})()
