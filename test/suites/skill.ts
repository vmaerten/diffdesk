import type { Page } from 'puppeteer-core'
import type { SkillStatus } from '../../web/src/skills.ts'
import { installDesktopRuntime } from '../desktopRuntime.ts'
import { command, poll, sleep, until, type Suite } from '../harness.ts'

const SHEET = 'dialog.skill-sheet[open]'

const agent = (
  id: string,
  label: string,
  found: boolean,
  state: SkillStatus['state'] = 'missing',
): SkillStatus => ({ id, label, path: `~/.${id}/skills/diffdesk`, found, state })

const skills = (page: Page) =>
  page.evaluate(() => window.go!.main.desktopApp.SkillStatus()) as Promise<SkillStatus[]>
const states = async (page: Page) =>
  (await skills(page)).map((entry) => `${entry.id}:${entry.state}`).join(',')
const offered = async (page: Page) =>
  JSON.parse((await page.evaluate(() => window.go!.main.desktopApp.Settings())) || '{}')
    .skillOffered === true

/** The skill: offered once at first launch, installed or removed from Settings → Agent. */
export default {
  name: 'skill',
  async run({ page, load }, check) {
    const setSkills = (list: SkillStatus[]) =>
      page.evaluate(`window.desktopFixture.setSkills(${JSON.stringify(list)})`)
    // A fresh first launch: nothing offered yet.
    const forgetOffer = () =>
      page.evaluate(async () => {
        const api = window.go!.main.desktopApp
        const stored = JSON.parse((await api.Settings()) || '{"version":1}')
        await api.SaveSettings(JSON.stringify({ ...stored, skillOffered: false }))
      })
    // The sheet would open after the settings and the agents are read.
    const noSheet = async () => {
      await sleep(600)
      return (await page.$(SHEET)) === null
    }

    await load()
    check('with no agent found, nothing is offered', await noSheet())

    await setSkills([agent('claude', 'Claude Code', true), agent('codex', 'Codex', true)])
    await page.reload()
    await page.waitForSelector(SHEET)
    check(
      'the first launch that finds agents offers the skill to each, checked',
      (
        await page.$$eval(`${SHEET} .skill-sheet-agents label`, (labels) =>
          labels.map((label) => `${label.textContent}:${label.querySelector('input')!.checked}`),
        )
      ).join() === 'Claude Code~/.claude/skills/diffdesk:true,Codex~/.codex/skills/diffdesk:true',
    )
    await page.click(`${SHEET} .skill-sheet-agents label:nth-child(2) input`)
    await page.click(`${SHEET} footer .button.primary`)
    await until(page, `!document.querySelector('${SHEET}')`)
    check(
      'Install writes the skill for the checked agents only',
      (await states(page)) === 'claude:installed,codex:missing',
    )
    check('the offer is remembered', await offered(page))
    await page.reload()
    check('the sheet does not come back', await noSheet())

    await setSkills([agent('claude', 'Claude Code', true), agent('codex', 'Codex', true)])
    await forgetOffer()
    await page.reload()
    await page.waitForSelector(SHEET)
    await page.click(`${SHEET} footer .button:not(.primary)`)
    await until(page, `!document.querySelector('${SHEET}')`)
    check(
      'Not Now installs nothing and is remembered',
      (await states(page)) === 'claude:missing,codex:missing' && (await offered(page)),
    )

    await setSkills([agent('claude', 'Claude Code', true, 'edited'), agent('codex', 'Codex', true)])
    await forgetOffer()
    await page.reload()
    check('an agent with its own skill file means no offer', await noSheet())

    await setSkills([
      agent('claude', 'Claude Code', true, 'edited'),
      agent('codex', 'Codex', true),
      agent('opencode', 'OpenCode', false),
    ])
    await page.evaluate(`window.desktopFixture.agentSettingsOpened = 0`)
    await command(page, 'palette')
    await page.waitForSelector('dialog.command-palette[open] .palette-input')
    await page.keyboard.type('agent skill')
    await page.click('.palette-item::-p-text(Install Agent Skill…)')
    check(
      'Install Agent Skill… in the palette opens Settings → Agent',
      (await poll(
        () => page.evaluate(`window.desktopFixture.agentSettingsOpened`) as Promise<number>,
        (opened) => opened === 1,
      )) === 1,
    )

    // What Go opens for Install Agent Skill… when Settings is closed.
    const settings = await page.browserContext().newPage()
    await installDesktopRuntime(settings)
    await settings.goto(new URL('/settings?pane=agent', page.url()).href, {
      waitUntil: 'networkidle0',
    })
    await settings.waitForSelector('.agent-skills [data-agent="codex"]')
    const row = (id: string) =>
      settings.$eval(`.agent-skills [data-agent="${id}"]`, (field) => ({
        detail: field.querySelector('small')!.textContent,
        state: field.querySelector('.skill-state')?.textContent ?? '',
        button: field.querySelector('button')?.textContent ?? '',
        disabled: field.querySelector('button')?.disabled ?? null,
      }))
    const claude = await row('claude')
    check(
      "the user's own skill file shows as theirs, with nothing to click",
      claude.state === 'Edited by you' &&
        claude.button === '' &&
        claude.detail!.includes('your own'),
    )
    const opencode = await row('opencode')
    check('an agent not found cannot be installed', opencode.disabled === true)

    await settings.click('.agent-skills [data-agent="codex"] button')
    await until(
      settings,
      `document.querySelector('.agent-skills [data-agent="codex"] .skill-state')?.textContent === 'Installed'`,
    )
    const codex = await row('codex')
    check(
      'Install marks the agent installed and says how to call the skill',
      codex.button === 'Remove' && codex.detail!.includes('$diffdesk'),
    )
    await settings.click('.agent-skills [data-agent="codex"] button')
    await until(
      settings,
      `document.querySelector('.agent-skills [data-agent="codex"] button')?.textContent === 'Install'`,
    )
    check('Remove takes it back', (await states(settings)).includes('codex:missing'))

    await settings.click('.skill-document summary')
    await until(
      settings,
      `document.querySelector('.skill-document pre')?.textContent.includes('# Diffdesk')`,
    )
    check('Show SKILL.md shows the text Install writes', true)
    await settings.close()
  },
} satisfies Suite
