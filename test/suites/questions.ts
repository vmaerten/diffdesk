import { installDesktopRuntime } from '../desktopRuntime.ts'
import { COMMENTS_OPEN, poll, until, type Suite } from '../harness.ts'
import { GUTTER_CELL, PLUS_BUTTON } from './comments.ts'

const QUESTION = '.comment:has(.badge.question)'

/** Ask in the composer: the harness's fake claude answers in the thread. */
export default {
  name: 'questions',
  async run({ page, load }, check) {
    await load()
    const settings = await page.browserContext().newPage()
    await installDesktopRuntime(settings)
    await settings.goto(new URL('/settings', page.url()).href, { waitUntil: 'networkidle0' })
    await settings.click('.settings-panes button::-p-text(Agent)')
    await settings.select('select[aria-label="Agent"]', 'claude')
    await settings.close()
    await page.bringToFront()

    const cell = (await page.evaluate(GUTTER_CELL)) as { x: number; y: number } | null
    if (!cell) return check('the diff has a gutter to hover', false)
    await page.mouse.move(cell.x, cell.y)
    await until(page, PLUS_BUTTON, 5_000)
    const plus = (await page.evaluate(PLUS_BUTTON)) as { x: number; y: number }
    await page.mouse.click(plus.x, plus.y)
    await page.waitForSelector('.comment-composer button::-p-text(Ask)', { timeout: 5_000 })
    check(
      'the composer offers the models, Sonnet first',
      (
        await page.$$eval('.comment-composer .ask-model button', (buttons) =>
          buttons.map((button) => `${button.textContent}${button.getAttribute('aria-pressed')}`),
        )
      ).join(',') === 'Sonnettrue,Opusfalse,Haikufalse',
    )

    await page.type('.comment-composer textarea', 'What is this for?')
    await page.keyboard.down('Alt')
    await page.keyboard.down('Meta')
    await page.keyboard.press('Enter')
    await page.keyboard.up('Meta')
    await page.keyboard.up('Alt')
    await page.waitForSelector(QUESTION, { timeout: 5_000 })
    check('⌥⌘↩ asks: the thread is a question', true)

    const answer = await poll(
      () =>
        page.$eval(QUESTION, (card) => ({
          text: card.querySelector('.comment-reply.agent p')?.textContent ?? null,
          reference: card.querySelector('.answer-reference')?.textContent ?? null,
          model: card.querySelector('.comment-reply-model')?.textContent ?? null,
        })),
      (found) => found.text !== null,
      10_000,
    )
    check(
      'the answer arrives in the thread',
      answer.text === 'It keeps parsed files: src/core/cache.ts:1.',
      JSON.stringify(answer),
    )
    check('  its reference links into the diff', answer.reference === 'src/core/cache.ts:1')
    check('  signed with the model', answer.model === 'claude-test')

    await page.click('.comments-trigger')
    await page.waitForSelector(COMMENTS_OPEN)
    const counted = () =>
      page.$eval(`${COMMENTS_OPEN} .comments-panel-head .counter`, (counter) =>
        counter.textContent?.trim(),
      )
    check('a question is not counted as a comment', (await counted()) === '0')
    check(
      '  nor copied',
      await page.$eval(
        `${COMMENTS_OPEN} .comments-panel-toolbar .button`,
        (button) => (button as HTMLButtonElement).disabled,
      ),
    )

    await page.click(`${COMMENTS_OPEN} ${QUESTION} .comment-menu summary`)
    await page.click(
      `${COMMENTS_OPEN} ${QUESTION} .comment-menu-items button::-p-text(Make it a comment)`,
    )
    await poll(counted, (count) => count === '1')
    check('Make it a comment turns it into a comment', (await counted()) === '1')
    check(
      '  its answer kept',
      (await page.$$eval(
        `${COMMENTS_OPEN} .comment .comment-reply.agent`,
        (replies) => replies.length,
      )) === 1,
    )
  },
} satisfies Suite
