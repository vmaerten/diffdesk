import { useEffect } from 'react'

/**
 * Call `onChange` when the review's state file changes on disk: an agent
 * replying or resolving from the terminal writes it while the window is open.
 * The window's own writes trigger it too, which costs one comment read.
 */
export function useStateFollow(repoId: string | null, onChange: () => void, intervalMs = 1500) {
  useEffect(() => {
    if (!repoId) return
    let last: string | null = null
    const tick = async () => {
      if (document.visibilityState !== 'visible') return
      try {
        const response = await fetch(`/r/${repoId}/api/state`)
        if (!response.ok) return
        const { modified } = (await response.json()) as { modified: string }
        if (last !== null && modified !== last) onChange()
        last = modified
      } catch {
        // The next tick asks again; a review being closed lands here.
      }
    }
    void tick()
    const timer = setInterval(() => void tick(), intervalMs)
    return () => clearInterval(timer)
  }, [repoId, onChange, intervalMs])
}
