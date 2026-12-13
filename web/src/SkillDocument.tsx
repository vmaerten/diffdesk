import { useState } from 'react'

/** Show SKILL.md: the text Install writes, read from the app on first open. */
export default function SkillDocument() {
  const [text, setText] = useState<string | null>(null)
  return (
    <details
      className="skill-document"
      onToggle={(event) => {
        if (!event.currentTarget.open || text !== null) return
        window.go?.main.desktopApp
          .SkillDocument()
          .then(setText)
          .catch((cause) => setText(String(cause)))
      }}
    >
      <summary>Show SKILL.md</summary>
      <pre>{text ?? 'Loading…'}</pre>
    </details>
  )
}
