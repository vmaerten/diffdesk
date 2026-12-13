import {
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent,
  type Ref,
} from 'react'
import { createPortal } from 'react-dom'
import { useStableCallback } from '@pierre/diffs/react'
import { useReviewDiff, type LoadedReviewDiff, type StopMarker } from './useReviewDiff.tsx'
import WalkthroughPanel, { stopsOf } from './WalkthroughPanel.tsx'
import GenerateWalkthrough, { useWalkthroughGeneration } from './GenerateWalkthrough.tsx'
import { useQuestionAnswers, type Questions } from './questions.tsx'
import { useReviewSelection } from './reviewSelection.ts'
import {
  useCommentPersistence,
  type CommentPersistence,
  type CommentSubmission,
} from './commentPersistence.ts'
import { useViewedPersistence, type ViewedPersistence } from './viewedPersistence.ts'

import type { SyntaxTheme } from './theme.ts'
import CommentsPanel from './CommentsPanel.tsx'
import AgentPicker from './AgentPicker.tsx'
import { agentTarget, useAgents } from './agents.ts'
import { useStateFollow } from './stateFollow.ts'
import { comparisonNote, type Picker, type ComparisonProps } from './ComparisonControls.tsx'
import { untrackedToggleable, workingTreeToggleable } from './ScopeControls.tsx'
import DesktopToolbar from './DesktopToolbar.tsx'
import ReviewFooter from './ReviewFooter.tsx'
import { usePullRequest } from './PullRequestPill.tsx'
import type { PullRequestPlace, CodingAgent } from './desktopSettings.ts'
import { layerTarget, neighbourLayer } from './StackPicker.tsx'
import { DesktopSidebarFoot, DesktopSidebarHead } from './DesktopSidebar.tsx'
import FileTree, { type FileTreeHandle } from './FileTree.tsx'
import Resizer, { storedWidth } from './Resizer.tsx'
import {
  COMMANDS,
  commandOf,
  fileCommandOf,
  sendCommand,
  type CommandName,
  type FileCommand,
  type ReviewCommand,
} from './commands.ts'
import CommandPalette, { type PaletteCommand, type PaletteHandle } from './CommandPalette.tsx'
import { contextFile } from './fileMenu.ts'
import { languagesOf, useLanguageStatus } from './codeIntelligence.ts'
import { useSymbolCard } from './SymbolCard.tsx'
import SymbolPanel, { PanelTabs, type PanelTab, type SymbolTarget } from './SymbolPanel.tsx'
import CodeIntelligenceStatus from './CodeIntelligenceStatus.tsx'
import { debugLog } from './debugLog.ts'
import { latestUpdate } from './updates.ts'
import type { LanguageStatus } from '../../src/types.ts'
import { asText, isQuestion } from '../../src/export.ts'
import type { BaseSource, DiffPayload, ServedComment } from '../../src/types.ts'
import type { SavedView, SavedViewHandle } from './savedView.ts'

/** The repo id lives in the path: /r/<repoId>. */
function repoIdFromLocation() {
  const match = window.location.pathname.match(/^\/r\/([^/]+)/)
  return match?.[1] ?? null
}

const NO_LANGUAGES: LanguageStatus[] = []

/** Review commands, by their single-letter key. */
const KEY_COMMANDS: Record<string, ReviewCommand> = {
  b: 'base',
  t: 'target',
  // `l` for log, which is what the list is. `c` is the comment key.
  l: 'commit',
  j: 'next-file',
  k: 'previous-file',
  s: 'stack',
  '[': 'layer-below',
  ']': 'layer-above',
  r: 'refresh',
  R: 'refresh',
  c: 'comment',
  v: 'viewed',
  n: 'next-stop',
  p: 'previous-stop',
}

/** Shorter than the CLI's wording: this is a badge in a topbar, not a report. */
const BASE_SOURCES: Record<BaseSource, string> = {
  override: 'chosen for this review',
  stack: 'from the stack',
  guessed: 'guessed',
  trunk: 'trunk',
}

