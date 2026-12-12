import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Agent } from '../src/types.ts'

/**
 * A stand-in for rex, given to every test server so none reaches the
 * developer's Rex and types into a real pane. Rex is absent until a suite lists
 * agents; a send is recorded and always succeeds.
 */
export const fakeRex = (() => {
  const dir = mkdtempSync(join(tmpdir(), 'diffdesk-fake-rex-'))
  process.on('exit', () => rmSync(dir, { recursive: true, force: true }))
  const path = join(dir, 'rex')
  const agents = join(dir, 'agents.json')
  const sent = join(dir, 'sent')
  writeFileSync(
    path,
    `#!/bin/sh
for arg; do
  [ "$previous" = --args ] && args=$arg
  previous=$arg
done
cat > /dev/null
case "$args" in
*'"block"'*) printf '%s\\n' "$args" >> '${sent}'; printf '{"sent":true}' ;;
*) [ -f '${agents}' ] || { echo 'no Rex server' >&2; exit 1; }; cat '${agents}' ;;
esac
`,
    { mode: 0o700 },
  )
  return {
    path,
    /** What rex lists from now on; null takes Rex away again. */
    list: (list: Agent[] | null) => {
      if (list) writeFileSync(agents, JSON.stringify({ agents: list }))
      else rmSync(agents, { force: true })
    },
    /** The `--args` of every send so far. */
    sent: (): { block: string; text: string }[] =>
      existsSync(sent)
        ? readFileSync(sent, 'utf8')
            .trim()
            .split('\n')
            .map((line) => JSON.parse(line))
        : [],
  }
})()
