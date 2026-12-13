import { asText } from '../../src/export.ts'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Agent, DiffPayload, StoredState } from '../../src/types.ts'
import { fakeRex } from '../fakeRex.ts'
import { COMMENTS_OPEN, poll, type Suite } from '../harness.ts'

/** Send to agent pastes the open, unsent comments into a Rex pane running Claude Code. */
export default {
  name: 'agent-send',
  async run({ page, load, url, repoPath }, check) {
    const endpoint = new URL(url())
    const api = (route: string) =>
      `${endpoint.origin}${endpoint.pathname}/api/${route}${endpoint.search}`
    const seed = { path: 'src/core/cache.ts', side: 'additions', range: 'main..feature' }
    for (const [id, start, body] of [
      ['agent-one', 24, 'Extract this cache policy.'],
      ['agent-two', 26, 'Name the timeout.'],
    ] as const) {
      const response = await fetch(api('comments'), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ...seed, id, start, end: start, body }),
      })
      check('seed comment accepted', response.ok)
    }
    const gitDir = execFileSync('git', ['-C', repoPath, 'rev-parse', '--absolute-git-dir'], {
      encoding: 'utf8',
    }).trim()
    const stored = () =>
      (JSON.parse(readFileSync(join(gitDir, 'ghl/state.json'), 'utf8')) as StoredState).comments
    const openPanel = async () => {
      await page.click('.comments-trigger')
      await page.waitForSelector(COMMENTS_OPEN)
    }
    const status = () =>
      page.$eval('.agent-target [role="status"]', (el) => el.textContent?.trim() ?? '')

    await load()
    await openPanel()
    check('without Rex, Copy all stands alone', (await page.$('.agent-send')) === null)
    await page.click('[aria-label="Close comments"]')

    fakeRex.list([])
    const listed = page.waitForResponse((response) => /\/api\/agents(?:\?|$)/.test(response.url()))
    await openPanel()
    await listed
    check(
      'Rex without a Claude Code session leaves Copy all alone',
      (await page.$('.agent-send')) === null && (await page.$('.agent-target')) === null,
    )
    await page.click('[aria-label="Close comments"]')

    const agent = (block: string, cwd: string, title: string): Agent => ({
      block,
      session: 'perso',
      tab: 2,
      title,
      cwd,
      state: 'idle',
      matches: false,
    })
    try {
      fakeRex.list([agent('elsewhere', '/tmp', 'Other'), agent('here', repoPath, 'Claude')])
      await openPanel()
      await page.waitForSelector('.agent-send')
      check(
        'the button counts the open comments not sent yet',
        (await page.$eval('.agent-send', (el) => el.textContent)) === 'Send 2 to agent⇧⌘↩',
      )
      check(
        'the only agent in the reviewed checkout is the target',
        (await status()) === '→ Claude · perso · tab 2 · idle',
      )

      const payload = (await (await fetch(api('diff'))).json()) as DiffPayload
      await page.click('.agent-send')
      await poll(status, (text) => text.startsWith('Sent 2'))
      const [sent] = fakeRex.sent()
      check(
        'Send pastes the text Copy all writes into that pane',
        sent?.block === 'here' && sent.text === asText(payload.comments, { range: payload.range }),
      )
      check(
        'sent comments are marked, in the panel and in the state',
        (await page.$$('.comments-panel .comment .badge.on')).length === 2 &&
          stored().every((comment) => comment.sentAt),
      )
      check(
        'nothing is left to send',
        await page.$eval('.agent-send', (el) => (el as HTMLButtonElement).disabled),
      )

      // An edited comment goes again; two agents in the checkout make the picker ask.
      await fetch(api('comments'), {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ id: 'agent-one', body: 'Extract it into cache/policy.ts.' }),
      })
      fakeRex.list([agent('here', repoPath, 'Claude'), agent('there', repoPath, 'Second')])
      await load()
      if (!(await page.$(COMMENTS_OPEN))) await openPanel()
      await page.waitForSelector('.agent-send:not(:disabled)')
      check('two agents leave the target open', (await status()) === 'No agent chosen')
      await page.click('.agent-send')
      await page.waitForSelector('.agent-picker[open]')
      const rows = await page.$$('.agent-picker .agent-row')
      check('the picker lists both agents', rows.length === 2)
      await page.click('.agent-picker li:nth-child(2) .agent-row')
      await poll(status, (text) => text.startsWith('Sent 1'))
      const last = fakeRex.sent().at(-1)
      check(
        'picking an agent sends only the edited comment there',
        last?.block === 'there' &&
          last.text.includes('cache/policy.ts') &&
          !last.text.includes('timeout'),
      )
      await poll(status, (text) => text.startsWith('→'))
      check('the pick is remembered for the review', (await status()).startsWith('→ Second'))
    } finally {
      fakeRex.list(null)
    }
  },
} satisfies Suite