export default function App({
  savedView,
  viewHandle,
  commentStore,
  viewedStore,
  onRouteChange,
  syntaxTheme,
  codeLineHeight,
  wrapLines = false,
  toolbar,
  sidebarHidden,
  onReveal,
  onFileMenu,
  languageRevision = null,
  codeIntelligenceEnabled = false,
  symbolPanel = false,
  pullRequests = null,
  codingAgent = null,
  walkthroughInstructions = '',
}: {
  savedView?: SavedView
  viewHandle?: Ref<SavedViewHandle>
  commentStore?: CommentPersistence
  viewedStore?: ViewedPersistence
  /** Receives every selection URL the review writes. */
  onRouteChange?: (route: string) => void
  syntaxTheme: SyntaxTheme
  /** Follows the code size, which changes the row height. */
  codeLineHeight?: number
  wrapLines?: boolean
  /** The title bar node the review controls render into, once mounted. */
  toolbar: HTMLElement | null
  /** The title bar shows and hides the file tree. */
  sidebarHidden: boolean
  /** Selects a file of the checkout in Finder. */
  onReveal?: (path: string) => Promise<void>
  /** Opens the native context menu of a file at x, y; without it, the default menu stays. */
  onFileMenu?: (path: string, x: number, y: number, viewed: boolean) => Promise<void>
  /** Changes when the review server has new code intelligence settings; null while it is off. */
  languageRevision?: number | null
  /** The preference, even before its configuration reaches the review server. */
  codeIntelligenceEnabled?: boolean
  /** Offers a Symbol tab beside Comments, with references, while code intelligence is on. */
  symbolPanel?: boolean
  /** Where to show the reviewed branch's GitHub pull request; null shows none. */
  pullRequests?: PullRequestPlace | null
  /** The agent CLI Generate Walkthrough runs; null leaves walkthroughs to `diffdesk walkthrough set`. */
  codingAgent?: Exclude<CodingAgent, 'off'> | null
  /** Settings → Agent's instructions, sent with each walkthrough generation. */
  walkthroughInstructions?: string
}) {
  const repoId = useMemo(repoIdFromLocation, [])
  const [data, setData] = useState<LoadedReviewDiff | null>(null)
  const loadRef = useRef(0)
  const requestRef = useRef<AbortController | null>(null)
  // The shown comparison's context requests live until it is replaced, not
  // until the next refresh starts: a failed refresh leaves it on screen.
  const shownRef = useRef<AbortController | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const [languageStatus, refreshLanguages] = useLanguageStatus(
    repoId,
    languageRevision,
    data?.comparison.after,
  )
  // A refreshed review may find a server stopped, or started, meanwhile.
  const shownLoad = data?.loadId
  useEffect(() => {
    if (shownLoad !== undefined) refreshLanguages()
  }, [shownLoad, refreshLanguages])
  const [diffStyle, setDiffStyle] = useState<'unified' | 'split'>(savedView?.diffStyle ?? 'unified')
  const [viewed, viewedPersistence] = useViewedPersistence(repoId, viewedStore)
  const [picking, setPicking] = useState<Picker | null>(null)
  const palette = useRef<PaletteHandle>(null)
  const [checkingIntelligence, setCheckingIntelligence] = useState(false)
  const [selection, select] = useReviewSelection(onRouteChange)
  const { target, commit, committed, withUntracked, ignoreWhitespace, query } = selection
  const [{ comments: stored, saving }, commentPersistence] = useCommentPersistence(
    repoId,
    commentStore,
  )
  /** Resolved comments are closed; `diffdesk comments` leaves them out too. */
  const comments = useMemo(
    () => stored.filter((comment) => comment.status !== 'resolved'),
    [stored],
  )
  /** What Copy all, Send and the counters count: questions are the reviewer's own. */
  const reviewCount = useMemo(
    () => comments.filter((comment) => !isQuestion(comment)).length,
    [comments],
  )
  const agentResolved = useMemo(
    () =>
      stored.filter((comment) => comment.status === 'resolved' && comment.resolvedBy === 'agent'),
    [stored],
  )
  /** Momentary, so the button can say the clipboard actually took it. */
  const [copied, setCopied] = useState<string | null>(null)
  const [copyError, setCopyError] = useState<string | null>(null)
  const copyTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const [commentsOpen, setCommentsOpen] = useState(savedView?.commentsOpen ?? false)
  const symbolTab = languageRevision !== null && symbolPanel
  const [panelTab, setPanelTab] = useState<PanelTab>('comments')
  // Turning code intelligence off takes the Symbol tab away with it.
  const tab = panelTab === 'symbol' && !symbolTab ? 'comments' : panelTab
  const [symbolTarget, setSymbolTarget] = useState<SymbolTarget | null>(null)
  useEffect(() => {
    setSymbolTarget(null)
  }, [data?.comparison.after])
  /** The toolbar's Comments button: shows the comments, or hides the panel showing them. */
  const toggleComments = () => {
    setPanelTab('comments')
    setCommentsOpen((open) => !open || tab !== 'comments')
  }
  const toggleWalkthrough = () => {
    setPanelTab('walkthrough')
    setCommentsOpen((open) => !open || tab !== 'walkthrough')
  }

  const walkthrough = data?.walkthrough ?? null
  const stops = useMemo(() => stopsOf(walkthrough), [walkthrough])
  const [stopIndex, setStopIndex] = useState(0)
  const [readStops, setReadStops] = useState<ReadonlySet<number>>(() => new Set())
  // A refresh serves the same walkthrough again; only a new one starts over.
  const walkthroughKey = walkthrough ? `${data?.commentBranch}\u0000${walkthrough.createdAt}` : null
  const [shownWalkthrough, setShownWalkthrough] = useState<string | null>(null)
  if (walkthroughKey !== shownWalkthrough) {
    setShownWalkthrough(walkthroughKey)
    setStopIndex(0)
    setReadStops(new Set(walkthrough?.read ?? []))
  }
  const walkthroughShown = commentsOpen && tab === 'walkthrough'
  const stopMarkers = useMemo((): StopMarker[] => {
    const stop = stops[stopIndex]
    if (!walkthroughShown || !stop || !walkthrough) return []
    let seen = 0
    const chapter = walkthrough.chapters.find((entry) => (seen += entry.stops.length) > stopIndex)
    let first = true
    return stop.hunks.flatMap((hunk) => {
      if (!hunk.at) return []
      const marker = {
        path: hunk.at.path,
        side: hunk.at.side,
        line: hunk.at.line,
        stop,
        hunk,
        chapter: chapter?.title ?? '',
        index: stopIndex,
        total: stops.length,
        first,
      }
      first = false
      return [marker]
    })
  }, [walkthrough, stops, stopIndex, walkthroughShown])
  // The card in the diff steps as n and p do; stepStop is declared further down.
  const onStopStep = useStableCallback((by: number) => stepStop(by))
  const panelEditor = useRef(savedView?.panelEditor ?? { editing: null, draft: '' })
  /** The file a new whole-file comment is being written on in the panel; '' for the review. */
  const [composing, setComposing] = useState<string | null>(null)
  const compose = (path: string | null) => {
    setComposing(path)
    if (path === null) return
    setPanelTab('comments')
    setCommentsOpen(true)
  }
  useEffect(
    () => () => {
      if (copyTimer.current) clearTimeout(copyTimer.current)
    },
    [],
  )
  /** Folding and revealing live inside the tree, which owns that state. */
  const treeRef = useRef<FileTreeHandle>(null)
  const bodyRef = useRef<HTMLDivElement>(null)
  const [sidebarWidth, setSidebarWidth] = useState(storedWidth)
  const [panelWidth, setPanelWidth] = useState(() => storedWidth('panel'))

  /**
   * The single refresh path.
   *
   * Everything that reloads the diff goes through here — the R key now, a
   * watcher later, which is what keeps that a ten-line change.
   */
  const refresh = useCallback(async () => {
    if (!repoId) {
      setError('no repository in the URL (expected /r/<repoId>)')
      return
    }
    const loadId = ++loadRef.current
    debugLog.record('review.refresh', {
      repoId,
      loadId,
      target: selection.target,
      commit: selection.commit,
      committed: selection.committed,
    })
    requestRef.current?.abort()
    const controller = new AbortController()
    requestRef.current = controller
    setLoading(true)
    const receiveComments = commentPersistence.refresh()
    const receiveViewed = viewedPersistence.refresh()
    try {
      const response = await fetch(`/r/${repoId}/api/diff${selection.query}`, {
        signal: controller.signal,
      })
      const body: DiffPayload & { error?: string } = await response.json()
      if (!response.ok) throw new Error(body.error ?? `HTTP ${response.status}`)
      if (controller.signal.aborted) return
      shownRef.current?.abort()
      const shown = new AbortController()
      shownRef.current = shown
      setData({ ...body, loadId, query: selection.query, signal: shown.signal })
      debugLog.record('review.loaded', {
        repoId,
        loadId,
        target: body.target.ref,
        workingTree: body.target.workingTree,
        files: body.files.length,
      })
      receiveViewed({ ...body, query: selection.query })
      receiveComments(body.comments ?? [], body.commentBranch)
      setError(null)
    } catch (cause) {
      if (controller.signal.aborted) return
      debugLog.record('review.failed', {
        repoId,
        loadId,
        name: cause instanceof Error ? cause.name : typeof cause,
      })
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      // A newer refresh owns the indicator once it has started.
      if (loadRef.current === loadId) setLoading(false)
    }
  }, [repoId, selection, commentPersistence, viewedPersistence])

  useEffect(() => {
    refresh()
    return () => requestRef.current?.abort()
  }, [refresh])
  useEffect(() => () => shownRef.current?.abort(), [])

  // The library paints lines frames after review.loaded; the gap between the
  // two events tells a slow Git diff from a slow render.
  useEffect(() => {
    const body = bodyRef.current
    if (shownLoad === undefined || !body || !debugLog.enabled) return
    const deadline = performance.now() + 60_000
    let frame = requestAnimationFrame(function check() {
      const roots = [...body.querySelectorAll('diffs-container')].map((host) => host.shadowRoot)
      const painted =
        roots.some((root) => root?.querySelector('[data-line]')) ||
        (roots.length > 0 && roots.every((root) => root?.querySelector('[data-title]')))
      if (painted) debugLog.record('review.rendered', { repoId, loadId: shownLoad })
      else if (performance.now() < deadline) frame = requestAnimationFrame(check)
    })
    return () => cancelAnimationFrame(frame)
  }, [repoId, shownLoad])

  // The checked-out branch goes through the working tree, as a stack layer does:
  // as a ref it would drop the uncommitted work it is shown as "current" with.
  const headBranch = data?.head.branch
  const pickTarget = useCallback(
    (ref: string | null) => {
      setPicking(null)
      select.pickTarget(ref === headBranch ? null : ref)
    },
    [select, headBranch],
  )
  const pickCommit = useCallback(
    (sha: string | null) => {
      setPicking(null)
      select.pickCommit(sha)
    },
    [select],
  )
  const { toggleCommitted, toggleUntracked } = select

  const stats = data?.totals ?? { files: 0, additions: 0, deletions: 0 }
  const viewedCount = Object.keys(viewed).length

  const toggleViewed = useCallback(
    async (path: string, next: boolean) => {
      try {
        await viewedPersistence.set(path, next)
      } catch (cause) {
        const detail = cause instanceof Error ? cause.message : String(cause)
        setError(`could not save viewed state: ${detail}`)
      }
    },
    [viewedPersistence],
  )

  const resetViewed = useCallback(async () => {
    try {
      await viewedPersistence.reset()
    } catch (cause) {
      const detail = cause instanceof Error ? cause.message : String(cause)
      setError(`could not reset viewed state: ${detail}`)
    }
  }, [viewedPersistence])

  const submitComment = useStableCallback(async (draft: CommentSubmission) => {
    if (!data) return
    if (draft.kind !== 'question' || draft.editing) {
      void commentPersistence.submit(draft, data)
      return
    }
    // Go reads the question from the state file: it must be saved first.
    const id = crypto.randomUUID()
    await commentPersistence.submit({ ...draft, id }, data)
    questionAnswers.ask(id)
  })

  const deleteComment = useStableCallback(async (id: string) => {
    try {
      await commentPersistence.remove(id)
    } catch (cause) {
      setError(`could not delete the comment: ${cause instanceof Error ? cause.message : cause}`)
    }
  })

  const agents = useAgents(repoId, data?.commentBranch)
  /** Rex alone is not enough: with no Claude Code session there, Copy all stays the way out. */
  const agentsFound = agents.agents.length > 0
  const refreshAgents = agents.refresh
  /** The picker is open: to send once an agent is picked, or only to change it. */
  const [choosingAgent, setChoosingAgent] = useState<'send' | 'change' | null>(null)
  const [sentCount, setSentCount] = useState<number | null>(null)
  const sentTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  /** A comment still being saved has no ID on the server to stamp: it waits for the next send. */
  const unsent = useMemo(
    () =>
      comments.filter(
        (comment) => !comment.sentAt && !saving.has(comment.id) && !isQuestion(comment),
      ),
    [comments, saving],
  )
  useEffect(() => {
    if (!commentsOpen) return
    void refreshAgents()
    const onFocus = () => void refreshAgents()
    window.addEventListener('focus', onFocus)
    return () => window.removeEventListener('focus', onFocus)
  }, [commentsOpen, refreshAgents])
  useEffect(
    () => () => {
      if (sentTimer.current) clearTimeout(sentTimer.current)
    },
    [],
  )

  /**
   * Paste the open comments not sent yet into the agent's prompt, as Copy all
   * writes them. Without an agent picked or found, the picker asks first.
   */
  const sendComments = useStableCallback(async (block?: string) => {
    if (!data || unsent.length === 0) return
    setCopyError(null)
    if (!block) {
      const list = await refreshAgents()
      block = agentTarget(list.agents, agents.picked)?.block
      if (!block) {
        setChoosingAgent('send')
        return
      }
    }
    try {
      const response = await fetch(`/r/${repoId}/api/agents/send`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          block,
          text: asText(unsent, { range: data.range }),
          ids: unsent.map((comment) => comment.id),
        }),
      })
      const body: { comments?: ServedComment[]; error?: string } = await response.json()
      if (!response.ok) throw new Error(body.error ?? `HTTP ${response.status}`)
      commentPersistence.markSent(body.comments ?? [])
      setSentCount(body.comments?.length ?? 0)
      if (sentTimer.current) clearTimeout(sentTimer.current)
      sentTimer.current = setTimeout(() => setSentCount(null), 3000)
    } catch (cause) {
      setCopyError(`Could not send to the agent. ${cause instanceof Error ? cause.message : ''}`)
    }
    void refreshAgents()
  })

  const reopenComment = useStableCallback(async (id: string) => {
    try {
      await commentPersistence.reopen(id)
    } catch (cause) {
      setError(`could not reopen the comment: ${cause instanceof Error ? cause.message : cause}`)
    }
  })

  const replyToComment = useStableCallback(async (id: string, body: string) => {
    try {
      await commentPersistence.reply(id, body)
    } catch (cause) {
      setError(`could not reply: ${cause instanceof Error ? cause.message : cause}`)
      return
    }
    // On a question, the reply is a follow-up for the agent to answer.
    const comment = stored.find((item) => item.id === id)
    if (codingAgent && comment && isQuestion(comment)) questionAnswers.ask(id)
  })

  /** Only the comments: the diff stays as it is while the agent answers. */
  const readComments = useStableCallback(async () => {
    if (!repoId || !data) return
    const receive = commentPersistence.refresh()
    try {
      const response = await fetch(`/r/${repoId}/api/comments${data.query}`)
      if (!response.ok) return
      const body: { comments: ServedComment[]; commentBranch: string } = await response.json()
      receive(body.comments, body.commentBranch)
    } catch {
      // The next change to the state file reads them again.
    }
  })
  useStateFollow(repoId, readComments)
  const questionAnswers = useQuestionAnswers(
    repoId,
    data?.commentBranch,
    data?.query,
    codingAgent,
    readComments,
  )
  const makeComment = useStableCallback(async (id: string) => {
    try {
      await commentPersistence.makeComment(id)
    } catch (cause) {
      setError(`could not make it a comment: ${cause instanceof Error ? cause.message : cause}`)
    }
  })
  const {
    status: questionStatus,
    model: askModel,
    onModel: onAskModel,
    ask: askQuestion,
    stop: stopAnswer,
  } = questionAnswers
  const questions = useMemo<Questions | undefined>(
    () =>
      codingAgent
        ? {
            agent: codingAgent,
            status: questionStatus,
            model: askModel,
            onModel: onAskModel,
            ask: askQuestion,
            stop: stopAnswer,
            makeComment: (id) => void makeComment(id),
            // Through the ref: the diff that reveals lines takes these questions.
            canReveal: (path, line) => lines.current.can(path, line),
            reveal: (path, line) => lines.current.reveal(path, line),
          }
        : undefined,
    [codingAgent, questionStatus, askModel, onAskModel, askQuestion, stopAnswer, makeComment],
  )

  const resolveComment = useStableCallback(async (id: string) => {
    try {
      await commentPersistence.resolve(id)
    } catch (cause) {
      setError(`could not resolve the comment: ${cause instanceof Error ? cause.message : cause}`)
    }
  })

  /**
   * Put the whole review on the clipboard, as the text an agent is handed.
   *
   * `asText` is the CLI's too, so the button and `diffdesk comments` cannot
   * produce different text for the same review. Failing to reach the clipboard is
   * said out loud: the point of the gesture is that the text left the page.
   */
  const copyComments = useStableCallback(async (comment?: ServedComment) => {
    if (!data) return
    setCopyError(null)
    setCopied(null)
    try {
      await navigator.clipboard.writeText(
        asText(comment ? [comment] : comments, { range: data.range }),
      )
      setCopied(comment?.id ?? 'all')
      if (copyTimer.current) clearTimeout(copyTimer.current)
      copyTimer.current = setTimeout(() => setCopied(null), 2000)
    } catch (cause) {
      setCopyError(`Could not copy. ${cause instanceof Error ? cause.message : ''}`)
    }
  })

  const pickBase = useStableCallback((base: string | null) => {
    setPicking(null)
    if (base !== data?.base.ref) select.pickBase(base)
  })

  const revealFile = useCallback((path: string) => treeRef.current?.reveal(path), [])
  // The card reveals definitions through the diff, which needs the card's handlers first.
  const lines = useRef<{
    can: (path: string, line: number) => boolean
    reveal: (path: string, line: number) => void
  }>({ can: () => false, reveal: () => {} })
  const canRevealDefinition = useCallback(
    (path: string, line: number) => lines.current.can(path, line),
    [],
  )
  const revealDefinition = useCallback(
    (path: string, line: number) => lines.current.reveal(path, line),
    [],
  )
  const symbols = useSymbolCard({
    repoId,
    enabled: languageRevision !== null && data !== null,
    languages: languageStatus?.languages ?? NO_LANGUAGES,
    loadId: data?.loadId,
    revision: data?.comparison.after ?? undefined,
    canReveal: canRevealDefinition,
    reveal: revealDefinition,
    onAnswer: refreshLanguages,
    onReferences: symbolTab
      ? (symbol, answer) => {
          setSymbolTarget({ query: symbol, answer })
          setPanelTab('symbol')
          setCommentsOpen(true)
        }
      : undefined,
    theme: syntaxTheme,
  })
  const {
    view,
    entries,
    activePath,
    searchOpen,
    selectFile,
    revealComment,
    canRevealComment,
    revealLine,
    canRevealLine,
    revealHunk,
    navigate,
    commentSelection,
    openSearch,
    stepSearch,
    captureView,
  } = useReviewDiff({
    savedView,
    repoId,
    data,
    diffStyle,
    syntaxTheme,
    lineHeight: codeLineHeight,
    wrapLines,
    viewed,
    comments,
    copied,
    onCopy: copyComments,
    saving,
    onViewedChange: toggleViewed,
    onSubmit: submitComment,
    onDelete: deleteComment,
    onResolve: resolveComment,
    onReply: replyToComment,
    onRetry: (comment) => {
      void commentPersistence.retry(comment.id)
    },
    onRevealFile: revealFile,
    onCommentFile: compose,
    tokenHandlers: symbols.handlers,
    stopMarkers,
    onStopStep,
    questions,
  })
  lines.current = {
    can: (path, line) => canRevealLine(path, 'additions', line),
    reveal: revealLine,
  }

  /** Opens a stop in the panel and scrolls the diff to its first hunk still there. */
  const goToStop = (index: number) => {
    setStopIndex(index)
    setPanelTab('walkthrough')
    setCommentsOpen(true)
    const first = stops[index]?.hunks.find((hunk) => hunk.at)?.at
    if (first) revealHunk(first.path, first.side, first.line)
  }
  /** Leaving a stop for the next one marks it read, as turning a page does. */
  const stepStop = (by: number) => {
    if (stops.length === 0) {
      setPanelTab('walkthrough')
      setCommentsOpen(true)
      return
    }
    // The first press opens the walkthrough where it is.
    if (!walkthroughShown) {
      goToStop(stopIndex)
      return
    }
    if (by > 0 && !readStops.has(stopIndex)) {
      const read = new Set(readStops).add(stopIndex)
      setReadStops(read)
      void saveReadStops([...read])
    }
    goToStop(Math.max(0, Math.min(stops.length - 1, stopIndex + by)))
  }
  const [generating, setGenerating] = useState(false)
  const showGenerated = useCallback(() => {
    void refresh()
    setGenerating(false)
    setPanelTab('walkthrough')
    setCommentsOpen(true)
  }, [refresh])
  const generation = useWalkthroughGeneration(
    repoId,
    data?.commentBranch,
    data?.query,
    showGenerated,
  )
  const openGenerate = () => {
    setGenerating(true)
    generation.check()
  }
  const saveReadStops = async (read: number[]) => {
    if (!repoId || !walkthrough || !data) return
    try {
      const response = await fetch(`/r/${repoId}/api/walkthrough/read`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          branch: data.commentBranch,
          createdAt: walkthrough.createdAt,
          read,
        }),
      })
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
    } catch (cause) {
      const detail = cause instanceof Error ? cause.message : String(cause)
      setError(`could not save walkthrough progress: ${detail}`)
    }
  }
  useImperativeHandle(
    viewHandle,
    () => ({
      capture: () => ({
        version: 1,
        diffStyle,
        commentsOpen,
        panelEditor: { ...panelEditor.current },
        ...captureView(),
      }),
    }),
    [diffStyle, commentsOpen, captureView],
  )

  const runFileCommand = useStableCallback((command: FileCommand, path: string) => {
    switch (command) {
      case 'viewed':
        void toggleViewed(path, !(path in viewed))
        break
      case 'copy-path':
        navigator.clipboard
          .writeText(path)
          .catch((cause) =>
            setCopyError(`Could not copy ${path}. ${cause instanceof Error ? cause.message : ''}`),
          )
        break
      case 'comment-file':
        compose(path)
        break
      case 'reveal':
        onReveal?.(path).catch((cause) =>
          setError(`could not reveal ${path}: ${cause instanceof Error ? cause.message : cause}`),
        )
        break
    }
  })

  const openFileMenu = useStableCallback((event: MouseEvent) => {
    const path = onFileMenu && contextFile(event.nativeEvent)
    if (!path) return
    // The native menu replaces the page's default one.
    event.preventDefault()
    event.stopPropagation()
    onFileMenu(path, event.clientX, event.clientY, path in viewed).catch((cause) =>
      setError(`could not open the file menu: ${cause instanceof Error ? cause.message : cause}`),
    )
  })

  /** Every review command by name: the single-letter keys and the desktop menus. */
  const runCommand = useStableCallback((command: CommandName) => {
    debugLog.record('review.command', { command })
    switch (command) {
      case 'code-intelligence-status':
        setCheckingIntelligence(true)
        break
      case 'palette':
      case 'go-to-file':
        setPicking(null)
        palette.current?.open(command === 'palette' ? 'commands' : 'files')
        break
      case 'base':
      case 'target':
      case 'commit':
        setPicking(command)
        break
      case 'stack':
        if (data?.base.stack) setPicking(command)
        break
      case 'layer-below':
      case 'layer-above': {
        const stack = data?.base.stack
        const layer = stack && neighbourLayer(stack, command === 'layer-above' ? 1 : -1)
        if (layer) pickTarget(layerTarget(layer, data?.head.branch))
        break
      }
      case 'next-file':
        navigate(1)
        break
      case 'previous-file':
        navigate(-1)
        break
      case 'refresh':
        void refresh()
        break
      case 'comment':
        commentSelection()
        break
      case 'viewed':
      case 'copy-path':
      case 'reveal':
      case 'comment-file':
        if (activePath) runFileCommand(command, activePath)
        break
      case 'comment-review':
        compose('')
        break
      case 'unified':
      case 'split':
        setDiffStyle(command)
        break
      case 'working-tree':
        if (workingTreeToggleable(data, target, commit)) toggleCommitted()
        break
      case 'untracked':
        if (untrackedToggleable(data)) toggleUntracked()
        break
      case 'whitespace':
        select.toggleWhitespace()
        break
      case 'comments':
        toggleComments()
        break
      case 'generate-walkthrough':
        if (codingAgent && data) openGenerate()
        break
      case 'walkthrough':
        toggleWalkthrough()
        break
      case 'next-stop':
        stepStop(1)
        break
      case 'previous-stop':
        stepStop(-1)
        break
      case 'copy-comments':
        if (reviewCount > 0) void copyComments()
        break
      case 'send-comments':
        void sendComments()
        break
      case 'reset-viewed':
        void resetViewed()
        break
    }
  })

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      // A modal sheet owns the keyboard. The comments panel is not one, so keys still work.
      if (document.querySelector('dialog:modal')) return
      const key = event.key.toLocaleLowerCase()
      const command = event.metaKey || event.ctrlKey

      if (entries.length > 0 && command && !event.altKey && key === 'f') {
        event.preventDefault()
        setPicking(null)
        openSearch()
        return
      }
      if (searchOpen && ((command && !event.altKey && key === 'g') || event.key === 'F3')) {
        event.preventDefault()
        stepSearch(event.shiftKey ? -1 : 1)
        return
      }

      // Never steal keys from an input or from a browser shortcut.
      // Not `target`: that name already means the revision under review.
      const focused = event.target
      const tag = focused instanceof HTMLElement ? focused.tagName : null
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return
      if (focused instanceof HTMLElement && focused.isContentEditable) return
      // ⌥Z, as in VS Code. By its code: Option turns the key into another character.
      if (event.altKey && !event.metaKey && !event.ctrlKey && event.code === 'KeyZ') {
        sendCommand('wrap-lines')
        event.preventDefault()
        return
      }
      if (event.metaKey || event.ctrlKey || event.altKey) return

      if (picking) return // the picker owns the keyboard while open
      // And so does a composer on screen. The guard above only covers a focused
      // field, and the pane hands focus back to its own root whenever it
      // re-renders an item — so a composer can be open with the focus nowhere
      // near it. One whose line left the comparison renders nowhere, and must
      // not hold the keys.
      if (document.querySelector('.comment-composer')) return

      const name = KEY_COMMANDS[event.key]
      if (!name) return
      runCommand(name)
      event.preventDefault()
    }

    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [entries.length, picking, searchOpen, openSearch, stepSearch, runCommand])

  useEffect(() => {
    const listener = (event: Event) => runCommand(commandOf(event))
    window.addEventListener('desktop:command', listener)
    return () => window.removeEventListener('desktop:command', listener)
  }, [runCommand])

  useEffect(() => {
    const listener = (event: Event) => {
      const { command, path } = fileCommandOf(event)
      runFileCommand(command, path)
    }
    window.addEventListener('desktop:file-command', listener)
    return () => window.removeEventListener('desktop:file-command', listener)
  }, [runFileCommand])

  const commentsShown = commentsOpen && tab === 'comments'
  /** The palette leaves out what would do nothing, and checks what shows a state. */
  const paletteCommands = (): PaletteCommand[] => {
    const stack = data?.base.stack
    const update = latestUpdate()
    const applies: Partial<Record<CommandName, boolean>> = {
      stack: !!stack,
      'layer-below': !!stack && neighbourLayer(stack, -1) !== null,
      'layer-above': !!stack && neighbourLayer(stack, 1) !== null,
      'next-file': entries.length > 0,
      'previous-file': entries.length > 0,
      'next-stop': stops.length > 0,
      'previous-stop': stops.length > 0,
      'generate-walkthrough': codingAgent !== null && !!data,
      'working-tree': workingTreeToggleable(data, target, commit),
      untracked: untrackedToggleable(data),
      viewed: !!activePath,
      'copy-path': !!activePath,
      'comment-file': !!activePath,
      reveal: !!activePath && onReveal !== undefined,
      'reset-viewed': viewedCount > 0,
      'copy-comments': reviewCount > 0,
      'send-comments': agentsFound && unsent.length > 0,
      'install-skill': !!window.go,
      'check-updates':
        !!window.go && !['checking', 'installing', 'restarting'].includes(update.status),
      'install-update': update.status === 'available',
    }
    const checked: Partial<Record<CommandName, boolean>> = {
      unified: diffStyle === 'unified',
      split: diffStyle === 'split',
      'wrap-lines': wrapLines,
      'working-tree': !committed,
      untracked: withUntracked,
      whitespace: ignoreWhitespace,
      comments: commentsShown,
      walkthrough: walkthroughShown,
      viewed: !!activePath && activePath in viewed,
    }
    return COMMANDS.filter((command) => applies[command.name] ?? true).map((command) => ({
      ...command,
      label:
        command.name === 'install-update'
          ? `Update to ${update.version} and Restart…`
          : command.label,
      checked: checked[command.name],
    }))
  }

  const resizeSidebar = useCallback((width: number) => {
    setSidebarWidth(width)
    localStorage.setItem('diffdesk.sidebarWidth', String(width))
  }, [])
  const resizePanel = useCallback((width: number) => {
    setPanelWidth(width)
    localStorage.setItem('diffdesk.panelWidth', String(width))
  }, [])

  const baseSource = data ? BASE_SOURCES[data.base.source] : null
  // Loaded here, not where it shows: changing its place moves it without asking GitHub again.
  const pullRequest = usePullRequest(
    pullRequests ? repoId : null,
    data && data.target.ref !== 'HEAD' ? data.target.ref : null,
    data?.loadId ?? 0,
  )

  const repoName = data?.repo.path.split('/').filter(Boolean).at(-1) ?? 'Repository'
  const comparison: ComparisonProps = {
    repoId,
    data,
    query,
    target,
    commit,
    committed,
    withUntracked,
    picking,
    onPickingChange: setPicking,
    onPickBase: pickBase,
    onPickTarget: pickTarget,
    onPickCommit: pickCommit,
    onToggleCommitted: toggleCommitted,
    onToggleUntracked: toggleUntracked,
  }
  const nextPath =
    entries[entries.findIndex((entry) => entry.path === activePath) + 1]?.path ?? null

  const footer = (
    <ReviewFooter
      data={data}
      baseSource={baseSource}
      note={comparisonNote(data, target)}
      nextPath={nextPath}
      onNext={() => navigate(1)}
      languages={
        languageRevision === null || !data
          ? null
          : languagesOf(
              languageStatus,
              data.files.map((file) => file.path),
            )
      }
      pullRequest={pullRequests === 'status-bar' ? pullRequest : null}
    />
  )
  const tabs = <PanelTabs tab={tab} comments={reviewCount} symbol={symbolTab} onTab={setPanelTab} />
  const commentsPanel = (
    <>
      <CommentsPanel
        savedEditor={panelEditor}
        open={commentsShown}
        tabs={tabs}
        comments={comments}
        currentRange={data?.range ?? ''}
        saving={saving}
        copied={copied}
        copyError={copyError}
        onClose={() => setCommentsOpen(false)}
        onCopy={copyComments}
        canView={canRevealComment}
        onView={revealComment}
        onUpdate={(comment, body) =>
          submitComment({
            path: comment.path,
            side: comment.side,
            start: comment.start,
            end: comment.end,
            editing: comment.id,
            body,
          })
        }
        onDelete={deleteComment}
        onResolve={resolveComment}
        agentResolved={agentResolved}
        questions={questions}
        onReopen={reopenComment}
        onReply={(id, body) => void replyToComment(id, body)}
        onRetry={(comment) => {
          void commentPersistence.retry(comment.id)
        }}
        composing={composing}
        onCompose={compose}
        onCreate={(path, body) => {
          submitComment({ path, side: 'additions', start: 0, end: 0, editing: null, body })
          setComposing(null)
        }}
        agent={
          agentsFound
            ? {
                target: agents.target,
                unsent: unsent.length,
                sent: sentCount,
                onSend: () => void sendComments(),
                onChange: () => {
                  void refreshAgents()
                  setChoosingAgent('change')
                },
              }
            : undefined
        }
      />
      <AgentPicker
        open={choosingAgent !== null}
        agents={agents.agents}
        picked={agents.target?.block ?? null}
        sending={choosingAgent === 'send' ? unsent.length : 0}
        onPick={(agent) => {
          agents.pick(agent.block)
          const send = choosingAgent === 'send'
          setChoosingAgent(null)
          if (send) void sendComments(agent.block)
        }}
        onRefresh={() => void refreshAgents()}
        onClose={() => setChoosingAgent(null)}
      />
      <WalkthroughPanel
        open={walkthroughShown}
        tabs={tabs}
        walkthrough={walkthrough}
        current={stopIndex}
        read={readStops}
        onStop={goToStop}
        onStep={stepStop}
        generating={generation.status?.running}
        onGenerate={codingAgent ? openGenerate : undefined}
        onClose={() => setCommentsOpen(false)}
      />
      {generating && codingAgent && data && (
        <GenerateWalkthrough
          agent={codingAgent}
          status={generation.status}
          error={generation.error}
          files={data.files.length}
          additions={data.totals.additions}
          deletions={data.totals.deletions}
          replaces={walkthrough !== null}
          instructed={walkthroughInstructions.trim() !== ''}
          sessions={generation.sessions}
          onGenerate={(session) => generation.start(codingAgent, walkthroughInstructions, session)}
          onCancel={generation.cancel}
          onClose={() => setGenerating(false)}
        />
      )}
      {symbolTab && (
        <SymbolPanel
          open={commentsOpen && tab === 'symbol'}
          repoId={repoId}
          target={symbolTarget}
          refresh={data?.loadId}
          tabs={tabs}
          canReveal={canRevealDefinition}
          onReveal={revealDefinition}
          onClose={() => setCommentsOpen(false)}
          theme={syntaxTheme}
        />
      )}
    </>
  )

  return (
    <div className="app" data-repo={repoName} aria-busy={loading} onContextMenu={openFileMenu}>
      {loading && (
        <div className="review-progress" role="progressbar" aria-label="Loading diff">
          <span />
        </div>
      )}
      {toolbar &&
        createPortal(
          <DesktopToolbar
            {...comparison}
            ignoreWhitespace={ignoreWhitespace}
            onToggleWhitespace={select.toggleWhitespace}
            diffStyle={diffStyle}
            onDiffStyleChange={setDiffStyle}
            commentCount={reviewCount}
            commentsOpen={commentsOpen}
            onToggleComments={toggleComments}
            copiedAll={copied === 'all'}
            onCopyAll={() => copyComments()}
            pullRequest={pullRequests === 'title-bar' ? pullRequest : null}
          />,
          toolbar,
        )}
      {symbols.card}
      {checkingIntelligence && (
        <CodeIntelligenceStatus
          repoId={repoId}
          data={data}
          activePath={activePath ?? null}
          enabled={codeIntelligenceEnabled}
          settingsApplied={languageRevision !== null}
          onClose={() => setCheckingIntelligence(false)}
        />
      )}
      <CommandPalette
        handle={palette}
        files={entries}
        commands={paletteCommands}
        onOpenFile={selectFile}
        onRun={sendCommand}
      />
      <span className="visually-hidden" role="status">
        {copied ? 'Comments copied to clipboard' : ''}
      </span>
      {entries.length === 0 && commentsPanel}

      {copyError && !commentsOpen && (
        <div className="warning" role="alert">
          {copyError}
        </div>
      )}
      {data?.notice && <div className="warning">{data.notice}</div>}

      {data?.state?.operation && (
        <div className="warning">
          {data.state.operation} in progress
          {data.state.conflicted.length > 0 &&
            ` — ${data.state.conflicted.length} conflicted file(s)`}
          . This diff may not mean what you expect.
        </div>
      )}

      {error && <p className="message">{error}</p>}

      {!error && !data && loading && (
        <p className="message review-loading" role="status">
          <span className="install-spinner" aria-hidden="true" />
          Loading diff…
        </p>
      )}

      {!error && data && entries.length === 0 && (
        <p className="message">
          {new URLSearchParams(data.query).get('w') === '1' ? (
            <>
              Nothing to show with whitespace changes hidden. Turn off Ignore whitespace to see the
              full diff.
            </>
          ) : data.commit ? (
            <>
              Nothing to show — <code>{data.commit.short}</code> changes no file.
            </>
          ) : committed ? (
            // Not "matches the base": the work may well be there, uncommitted,
            // and it is this button that is hiding it.
            <>
              Nothing to show — nothing is committed above <code>{data.base.ref}</code>, and the
              working tree is excluded.
            </>
          ) : data.untracked.length > 0 ? (
            // Not "matches the base" either: the files are there, and the button
            // carrying that count is what keeps them out.
            <>
              Nothing to show — nothing but {data.untracked.length} untracked file(s), which the
              Untracked checkbox brings in.
            </>
          ) : data.comparison.before === (data.comparison.after ?? data.head.sha) &&
            data.base.sha !== data.comparison.before ? (
            // The base already holds every commit of the target, which a base
            // picked by mistake does: say so, and offer the way back.
            <>
              Nothing to show — <code>{data.target.ref}</code> is already part of the base,{' '}
              <code>{data.base.ref}</code>.{' '}
              {data.base.source === 'override' && (
                <button type="button" className="link" onClick={() => pickBase(null)}>
                  Use the automatic base
                </button>
              )}
            </>
          ) : (
            <>
              Nothing to show — <code>{data.head.branch}</code> matches <code>{data.base.ref}</code>
              .
            </>
          )}
        </p>
      )}

      {entries.length > 0 && (
        <div
          className={`body${sidebarHidden ? ' sidebar-hidden' : ''}`}
          ref={bodyRef}
          style={
            {
              '--sidebar-width': `${sidebarWidth}px`,
              '--panel-width': `${panelWidth}px`,
            } as CSSProperties
          }
        >
          <aside className="sidebar" id="changed-files" aria-label="Changed files">
            <div className="sidebar-head">
              <DesktopSidebarHead
                fileCount={entries.length}
                onCollapseAll={() => treeRef.current?.collapseAll()}
                onExpandAll={() => treeRef.current?.expandAll()}
              />
            </div>
            <FileTree
              ref={treeRef}
              syntaxTheme={syntaxTheme}
              entries={entries}
              activePath={activePath}
              onSelect={selectFile}
            />
            <DesktopSidebarFoot
              fileCount={entries.length}
              viewedCount={viewedCount}
              stats={stats}
            />
          </aside>

          <Resizer containerRef={bodyRef} onCommit={resizeSidebar} />

          {/* The status bar belongs to the code: the sidebar and the comments
            panel run the full height beside it. */}
          <div className="review-main">
            {view}
            {footer}
          </div>
          {commentsOpen && <Resizer containerRef={bodyRef} onCommit={resizePanel} pane="panel" />}
          {commentsPanel}
        </div>
      )}
      {entries.length === 0 && footer}
    </div>
  )
}
