import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { StoredState } from '../../src/types.ts'
import { clickTreeRow, COMMENTS_OPEN, frames, poll, settled, type Suite } from '../harness.ts'

/** What the agent writes from the terminal shows up in the open window, without a reload. */
export default {
  name: 'agent-replies',
  async run({ page, load, url, repoPath }, check) {
    const endpoint = new URL(url())
    const api = (route: string) =>
      `${endpoint.origin}${endpoint.pathname}/api/${route}${endpoint.search}`
    const seed = { path: 'src/core/cache.ts', side: 'additions', range: 'main..feature' }
    for (const [id, start, body] of [
      ['replied', 24, 'Extract this cache policy.'],
      ['done-by-agent', 26, 'Name the timeout.'],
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
    const stateFile = join(gitDir, 'ghl/state.json')
    const read = (): StoredState => JSON.parse(readFileSync(stateFile, 'utf8'))

    await load()
    await page.click('.comments-trigger')
    await page.waitForSelector(COMMENTS_OPEN)
    const listed = () =>
      page.$$eval('.comments-panel-list > .comment-file .comment', (cards) =>
        cards.map((card) => card.getAttribute('data-comment-id')),
      )
    check('both comments are open', (await listed()).length === 2)

    // What `diffdesk comments reply` writes, done here as another process would.
    const state = read()
    const at = new Date().toISOString()
    for (const comment of state.comments) {
      if (comment.id === 'replied')
        comment.replies = [
          {
            author: 'agent',
            harness: 'claude-code',
            body: 'Moved it to policy.ts.',
            createdAt: at,
          },
        ]
      if (comment.id === 'done-by-agent') {
        comment.replies = [{ author: 'agent', body: 'Named it TTL.', createdAt: at }]
        comment.status = 'resolved'
        comment.resolvedBy = 'agent'
      }
    }
    writeFileSync(stateFile, JSON.stringify(state))

    const reply = await poll(
      () =>
        page.$eval(
          '[data-comment-id="replied"]',
          (card) => card.querySelector('.comment-reply.agent p')?.textContent ?? null,
        ),
      (text) => text !== null,
    )
    check("the agent's reply appears without a reload", reply === 'Moved it to policy.ts.')
    check(
      '  signed with its harness, named and drawn',
      (await page.$eval(
        '[data-comment-id="replied"] [data-harness="claude-code"]',
        (author) => `${author.textContent}|${author.querySelector('svg') !== null}`,
      )) === 'Claude Code|true',
    )
    check(
      'a comment the agent resolved leaves the review',
      JSON.stringify(await listed()) === JSON.stringify(['replied']),
    )
    check(
      '  and waits under Resolved by the agent',
      (await page.$eval('.agent-resolved summary .counter', (el) => el.textContent)) === '1',
    )

    await page.click('.agent-resolved summary')
    await page.click('.agent-resolved .comment-reopen')
    await poll(listed, (ids) => ids.length === 2)
    const reopened = await poll(
      async () => read().comments.find((comment) => comment.id === 'done-by-agent'),
      (comment) => comment?.status === 'open',
    )
    check(
      'Reopen brings it back, no longer resolved by anyone',
      reopened?.status === 'open' && reopened.resolvedBy === undefined,
    )
    check('the section goes once empty', (await page.$('.agent-resolved')) === null)
    check(
      '  and the reopened comment asks why, its reply field focused',
      await page.$eval(
        '[data-comment-id="done-by-agent"] .comment-reply-form textarea',
        (field) => field === document.activeElement,
      ),
    )
    await page.keyboard.type('Still too vague, name it CACHE_TTL.')
    await page.keyboard.down('Meta')
    await page.keyboard.press('Enter')
    await page.keyboard.up('Meta')
    const answered = await poll(
      async () => read().comments.find((comment) => comment.id === 'done-by-agent'),
      (comment) => comment?.replies?.length === 2,
    )
    check(
      "the reviewer's reply is saved under the agent's",
      answered?.replies?.[1]?.author === 'reviewer' &&
        answered.replies[1].body === 'Still too vague, name it CACHE_TTL.' &&
        answered.status === 'open',
    )
    check(
      '  and shows in the thread as yours, the field closed',
      (await page.$eval(
        '[data-comment-id="done-by-agent"]',
        (card) =>
          `${card.querySelector('.comment-reply.reviewer')?.textContent}|${card.querySelector('.comment-reply-form') === null}`,
      )) === 'YouStill too vague, name it CACHE_TTL.|true',
    )

    await page.click('[data-comment-id="replied"] .comment-reply-open')
    await page.keyboard.type('draft')
    await page.keyboard.press('Escape')
    check(
      'Escape drops a reply without saving it',
      (await page.$('[data-comment-id="replied"] .comment-reply-form')) === null &&
        read().comments.find((comment) => comment.id === 'replied')?.replies?.length === 1,
    )

    // ---- the same, from the thread under the line in the diff -----------------
    await page.click('[aria-label="Close comments"]')
    await clickTreeRow(page, 'src/core/cache.ts')
    const inDiff = '.diff [data-comment-id="replied"]'
    // Real clicks, which land on whatever is drawn there: wait for the scroll to stop.
    const still = (selector: string) =>
      poll(
        async () => {
          const top = () =>
            page.$eval(selector, (el) => el.getBoundingClientRect().top).catch(() => null)
          const before = await top()
          await frames(page)
          return before !== null && before === (await top())
        },
        (stopped) => stopped,
      )
    await page.waitForSelector(`${inDiff} .comment-reply-open`)
    await settled(page)
    await still(`${inDiff} .comment-reply-open`)
    await page.click(`${inDiff} .comment-reply-open`)
    await page.waitForSelector(`${inDiff} .comment-reply-form textarea`)
    await page.keyboard.type('Use policy.ts for the TTL too.')
    // The button sits at the foot of the grown card: a pane that did not
    // remeasure it would draw the next code rows over it and take the click.
    const submit = `${inDiff} .comment-reply-form button[type="submit"]`
    await still(submit)
    await page.click(submit)
    const fromDiff = await poll(
      async () => read().comments.find((comment) => comment.id === 'replied'),
      (comment) => comment?.replies?.length === 2,
    )
    check(
      'Reply under a thread in the diff saves the answer, its field clear of the code',
      fromDiff?.replies?.[1]?.author === 'reviewer' &&
        fromDiff.replies[1].body === 'Use policy.ts for the TTL too.',
    )
    check(
      '  and shows it in that thread',
      (await poll(
        () => page.$(`${inDiff} .comment-reply.reviewer`),
        (found) => found !== null,
      )) !== null,
    )
  },
} satisfies Suite
