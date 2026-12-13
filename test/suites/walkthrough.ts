import { readFileSync, realpathSync, rmSync, writeFileSync, mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'

import type { KeyInput } from 'puppeteer-core'

import type { DiffPayload } from '../../src/types.ts'
import { installDesktopRuntime } from '../desktopRuntime.ts'
import { agentHome, poll, type Suite } from '../harness.ts'

const PANEL = '.walkthrough-panel:not([hidden])'

/** Stored as `diffdesk walkthrough set` writes it; without fingerprints, hunks are found by rank. */
const tour = {
  version: 1,
  branch: '',
  range: '',
  workingTree: false,
  author: 'agent',
  createdAt: '2026-10-29T12:00:00Z',
  fingerprints: {},
  walkthrough: {
    version: 1,
    title: 'Grow the core',
    focus: 'The engine gains ten lines; `cache.ts` is new.',
    risk: 'medium',
    facts: ['Adds a cache in front of the parser'],
    chapters: [
      {
        title: 'Core',
        stops: [
          { title: 'Engine grows', summary: 'Ten more lines.', hunks: ['src/core/engine.ts#1'] },
          {
            title: 'A cache',
            summary: 'New file, and the parser shrinks.',
            prose: 'Read `cache.ts` first.',
            hunks: ['src/core/cache.ts#1', 'src/core/parser.ts#1'],
            notes: [{ hunk: 'src/core/cache.ts#1', body: 'The cache itself.' }],
          },
        ],
      },
    ],
  },
}

export default {
  name: 'walkthrough',
  async run({ page, load, url, repoPath }, check) {
    const endpoint = new URL(url())
    const payload = async () =>
      (await (
        await fetch(`${endpoint.origin}${endpoint.pathname}/api/diff${new URL(page.url()).search}`)
      ).json()) as DiffPayload
    const press = async (key: KeyInput) => {
      await page.focus('.diff')
      await page.keyboard.press(key)
    }
    const current = () =>
      page.$eval(`${PANEL} [aria-current="step"] .walkthrough-stop-title`, (title) =>
        title.textContent?.trim(),
      )
    /** Each marker's label and title, without the card's text and buttons. */
    const markers = () =>
      page.$$eval('.walkthrough-marker', (cards) =>
        cards.map(
          (card) =>
            `${card.querySelector('.walkthrough-marker-label')?.textContent}${card.querySelector('.walkthrough-marker-title')?.textContent}`,
        ),
      )

    await load()
    const { commentBranch } = await payload()
    const file = join(
      repoPath,
      '.git',
      'ghl',
      'walkthroughs',
      `${encodeURIComponent(commentBranch)}.json`,
    )

    await press('n')
    await page.waitForSelector(PANEL)
    check(
      'n without a walkthrough opens the panel on how to write one',
      (await page.$eval(PANEL, (panel) => panel.textContent)).includes(
        'diffdesk walkthrough guide',
      ),
    )

    mkdirSync(join(repoPath, '.git', 'ghl', 'walkthroughs'), { recursive: true })
    writeFileSync(file, JSON.stringify({ ...tour, branch: commentBranch }))
    await press('r')
    await page.waitForSelector(`${PANEL} .walkthrough-head`)
    check('a refresh shows the saved walkthrough', (await current()) === 'Engine grows')
    check(
      'the head shows the risk and the facts',
      (await page.$eval(
        `${PANEL} .walkthrough-head`,
        (head) =>
          `${head.querySelector('.walkthrough-risk')?.textContent}|${head.querySelector('.walkthrough-facts')?.textContent}`,
      )) === 'Medium risk|Adds a cache in front of the parser',
    )
    await page.waitForFunction(
      () =>
        [...document.querySelectorAll('.walkthrough-marker')].some((card) =>
          card.textContent?.includes('Stop 1 of 2'),
        ),
      { timeout: 5_000 },
    )
    check(
      'the stop marks its hunk in the diff',
      (await markers()).join() === 'Stop 1 of 2Engine grows',
    )

    await press('n')
    await page.waitForFunction(
      (panel) =>
        document.querySelector(`${panel} [aria-current="step"]`)?.textContent?.includes('A cache'),
      { timeout: 5_000 },
      PANEL,
    )
    check(
      'n moves to the next stop and shows its prose above its code',
      (await page.$eval('.walkthrough-card .walkthrough-prose', (prose) => prose.innerHTML)) ===
        'Read <code>cache.ts</code> first.',
    )
    check(
      'the card shows its hunk’s note',
      (await page.$eval('.walkthrough-card .walkthrough-hunk-note', (note) => note.textContent)) ===
        'The cache itself.',
    )
    await page.waitForFunction(
      () =>
        [...document.querySelectorAll('.walkthrough-marker')].some((card) =>
          card.textContent?.includes('Stop 2 of 2'),
        ),
      { timeout: 5_000 },
    )
    check(
      'its hunks are marked in place of the first stop’s',
      !(await markers()).some((text) => text?.includes('Stop 1')),
    )
    check('one card carries the stop’s text', (await page.$$('.walkthrough-card')).length === 1)
    const stored = await poll(
      async () => JSON.parse(readFileSync(file, 'utf8')) as { read?: number[] },
      (saved) => saved.read?.length === 1,
    )
    check('leaving a stop records it read', JSON.stringify(stored.read) === '[0]')

    await press('p')
    check(
      'p goes back',
      (await poll(current, (title) => title === 'Engine grows')) === 'Engine grows',
    )
    // The card is re-rendered as the diff scrolls to it: click it once it says stop 1.
    await page.waitForFunction(
      () =>
        document.querySelector('.walkthrough-card .walkthrough-marker-label')?.textContent ===
        'Stop 1 of 2',
      { timeout: 5_000 },
    )
    await page.$eval('.walkthrough-card [aria-label="Next stop"]', (button) =>
      (button as HTMLButtonElement).click(),
    )
    check(
      'the card steps as n does',
      (await poll(current, (title) => title === 'A cache')) === 'A cache',
    )

    await page.reload({ waitUntil: 'networkidle0' })
    await page.waitForSelector('.viewed-toggle input', { timeout: 30_000 })
    await press('n')
    await page.waitForSelector(`${PANEL} .walkthrough-head`)
    check(
      'progress survives a reload',
      (await page.$eval(`${PANEL} .walkthrough-progress`, (progress) => progress.textContent)) ===
        '1/2 read',
    )

    // The harness's PATH holds a fake claude, which writes a one-stop tour.
    const settings = await page.browserContext().newPage()
    await installDesktopRuntime(settings)
    await settings.goto(new URL('/settings', page.url()).href, { waitUntil: 'networkidle0' })
    await settings.click('.settings-panes button::-p-text(Agent)')
    await settings.select('select[aria-label="Agent"]', 'claude')
    // Saved on blur.
    await settings.type('textarea[aria-label="Walkthrough instructions"]', 'Write in French.')
    await settings.click('select[aria-label="Agent"]')
    await settings.close()
    await page.bringToFront()
    // The conversation that wrote the change, as Claude Code keeps it.
    const transcript = join(agentHome, '.claude', 'projects', 'walkthrough', 's1.jsonl')
    mkdirSync(dirname(transcript), { recursive: true })
    const cwd = realpathSync(repoPath)
    writeFileSync(
      transcript,
      [
        { type: 'user', cwd, sessionId: 's1', message: { content: 'Grow the engine' } },
        { type: 'ai-title', aiTitle: 'Engine growth', sessionId: 's1' },
      ]
        .map((line) => JSON.stringify(line))
        .join('\n'),
    )
    await page.waitForSelector(`${PANEL} .walkthrough-meta .link-button`, { timeout: 5_000 })
    await page.click(`${PANEL} .walkthrough-meta .link-button`)
    await page.waitForSelector('.generate-sheet select[aria-label="Conversation"]', {
      timeout: 10_000,
    })
    check(
      'Generate offers the conversation that worked in the checkout',
      (await page.$eval('.generate-session', (field) => field.textContent))?.startsWith(
        'ConversationEngine growthNone: send the diff aloneClaude Code · ',
      ),
    )
    check(
      'the sheet says the conversation goes along',
      (await page.$eval('.generate-sheet', (sheet) => sheet.textContent)).includes(
        'The diff and that conversation’s messages, without tool output, go to Claude Code’s provider',
      ),
    )
    // None sends the diff alone; the check below reads the sheet then.
    await page.select('.generate-sheet select[aria-label="Conversation"]', '')
    // Enabled once Go has found claude on the PATH.
    await page.waitForSelector('.generate-sheet[open] footer .button.primary:not([disabled])')
    check(
      'Generate says where the diff goes',
      (await page.$eval('.generate-sheet', (sheet) => sheet.textContent)).includes(
        'The diff goes to Claude Code’s provider',
      ),
    )
    check(
      'Generate says the instructions go along',
      (await page.$eval('.generate-sheet', (sheet) => sheet.textContent)).includes(
        'It follows your instructions from Settings → Agent.',
      ),
    )
    await page.select('.generate-sheet select[aria-label="Conversation"]', 'claude:s1')
    const sent = page.waitForRequest(
      (request) =>
        request.url().includes('/api/walkthrough/generate') && request.method() === 'POST',
    )
    await page.click('.generate-sheet footer .button.primary')
    check(
      'Generate sends the instructions and the conversation with the agent',
      (await sent).postData() ===
        JSON.stringify({ agent: 'claude', instructions: 'Write in French.', session: 'claude:s1' }),
    )
    await page.waitForFunction(
      (panel) =>
        document.querySelector(`${panel} .walkthrough-head h3`)?.textContent === 'Generated tour',
      { timeout: 10_000 },
      PANEL,
    )
    check(
      'the generated walkthrough replaces the old one, and the sheet closes',
      (await page.$eval(`${PANEL} .walkthrough-meta`, (meta) => meta.textContent))?.startsWith(
        'By Claude Code',
      ) && !(await page.$('.generate-sheet[open]')),
    )

    rmSync(file)
  },
} satisfies Suite
