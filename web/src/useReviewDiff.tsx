import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  getFiletypeFromFileName,
  isDiffAnnotation,
  parsePatchFiles,
  type CodeViewDiffItem,
  type CodeViewFileItem,
  type CodeViewItem,
  type CodeViewOptions,
  type DiffLineAnnotation,
  type FileContents,
  type FileDiffMetadata,
  type LineAnnotation,
  type SelectedLineRange,
} from '@pierre/diffs'
import { CodeView, useStableCallback, type CodeViewHandle } from '@pierre/diffs/react'

import type { SyntaxTheme } from './theme.ts'
import CommentThread, { type Composer } from './CommentThread.tsx'
import type { CommentSubmission, SaveState } from './commentPersistence.ts'
import ImageDiff from './ImageDiff.tsx'
import MarkdownPreview, { addedLines, isMarkdown } from './MarkdownPreview.tsx'
import CopyFileName from './CopyFileName.tsx'
import Icon from './Icon.tsx'
import { wholeFile } from '../../src/export.ts'
import type { TreeEntry } from './FileTree.tsx'
import { diffFilesLoader, type ContextError } from './diffFiles.ts'
import { searchDiff } from './diffSearch.ts'
import { treeOrder } from './fileOrder.ts'
import { commentRange } from './commentRange.ts'
import { debugLog } from './debugLog.ts'
import type { SavedView } from './savedView.ts'
import type { TokenHandlers } from './SymbolCard.tsx'
import type {
  Comment,
  DiffPayload,
  DiffSide,
  ImageComparison,
  ServedComment,
  ViewedMap,
  ServedHunk,
  WalkthroughStop,
} from '../../src/types.ts'
import type { Questions } from './questions.tsx'
import { WalkthroughStopCard } from './WalkthroughPanel.tsx'

type ReviewView = CodeViewHandle<undefined, undefined>

/** The loaded comparison, with a signal that ends when another one replaces it. */
export type LoadedReviewDiff = DiffPayload & {
  loadId: number
  query: string
  signal: AbortSignal
}

interface ReviewDiffOptions {
  savedView?: SavedView
  repoId: string | null
  data: LoadedReviewDiff | null
  diffStyle: 'unified' | 'split'
  syntaxTheme: SyntaxTheme
  /** Row height for a code size other than the default, so virtualization estimates match. */
  lineHeight?: number
  wrapLines: boolean
  viewed: ViewedMap
  comments: ServedComment[]
  copied: string | null
  onCopy: (comment: ServedComment) => void
  saving: Map<string, SaveState>
  onViewedChange: (path: string, viewed: boolean) => void
  onSubmit: (comment: CommentSubmission) => void
  onDelete: (id: string) => void
  onResolve: (id: string) => void
  onReply: (id: string, body: string) => void
  onRetry: (comment: ServedComment) => void
  onRevealFile: (path: string) => void
  /** Opens a comment on the whole file, in the comments panel. */
  onCommentFile: (path: string) => void
  /** Hover and ⌘-click on symbols. */
  tokenHandlers?: TokenHandlers
  /** The current walkthrough stop's hunks, each marked by a card at its first row. */
  stopMarkers?: StopMarker[]
  onStopStep?: (by: number) => void
  /** Ask in the composer, and questions' answers; absent while no agent answers. */
  questions?: Questions
}

/** A card at a hunk's first row that names the walkthrough stop it belongs to. */
export interface StopMarker {
  path: string
  side: DiffSide
  line: number
  stop: WalkthroughStop
  /** The hunk this marker sits on. */
  hunk: ServedHunk
  chapter: string
  index: number
  total: number
  /** The stop's first hunk still in the diff, which carries its text. */
  first: boolean
}

const NO_MARKERS: StopMarker[] = []
const noStep = () => {}

const NO_LINES: ReadonlySet<number> = new Set()

/** A line to scroll to and select: a comment's, or a definition's. */
type LineTarget = Pick<ServedComment, 'path' | 'side' | 'start' | 'end'>

/**
 * `CodeViewDiffItem` carries no path; we add one and read it back from our own
 * array, which the library ignores. File items have no source rows: they show an
 * image comparison or a rendered Markdown file in their file-level annotation.
 */
type DiffItem = (
  | CodeViewDiffItem
  | (CodeViewFileItem & ({ image: ImageComparison } | { markdown: FileDiffMetadata }))
) & {
  path: string
}

/**
 * What the library hands a selection callback. `CodeViewDiffItemContext` is not
 * exported by any entry point, so this names the part we read.
 */
type SelectionContext = { item: CodeViewItem<undefined> }

/**
 * One annotation per (file, side, line): several comments on the same line share
 * a card.
 *
 * The library does stack annotations per line, but they all land in the first
 * `<slot>` of that name and `renderAnnotation` is not told which one it is
 * rendering — two annotations on a line would draw the same card twice.
 */
const threadKey = (path: string, side: DiffSide, line: number) =>
  // The one byte a path cannot hold, written as an escape rather than typed: a
  // literal NUL in the source makes git call the file binary, and this file's
  // diff stops being reviewable — in this repository of all places.
  `${path}\u0000${side}\u0000${line}`

/**
 * Own the renderer protocol: callers provide review state and act on paths and
 * source lines; item identities, mutable metadata and selection ordering stay here.
 * The returned view keeps the same React position across review-state updates.
 */
export function useReviewDiff({
  savedView,
  repoId,
  data,
  diffStyle,
  syntaxTheme,
  lineHeight,
  wrapLines,
  viewed,
  comments,
  copied,
  onCopy,
  saving,
  onViewedChange: toggleViewed,
  onSubmit,
  onDelete: deleteComment,
  onResolve: resolveComment,
  onReply: replyToComment,
  onRetry: save,
  onRevealFile: revealFile,
  onCommentFile: commentFile,
  tokenHandlers,
  stopMarkers = NO_MARKERS,
  onStopStep = noStep,
  questions,
}: ReviewDiffOptions) {
  const viewRef = useRef<ReviewView>(null)
  const paneRef = useRef<HTMLDivElement>(null)
  const scrollerRef = useRef<HTMLDivElement>(null)
  const [activePath, setActivePath] = useState<string | null>(null)
  const [revealedPath, setRevealedPath] = useState<string | null>(null)
  const [commentTarget, setCommentTarget] = useState<LineTarget | null>(null)
  /** Markdown files shown rendered rather than as source. */
  const [rendered, setRendered] = useState<ReadonlySet<string>>(() => new Set())
  const setRenderedPath = useStableCallback((path: string, on: boolean) => {
    if (rendered.has(path) === on) return false
    const next = new Set(rendered)
    if (on) next.add(path)
    else next.delete(path)
    setRendered(next)
    return true
  })
  useEffect(() => {
    setRevealedPath(null)
  }, [viewed, data?.range])
  const [composer, setComposer] = useState<Composer | null>(savedView?.composer ?? null)
  const [replying, setReplying] = useState<string | null>(null)
  const collapseStorageKey = `diffdesk.collapsed-comments:${repoId}`
  const [collapsedComments, setCollapsedComments] = useState<Set<string>>(() => {
    try {
      const saved = JSON.parse(sessionStorage.getItem(collapseStorageKey) ?? '[]')
      return new Set(Array.isArray(saved) ? saved.filter((id) => typeof id === 'string') : [])
    } catch {
      return new Set()
    }
  })
  const foldComment = useStableCallback((comment: Pick<Comment, 'id'>, collapsed: boolean) => {
    if (collapsedComments.has(comment.id) === collapsed) return
    const next = new Set(collapsedComments)
    if (collapsed) next.add(comment.id)
    else next.delete(comment.id)
    setCollapsedComments(next)
    try {
      sessionStorage.setItem(collapseStorageKey, JSON.stringify([...next]))
    } catch {
      // Folding still works in memory when browser storage is unavailable.
    }
  })
  const toggleComment = useStableCallback((comment: ServedComment) => {
    foldComment(comment, !collapsedComments.has(comment.id))
  })
  const foldedByPath = useMemo(() => {
    const paths = new Map<string, string[]>()
    for (const comment of comments) {
      if (!collapsedComments.has(comment.id)) continue
      const ids = paths.get(comment.path) ?? []
      ids.push(comment.id)
      paths.set(comment.path, ids)
    }
    return paths
  }, [comments, collapsedComments])
  const draftsRef = useRef(new Map<string, string>(savedView?.drafts ?? []))
  const scrollTopRef = useRef(savedView?.scrollTop ?? 0)
  const lastInput = useRef({ kind: 'none', at: 0 })
  const hasFiles = (data?.files.length ?? 0) > 0
  useEffect(() => {
    const pane = paneRef.current
    const track = (event: Event) => {
      lastInput.current = { kind: event.type, at: performance.now() }
    }
    const focus = (event: FocusEvent) => {
      if (!(event.target instanceof HTMLElement) || !event.target.closest('.comment-composer'))
        return
      debugLog.record('comment.focus', {
        event: event.type,
        target: event.target.tagName,
        next: event.relatedTarget instanceof HTMLElement ? event.relatedTarget.tagName : null,
        scroll: scrollTopRef.current,
      })
    }
    pane?.addEventListener('focusin', focus)
    pane?.addEventListener('focusout', focus)
    for (const event of ['wheel', 'pointerdown', 'keydown', 'touchstart'])
      pane?.addEventListener(event, track, { passive: true, capture: true })
    return () => {
      pane?.removeEventListener('focusin', focus)
      pane?.removeEventListener('focusout', focus)
      for (const event of ['wheel', 'pointerdown', 'keydown', 'touchstart'])
        pane?.removeEventListener(event, track, true)
    }
  }, [hasFiles])
  useEffect(() => {
    if (!composer || !debugLog.enabled) return
    const frame = requestAnimationFrame(() => {
      const rect = paneRef.current?.querySelector('.comment-composer')?.getBoundingClientRect()
      debugLog.record('comment.rendered', {
        path: composer.path,
        side: composer.side,
        end: composer.end,
        scroll: scrollTopRef.current,
        top: rect?.top,
        bottom: rect?.bottom,
        focus: document.activeElement?.tagName,
      })
    })
    return () => cancelAnimationFrame(frame)
  }, [composer])
  const expansionsRef = useRef<SavedView['expansions']>(savedView?.expansions ?? [])
  const replayed = useRef(new Set<string>())
  const restored = useRef(false)
  /** The saved position is coming back; the reader's own moves end it. */
  const restoring = useRef(false)
  const scrollViewTo = useCallback((target: Parameters<ReviewView['scrollTo']>[0]) => {
    restoring.current = false
    viewRef.current?.scrollTo(target)
  }, [])
  const gutterRequestRef = useRef<SelectedLineRange | null>(null)
  const [contextErrors, setContextErrors] = useState<Record<string, ContextError>>({})
  const [searchOpen, setSearchOpen] = useState(false)
  const [searchQuery, setSearchQuery] = useState('')
  const [searchIndex, setSearchIndex] = useState(0)
  const searchInputRef = useRef<HTMLInputElement>(null)
  const selectionBeforeSearchRef = useRef<{ id: string; range: SelectedLineRange } | null>(null)

  // A replaced comparison cancels its context requests: clear their errors too.
  const signal = data?.signal
  useEffect(() => {
    const clear = () => setContextErrors({})
    if (signal?.aborted) clear()
    signal?.addEventListener('abort', clear)
    return () => signal?.removeEventListener('abort', clear)
  }, [signal])

  /**
   * Every file in the diff, in the tree's order rather than the patch's.
   *
   * git sorts whole paths bytewise, the tree groups directories first, and the
   * two disagree from the first row — so `j`/`k` used to walk an order the eye
   * was not following. The order is the tree's own, asked for (see fileOrder.ts).
   */
  const allItems = useMemo((): DiffItem[] => {
    if (!data?.patch) return []
    // The range is in the key, not only the head sha: the library caches
    // highlighting under it and warns that content changing under one key is
    // the caller's problem. Two views of the same checkout share a head sha —
    // the branch and one of its commits — and the second was served rows
    // highlighted for the first.
    const imageFiles = new Map(
      data.files.filter((file) => file.image).map((file) => [file.path, file]),
    )
    const files: DiffItem[] = parsePatchFiles(data.patch, {
      cacheKeyPrefix: `${repoId}-${data.head.sha}-${data.range}-${data.loadId}`,
    })
      .flatMap((patch) => patch.files ?? [])
      .filter((file) => !imageFiles.has(file.name))
      .map((fileDiff, index) => ({
        id: fileDiff.cacheKey ?? `file-${index}`,
        path: fileDiff.name,
        type: 'diff' as const,
        // A rename that changes the extension asks for the grammar of the *old*
        // name, which is never preloaded — the file then throws and renders as
        // nothing at all. Pinning the language to the new name is what the
        // result should be anyway, and it is the only side that is loaded.
        fileDiff:
          fileDiff.prevName &&
          getFiletypeFromFileName(fileDiff.prevName) !== getFiletypeFromFileName(fileDiff.name)
            ? { ...fileDiff, lang: getFiletypeFromFileName(fileDiff.name) }
            : fileDiff,
      }))
    // Empty file items give images the same header, navigation and measured
    // file-level annotation slot as text, without inventing source lines.
    for (const file of imageFiles.values()) {
      files.push({
        id: `image:${data.range}:${file.path}:${file.hash}`,
        path: file.path,
        type: 'file',
        file: { name: file.path, contents: '', lang: 'text', cacheKey: `image:${file.hash}` },
        image: file.image!,
      })
    }
    const order = treeOrder(files.map((file) => file.path))
    return files.toSorted(
      (left, right) => (order.get(left.path) ?? 0) - (order.get(right.path) ?? 0),
    )
  }, [data, repoId])

  /** Comments grouped by the card that will show them, oldest first. */
  const threads = useMemo(() => {
    const map = new Map<string, ServedComment[]>()
    for (const comment of comments) {
      // A comment on a whole file or review has no line to sit under: the panel shows it.
      if (wholeFile(comment)) continue
      // On `end`: the annotation row is emitted after its line, so anchoring on
      // the last line of the range puts the card under the block, as GitHub does.
      const key = threadKey(comment.path, comment.side, comment.end)
      const thread = map.get(key)
      if (thread) thread.push(comment)
      else map.set(key, [comment])
    }
    for (const thread of map.values()) {
      thread.sort((left, right) => left.createdAt.localeCompare(right.createdAt))
    }
    return map
  }, [comments])

  /** Per file: the annotations to hand the pane, and a fingerprint of the set. */
  const annotations = useMemo(() => {
    const byPath = new Map<string, DiffLineAnnotation[]>()
    const add = (path: string, side: DiffSide, lineNumber: number) => {
      const list = byPath.get(path) ?? []
      if (!list.some((a) => a.side === side && a.lineNumber === lineNumber)) {
        list.push({ side, lineNumber })
      }
      byPath.set(path, list)
    }
    for (const thread of threads.values()) {
      const first = thread[0]
      if (first) add(first.path, first.side, first.end)
    }
    // An open composer is an annotation of its own: it is what makes the empty
    // card appear on a line that has no comment yet.
    if (composer) add(composer.path, composer.side, composer.end)
    for (const marker of stopMarkers) add(marker.path, marker.side, marker.line)
    // Each stop's card has its own height: a new stop on the same line remeasures.
    const stopHeights = new Map<string, string>()
    for (const marker of stopMarkers)
      stopHeights.set(
        marker.path,
        `${stopHeights.get(marker.path) ?? ''} s${marker.index}${marker.first ? 'f' : ''}`,
      )

    // What else sets a card's height: its replies, and an open reply field.
    const threadHeights = new Map<string, string>()
    for (const thread of threads.values()) {
      for (const comment of thread) {
        const asked =
          comment.id === questions?.status.running
            ? 'a'
            : comment.id === questions?.status.failed?.id
              ? 'f'
              : ''
        const height = `${comment.id}:${comment.replies?.length ?? 0}${comment.id === replying ? 'r' : ''}${asked}`
        threadHeights.set(comment.path, `${threadHeights.get(comment.path) ?? ''} ${height}`)
      }
    }
    for (const [path, height] of stopHeights)
      threadHeights.set(path, `${threadHeights.get(path) ?? ''}${height}`)

    const fingerprints = new Map<string, string>()
    for (const [path, list] of byPath) {
      // A stable order: the library keys the wrapper of each card by index, so a
      // set that reorders hands a mounted card — and the draft in it — to
      // another line instead of unmounting it.
      list.sort(
        (left, right) => left.lineNumber - right.lineNumber || (left.side < right.side ? -1 : 1),
      )
      fingerprints.set(path, list.map((a) => `${a.side[0]}${a.lineNumber}`).join(','))
    }
    return { byPath, fingerprints, threadHeights }
  }, [threads, composer, replying, stopMarkers, questions?.status])

  // Hydration mutates FileDiffMetadata in place, including its line arrays and
  // hunk offsets. Search retains a separate snapshot of the initial patch.
  const searchItems = useMemo(() => structuredClone(allItems), [allItems])

  const loadDiffFiles = useMemo(
    () =>
      data && repoId
        ? diffFilesLoader(repoId, data, data.query, data.signal, (path, failure) => {
            setContextErrors((previous) => {
              const next = { ...previous }
              if (failure) next[path] = failure
              else delete next[path]
              return next
            })
          })
        : undefined,
    [data, repoId],
  )

  /**
   * What CodeView renders: every file, the viewed ones folded shut.
   *
   * As GitHub does it. Removing them from the array instead — which is what this
   * used to do — changed the item list on every tick, and the pane rebuilds its
   * virtual window from scratch when that happens: the reader was thrown back to
   * the top of the diff each time, and a file clicked in the tree came back
   * somewhere they never saw. The cost is DOM: folded files are short, so more
   * of them mount. With all 54 files of a fixture viewed, 23 mounted (1,347
   * nodes) against 3 (540), for the same settle time; at 87 and 177 files an
   * earlier campaign measured four to five times the render time.
   */
  const versions = useRef(new Map<string, { key: string; version: number }>())
  const items = useMemo(
    () =>
      allItems.map((source): DiffItem => {
        // A new id, not a new type under the same one: the pane reuses a record
        // by id and would otherwise keep the diff it already built.
        const item: DiffItem =
          source.type === 'diff' && rendered.has(source.path)
            ? {
                id: `markdown:${source.id}`,
                path: source.path,
                type: 'file',
                file: {
                  name: source.path,
                  contents: '',
                  lang: 'text',
                  cacheKey: `markdown:${source.id}`,
                },
                markdown: source.fileDiff,
              }
            : source
        // An open composer keeps its file unfolded, so a draft never sits hidden.
        const collapsed =
          item.path in viewed && item.path !== revealedPath && item.path !== composer?.path
        // The pane re-reads an item only when its `version` moves; anything
        // reaching it *through* the item — `collapsed`, `annotations` — is
        // otherwise accepted and then ignored, silently, which is how a file
        // could be ticked and never fold.
        //
        // The fingerprint holds the anchors, not the bodies. Editing a body
        // therefore costs nothing here: only the identity of `renderAnnotation`
        // changes, and that re-renders the card alone. Folding a comment changes
        // its height, so it also moves the version to remeasure the code rows.
        const key = `${collapsed ? 'c' : '-'} ${annotations.fingerprints.get(item.path) ?? ''} ${annotations.threadHeights.get(item.path) ?? ''} ${JSON.stringify(foldedByPath.get(item.path) ?? [])}`
        const previous = versions.current.get(item.path)
        const version =
          previous === undefined || previous.key === key
            ? (previous?.version ?? 0)
            : previous.version + 1
        versions.current.set(item.path, { key, version })
        return item.type === 'file'
          ? { ...item, collapsed, version, annotations: collapsed ? [] : [{ lineNumber: 0 }] }
          : { ...item, collapsed, version, annotations: annotations.byPath.get(item.path) }
      }),
    [allItems, rendered, viewed, annotations, revealedPath, composer?.path, foldedByPath],
  )

  /** Per Markdown file, the new side's added lines; none for a file added whole. */
  const markdownChanges = useMemo(() => {
    const status = new Map((data?.files ?? []).map((file) => [file.path, file.status] as const))
    const changes = new Map<string, Set<number>>()
    // The snapshot: hydration rewrites the live items' hunks.
    for (const item of searchItems) {
      if (item.type !== 'diff' || !isMarkdown(item.path)) continue
      const whole = status.get(item.path) === 'added' || status.get(item.path) === 'untracked'
      changes.set(item.path, whole ? new Set() : addedLines(item.fileDiff.hunks))
    }
    return changes
  }, [searchItems, data])

  // The file j, k and v act on. Kept by path: an index would point at whatever
  // file a new comparison puts in that position.
  const active = items.some((item) => item.path === activePath)
    ? activePath
    : (items[0]?.path ?? null)

  const commentCounts = useMemo(() => {
    const counts = new Map<string, number>()
    for (const comment of comments) {
      counts.set(comment.path, (counts.get(comment.path) ?? 0) + 1)
    }
    return counts
  }, [comments])

  /** Tree entries: every file, viewed or not, enriched with git's per-file counts. */
  const entries = useMemo((): TreeEntry[] => {
    const byPath = new Map((data?.files ?? []).map((f) => [f.path, f] as const))
    return allItems.map((item) => {
      const stat = byPath.get(item.path)
      return {
        id: item.path,
        path: item.path,
        additions: stat?.additions ?? 0,
        deletions: stat?.deletions ?? 0,
        binary: stat?.binary ?? false,
        status: stat?.status ?? 'modified',
        // Membership, not truthiness: the stored hash is null for files git
        // reports without one, and that must still count as viewed.
        viewed: item.path in viewed,
        // A viewed file folds shut and takes its cards off screen with it, so
        // the tree is the only place left that says a comment is there.
        comments: commentCounts.get(item.path) ?? 0,
      }
    })
  }, [allItems, data, viewed, commentCounts])

  // A line outside every hunk has nowhere to scroll to: scrollTo would move nothing.
  const canRevealLine = useCallback(
    (path: string, side: DiffSide, line: number) => {
      const item = allItems.find((entry) => entry.path === path)
      if (item?.type !== 'diff') return false
      return item.fileDiff.hunks.some((hunk) => {
        const start = side === 'additions' ? hunk.additionStart : hunk.deletionStart
        const count = side === 'additions' ? hunk.additionCount : hunk.deletionCount
        return line >= start && line < start + count
      })
    },
    [allItems],
  )
  // Revealing a comment opens the file for reading without clearing its Viewed tick.
  const canRevealComment = useCallback(
    (comment: ServedComment) =>
      wholeFile(comment)
        ? allItems.some((item) => item.path === comment.path)
        : canRevealLine(comment.path, comment.side, comment.end),
    [allItems, canRevealLine],
  )
  /** Scrolls to a walkthrough stop's first hunk, unfolding its file. */
  const revealHunk = useStableCallback((path: string, side: DiffSide, line: number) => {
    if (!canRevealLine(path, side, line)) return
    debugLog.record('navigate.stop', { path, side, line, scroll: scrollTopRef.current })
    setSearchOpen(false)
    setRevealedPath(path)
    setCommentTarget({ path, side, start: line, end: line })
  })
  /** Selects a line of the new side and scrolls to it, as a definition is shown. */
  const revealLine = useStableCallback((path: string, line: number) => {
    if (!canRevealLine(path, 'additions', line)) return
    debugLog.record('navigate.definition', { path, line, scroll: scrollTopRef.current })
    setSearchOpen(false)
    setRevealedPath(path)
    setCommentTarget({ path, side: 'additions', start: line, end: line })
  })

  const revealComment = useStableCallback((comment: ServedComment) => {
    if (!canRevealComment(comment)) return
    debugLog.record('navigate.comment', {
      path: comment.path,
      side: comment.side,
      end: comment.end,
      scroll: scrollTopRef.current,
    })
    setSearchOpen(false)
    setRevealedPath(comment.path)
    if (wholeFile(comment)) {
      selectByPath(comment.path)
      return
    }
    foldComment(comment, false)
    setCommentTarget(comment)
  })

  useEffect(() => {
    if (!commentTarget) return
    const item = items.find((entry) => entry.path === commentTarget.path)
    if (!item || item.collapsed) return
    // A comment sits on source lines: the next render brings them back.
    if (item.type !== 'diff' && setRenderedPath(item.path, false)) return
    // The React wrapper has committed the expanded item before its next frame.
    const frame = requestAnimationFrame(() => {
      setActivePath(item.path)
      revealFile(item.path)
      viewRef.current?.setSelectedLines({
        id: item.id,
        range: {
          start: commentTarget.start,
          end: commentTarget.end,
          side: commentTarget.side,
          endSide: commentTarget.side,
        },
      })
      scrollViewTo({
        type: 'line',
        id: item.id,
        lineNumber: commentTarget.end,
        side: commentTarget.side,
        align: 'center',
      })
      paneRef.current?.focus({ preventScroll: true })
      setCommentTarget(null)
    })
    return () => cancelAnimationFrame(frame)
  }, [commentTarget, items, revealFile, scrollViewTo, setRenderedPath])

  /** Open a composer on a selected range, from the gutter or from `c`. */
  const openComposer = useStableCallback(
    (path: string, range: SelectedLineRange, source: 'gutter' | 'selection') => {
      const item = allItems.find((entry) => entry.path === path)
      const hunks = item?.type === 'diff' ? item.fileDiff.hunks : []
      const { side, start, end } = commentRange(hunks, range)
      debugLog.record('comment.open', {
        path,
        side,
        start,
        end,
        source,
        scroll: scrollTopRef.current,
      })
      setComposer({ key: threadKey(path, side, end), path, side, start, end, editing: null })
    },
  )

  const editComment = useStableCallback((comment: Comment) => {
    debugLog.record('comment.edit', {
      path: comment.path,
      side: comment.side,
      start: comment.start,
      end: comment.end,
      scroll: scrollTopRef.current,
    })
    foldComment(comment, false)
    setRenderedPath(comment.path, false)
    const key = threadKey(comment.path, comment.side, comment.end)
    draftsRef.current.set(`${key}:${comment.id}`, comment.body)
    setComposer({
      key,
      path: comment.path,
      side: comment.side,
      start: comment.start,
      end: comment.end,
      editing: comment.id,
    })
  })

  /**
   * Close the composer, and let go of the lines it was opened on.
   *
   * Both halves, always. While a selection stands, the library pins the gutter
   * "+" to the bottom of it instead of letting it follow the pointer — so a
   * composer merely closed leaves the button stuck on the line just abandoned,
   * and every later click reopens that same line. There is no way out of it from
   * the page, which is what made it look like the diff had stopped responding.
   */
  const closeComposer = useStableCallback(() => {
    debugLog.record('comment.close', { path: composer?.path, scroll: scrollTopRef.current })
    setComposer(null)
    viewRef.current?.clearSelectedLines()
  })

  /** Navigation walks the rendered items — what is left to read. */
  const goTo = useCallback(
    (index: number) => {
      const bounded = Math.max(0, Math.min(index, items.length - 1))
      // Not `target`: that name already means the revision under review.
      const item = items[bounded]
      if (!item) return
      debugLog.record('navigate.file', { path: item.path, scroll: scrollTopRef.current })
      setActivePath(item.path)

      // The tree folds directories, so ask it to bring the file back into view
      // rather than moving the selection somewhere invisible.
      revealFile(item.path)
      scrollViewTo({ type: 'item', id: item.id, align: 'start' })
    },
    [items, revealFile, scrollViewTo],
  )

  /** Every file is in the list now, viewed or not, so a click always lands. */
  const selectByPath = useCallback(
    (path: string) => goTo(items.findIndex((item) => item.path === path)),
    [items, goTo],
  )

  /** Browser find cannot see CodeView rows that the virtual window has unmounted. */
  const searchMatches = useMemo(
    () =>
      searchDiff(
        searchItems.map((item) => ({ ...item, collapsed: item.path in viewed })),
        searchQuery,
      ),
    [searchItems, viewed, searchQuery],
  )
  const boundedSearchIndex = searchMatches.length > 0 ? searchIndex % searchMatches.length : 0
  const activeSearchMatch = searchMatches[boundedSearchIndex]

  const openSearch = useCallback(() => {
    const selectedText = window.getSelection()?.toString().trim()
    if (selectedText) {
      setSearchQuery(selectedText)
      setSearchIndex(0)
    }
    if (searchOpen) {
      searchInputRef.current?.focus()
      searchInputRef.current?.select()
      return
    }
    selectionBeforeSearchRef.current = viewRef.current?.getSelectedLines() ?? null
    setSearchOpen(true)
  }, [searchOpen])

  const closeSearch = useCallback(() => {
    setSearchOpen(false)
    viewRef.current?.setSelectedLines(selectionBeforeSearchRef.current)
    selectionBeforeSearchRef.current = null
  }, [])

  const stepSearch = useCallback(
    (offset: number) => {
      if (searchMatches.length === 0) return
      setSearchIndex((current) => (current + offset + searchMatches.length) % searchMatches.length)
    },
    [searchMatches.length],
  )

  useLayoutEffect(() => {
    if (!searchOpen) return
    // Focus once when the field becomes visible, before the user can type.
    // A later animation frame would select and replace newly entered text.
    searchInputRef.current?.focus()
    searchInputRef.current?.select()
  }, [searchOpen])

  /**
   * Show the active match, on the reader's own search steps only. A Viewed tick
   * or a published comment recomputes the matches, and must neither pull the
   * pane back to one nor select its line again.
   */
  const showSearchMatch = useStableCallback(() => {
    if (!activeSearchMatch) {
      viewRef.current?.clearSelectedLines()
      return
    }

    setActivePath(activeSearchMatch.path)
    revealFile(activeSearchMatch.path)

    if (activeSearchMatch.type === 'path') {
      viewRef.current?.clearSelectedLines()
      scrollViewTo({
        type: 'item',
        // The rendered item of a Markdown file has an id of its own.
        id: items.find((item) => item.path === activeSearchMatch.path)?.id ?? activeSearchMatch.id,
        align: 'start',
      })
      return
    }
    // A match is a source line: show the source, then the match once it is back.
    if (setRenderedPath(activeSearchMatch.path, false)) {
      searchAfterSource.current = true
      return
    }

    const range = {
      start: activeSearchMatch.lineNumber,
      end: activeSearchMatch.lineNumber,
      side: activeSearchMatch.side,
      endSide: activeSearchMatch.side,
    }
    viewRef.current?.setSelectedLines({ id: activeSearchMatch.id, range })
    scrollViewTo({
      type: 'line',
      id: activeSearchMatch.id,
      lineNumber: activeSearchMatch.lineNumber,
      side: activeSearchMatch.side,
      align: 'center',
    })
  })
  useEffect(() => {
    if (searchOpen) showSearchMatch()
  }, [searchOpen, searchQuery, searchIndex, showSearchMatch])
  const searchAfterSource = useRef(false)
  useEffect(() => {
    if (!searchAfterSource.current) return
    searchAfterSource.current = false
    showSearchMatch()
  }, [items, showSearchMatch])

  const submitComment = useStableCallback((body: string, kind?: 'question') => {
    if (!composer || !data) return
    const { path, side, start, end, editing } = composer
    debugLog.record('comment.submit', {
      path,
      side,
      start,
      end,
      editing: editing !== null,
      scroll: scrollTopRef.current,
    })
    onSubmit({ path, side, start, end, editing, body, kind })
    draftsRef.current.delete(`${composer.key}:${editing ?? 'new'}`)
    // Releasing the selection lets the gutter button follow the pointer again.
    closeComposer()
  })

  const commentSelection = useStableCallback(() => {
    const selection = viewRef.current?.getSelectedLines()
    if (!selection) return
    const path = items.find((item) => item.id === selection.id)?.path
    if (path) openComposer(path, selection.range, 'selection')
  })

  const navigate = useCallback(
    (offset: number) => goTo(items.findIndex((item) => item.path === active) + offset),
    [goTo, items, active],
  )

  /**
   * Follow the reader's scroll. The active file stays while any of it shows, so
   * `j` onto a short last file holds; once it leaves the pane, the file under
   * the top edge, the one in the sticky header, takes over.
   */
  const followScroll = useStableCallback(() => {
    const instance = viewRef.current?.getInstance()
    if (!instance || items.length === 0) return
    const top = instance.getScrollTop()
    const bottom = top + instance.getHeight()
    const start = (index: number) => instance.getTopForItem(items[index]!.id) ?? 0
    const end = (index: number) =>
      index + 1 < items.length ? start(index + 1) : instance.getScrollHeight()
    const current = items.findIndex((item) => item.path === active)
    if (current >= 0 && start(current) < bottom && end(current) > top) return
    // Tops grow with the index.
    let low = 0
    let high = items.length - 1
    while (low < high) {
      const middle = (low + high) >> 1
      if (end(middle) > top) high = middle
      else low = middle + 1
    }
    setActivePath(items[low]!.path)
  })

  /**
   * The gutter "+" reports a range but not which file it is in.
   *
   * `onGutterUtilityClick` takes the range alone, and it fires *before* the
   * selection is committed, so reading the handle at that moment gives the
   * previous selection. The range is kept here and claimed by the selection
   * callback below, which is handed the item — the two run back to back in the
   * same pointerup.
   */
  const onGutterUtilityClick = useStableCallback((range: SelectedLineRange) => {
    gutterRequestRef.current = { ...range }
  })

  const onLineSelectionEnd = useStableCallback(
    (_range: SelectedLineRange | null, context: SelectionContext) => {
      const requested = gutterRequestRef.current
      gutterRequestRef.current = null
      // Only the gutter opens a composer here: a plain drag selects, and `c` is
      // what turns a selection into a comment.
      if (!requested || context.item.type !== 'diff') return
      openComposer(context.item.fileDiff.name, requested, 'gutter')
    },
  )

  const options = useMemo(
    () => ({
      diffStyle,
      overflow: wrapLines ? ('wrap' as const) : ('scroll' as const),
      loadDiffFiles,
      expansionLineCount: 20,
      hunkSeparators: 'line-info' as const,
      theme: syntaxTheme,
      itemMetrics: lineHeight === undefined ? undefined : { lineHeight },
      layout: { paddingTop: 16, paddingBottom: 16, gap: 16 },
      stickyHeaders: true,
      // File items are image previews; only text diff items have source rows.
      // The --file-header-* variables let the desktop app turn files into cards;
      // without them the browser keeps its header.
      unsafeCSS: `
        [data-file] [data-line], [data-file] [data-gutter] { display: none; }
        [data-diffs-header] {
          border-radius: var(--file-header-radius, 6px 6px 0 0);
          background: var(--file-header-bg, var(--bg-raised));
          border-bottom: var(--file-header-border, 0);
        }
        [data-diffs-header][data-sticky] { background-color: var(--file-header-bg, var(--diffs-bg)); }
      `,
      // Both gutter APIs are declared mutually exclusive and the library throws
      // on the pair, so this is the native "+" button, not a rendered one.
      // Setting the handler is also what enables dragging on the gutter.
      enableGutterUtility: true,
      onGutterUtilityClick,
      enableLineSelection: true,
      onLineSelectionEnd,
      // Tokens carry the data-char these need only when the worker pool's token
      // transformer is on, which DesktopApp sets with code intelligence.
      ...(tokenHandlers as Partial<CodeViewOptions<undefined, undefined>> | undefined),
    }),
    [
      diffStyle,
      syntaxTheme,
      lineHeight,
      wrapLines,
      loadDiffFiles,
      onGutterUtilityClick,
      onLineSelectionEnd,
      tokenHandlers,
    ],
  )

  /**
   * The card under a commented line: the whole thread, plus its composer.
   *
   * Not stabilised behind a ref, and not carried in the annotation's `metadata`
   * either. `metadata` comes from the item snapshot the pane refreshes only when
   * `version` moves, so a body edited without bumping it would render stale —
   * the same trap as `renderHeaderMetadata` above, one level down.
   */
  const renderAnnotation = useCallback(
    (
      annotation: LineAnnotation | DiffLineAnnotation,
      _source: FileContents | FileDiffMetadata,
      item: CodeViewItem<undefined>,
    ) => {
      if (item.type === 'file') {
        const file = item as Extract<DiffItem, { type: 'file' }>
        if ('image' in file) return <ImageDiff image={file.image} path={file.path} />
        if (!loadDiffFiles) return null
        const deleted = data?.files.find((entry) => entry.path === file.path)?.status === 'deleted'
        return (
          <MarkdownPreview
            load={loadDiffFiles}
            file={file.markdown}
            side={deleted ? 'deletions' : 'additions'}
            changed={markdownChanges.get(file.path) ?? NO_LINES}
          />
        )
      }
      if (item.type !== 'diff' || !isDiffAnnotation(annotation)) return null
      const key = threadKey(item.fileDiff.name, annotation.side, annotation.lineNumber)
      const thread = threads.get(key)
      const composing = composer?.key === key ? composer : null
      const marker = stopMarkers.find(
        (entry) => threadKey(entry.path, entry.side, entry.line) === key,
      )
      const stop = marker && <WalkthroughStopCard marker={marker} onStep={onStopStep} />
      if (!thread && !composing) return stop ?? null
      return (
        <>
          {stop}
          <CommentThread
            key={key}
            comments={thread ?? []}
            copied={copied}
            onCopy={onCopy}
            composing={composing}
            currentRange={data?.range ?? ''}
            saving={saving}
            collapsed={collapsedComments}
            onToggle={toggleComment}
            drafts={draftsRef}
            onSubmit={submitComment}
            onCancel={closeComposer}
            onEdit={editComment}
            onDelete={deleteComment}
            onResolve={resolveComment}
            onRetry={save}
            replying={replying}
            onReplying={setReplying}
            onReply={replyToComment}
            questions={questions}
          />
        </>
      )
    },
    [
      stopMarkers,
      onStopStep,
      threads,
      copied,
      onCopy,
      composer,
      data?.files,
      data?.range,
      loadDiffFiles,
      markdownChanges,
      saving,
      submitComment,
      closeComposer,
      editComment,
      deleteComment,
      resolveComment,
      replying,
      replyToComment,
      save,
      collapsedComments,
      toggleComment,
      questions,
    ],
  )

  /**
   * The Viewed control lives in the library's own file header.
   *
   * It has to be rebuilt when `viewed` changes. Holding it stable and reading
   * through refs keeps the pane from rebuilding, but the header is then never
   * rendered again: the box never ticks, and un-viewing from it is impossible
   * because the handler still closes over the value it was built with.
   */
  const renderHeaderMetadata = useCallback(
    (item: CodeViewItem<undefined>) => {
      const path = item.type === 'diff' ? item.fileDiff.name : item.file.name
      if (!path) return null
      const isViewed = path in viewed
      const isRendered = rendered.has(path)
      return (
        <div className="file-header-actions" data-header-path={path}>
          {isMarkdown(path) && (
            <span
              className="markdown-mode"
              role="group"
              aria-label="Markdown view"
              onClick={(event) => event.stopPropagation()}
            >
              <button
                type="button"
                aria-pressed={!isRendered}
                onClick={() => setRenderedPath(path, false)}
              >
                Source
              </button>
              <button
                type="button"
                aria-pressed={isRendered}
                onClick={() => setRenderedPath(path, true)}
              >
                Rendered
              </button>
            </span>
          )}
          <button
            type="button"
            className="file-copy-button"
            aria-label={`Comment on ${path}`}
            title="Comment on the whole file"
            onClick={(event) => {
              event.stopPropagation()
              commentFile(path)
            }}
          >
            <Icon name="comment" />
          </button>
          <CopyFileName key={path} path={path} />
          <label className="viewed-toggle" onClick={(event) => event.stopPropagation()}>
            <input
              type="checkbox"
              checked={isViewed}
              onChange={() => {
                setRevealedPath(null)
                toggleViewed(path, !isViewed)
              }}
            />
            Viewed
          </label>
        </div>
      )
    },
    [viewed, toggleViewed, rendered, setRenderedPath, commentFile],
  )

  const replayExpansions = useStableCallback(() => {
    for (const item of viewRef.current?.getInstance()?.getRenderedItems() ?? []) {
      if (item.type !== 'diff') continue
      for (const expansion of expansionsRef.current) {
        const key = `${expansion.path}:${expansion.index}:${expansion.direction}`
        if (replayed.current.has(key) || item.item.fileDiff.name !== expansion.path) continue
        if (data?.files.find((file) => file.path === expansion.path)?.hash !== expansion.hash)
          continue
        replayed.current.add(key)
        item.instance.expandHunk(expansion.index, expansion.direction, expansion.count)
      }
    }
  })
  useEffect(() => {
    if (!savedView || !data || items.length === 0 || restored.current) return
    restored.current = true
    debugLog.record('view.restore', {
      path: savedView.activePath,
      scroll: savedView.scrollTop,
      composer: savedView.composer?.key,
    })
    setActivePath(savedView.activePath ?? null)
    const selectedItem = items.find((item) => item.path === savedView.selected?.path)
    if (selectedItem && savedView.selected)
      viewRef.current?.setSelectedLines({ id: selectedItem.id, range: savedView.selected.range })
    let frame = 0
    let attempts = 0
    let positioned = false
    restoring.current = true
    const pane = paneRef.current
    const stop = () => {
      restoring.current = false
    }
    for (const event of ['wheel', 'pointerdown', 'keydown', 'touchstart'])
      pane?.addEventListener(event, stop, { passive: true })
    const restore = () => {
      if (!restoring.current) return
      replayExpansions()
      // A review opens at the top: only another position has to be put back.
      if (savedView.scrollTop > 0 && !positioned) {
        viewRef.current?.scrollTo({
          type: 'position',
          position: savedView.scrollTop,
          behavior: 'instant',
        })
        positioned = true
      } else if (savedView.scrollTop > 0 && scrollerRef.current) {
        // scrollTo subtracts the sticky file header. Correct the remaining
        // logical delta through the scroller, including a paged scroll offset.
        const logical = viewRef.current?.getInstance()?.getScrollTop() ?? 0
        scrollerRef.current.scrollTop += savedView.scrollTop - logical
      }
      // Context loading and syntax measurement complete over several frames.
      if (++attempts < 30) frame = requestAnimationFrame(restore)
    }
    frame = requestAnimationFrame(restore)
    return () => {
      cancelAnimationFrame(frame)
      for (const event of ['wheel', 'pointerdown', 'keydown', 'touchstart'])
        pane?.removeEventListener(event, stop)
    }
  }, [savedView, data, items, replayExpansions])
  useEffect(() => {
    if (!savedView) return
    const pane = paneRef.current
    const expanded = (event: MouseEvent) => {
      const path = event.composedPath()
      const control = path.find(
        (node): node is HTMLElement =>
          node instanceof HTMLElement &&
          (node.hasAttribute('data-expand-button') || node.hasAttribute('data-unmodified-lines')),
      )
      if (!control) return
      const separator = path.find(
        (node): node is HTMLElement =>
          node instanceof HTMLElement && node.hasAttribute('data-expand-index'),
      )
      const host = path.find(
        (node): node is HTMLElement =>
          node instanceof HTMLElement && node.tagName === 'DIFFS-CONTAINER',
      )
      const file = host?.shadowRoot?.querySelector('[data-title]')?.textContent?.trim()
      if (!separator || !file) return
      const direction = control.hasAttribute('data-expand-up')
        ? 'up'
        : control.hasAttribute('data-expand-down')
          ? 'down'
          : 'both'
      const index = Number(separator.dataset.expandIndex)
      const count = control.hasAttribute('data-expand-all-button') ? Number.MAX_SAFE_INTEGER : 20
      const previous = expansionsRef.current.find(
        (item) => item.path === file && item.index === index && item.direction === direction,
      )
      if (previous) previous.count += count
      else
        expansionsRef.current.push({
          path: file,
          index,
          direction,
          count,
          hash: data?.files.find((item) => item.path === file)?.hash ?? null,
        })
      replayed.current.add(`${file}:${index}:${direction}`)
    }
    pane?.addEventListener('click', expanded, true)
    return () => pane?.removeEventListener('click', expanded, true)
  }, [savedView, data])
  const captureView = useStableCallback(() => {
    const selected = viewRef.current?.getSelectedLines()
    const selectedItem = items.find((item) => item.id === selected?.id)
    return {
      activePath: active ?? undefined,
      scrollTop: scrollTopRef.current,
      composer,
      drafts: [...draftsRef.current.entries()],
      selected:
        selected && selectedItem
          ? { path: selectedItem.path, range: { ...selected.range } }
          : undefined,
      expansions: expansionsRef.current.map((item) => ({ ...item })),
    }
  })
  // CodeView measures its own scroller, which needs a real height and overflow.
  // Keep it first in .diff: a conditional sibling before it would remount the
  // renderer when appearing or disappearing, losing scroll and expanded context.
  const view = (
    <div className="diff" ref={paneRef} tabIndex={-1} role="region" aria-label="Code changes">
      <CodeView
        ref={viewRef}
        containerRef={scrollerRef}
        onScroll={(position) => {
          const previous = scrollTopRef.current
          if (debugLog.enabled && position !== previous)
            debugLog.record(
              Math.abs(position - previous) >
                Math.max(200, (scrollerRef.current?.clientHeight ?? 0) / 2)
                ? 'scroll.jump'
                : 'scroll',
              {
                from: previous,
                to: position,
                path: active,
                composer: composer?.key,
                input: lastInput.current.kind,
                inputAge: Math.round(performance.now() - lastInput.current.at),
              },
            )
          scrollTopRef.current = position
          replayExpansions()
          followScroll()
        }}
        items={items}
        options={options}
        renderHeaderMetadata={renderHeaderMetadata}
        renderAnnotation={renderAnnotation}
        style={{ flex: 1, minHeight: 0, overflowY: 'auto' }}
      />
      <div className="context-errors" aria-live="polite">
        {Object.entries(contextErrors).map(([path, failure]) => (
          <div className="context-error" key={path} role="alert">
            <span>
              {path}: {failure.message}
            </span>
            <button type="button" onClick={failure.retry}>
              Retry
            </button>
          </div>
        ))}
      </div>
      <div className="diff-search" role="search" hidden={!searchOpen}>
        <label className="visually-hidden" htmlFor="diff-search-input">
          Search changed code
        </label>
        <input
          id="diff-search-input"
          ref={searchInputRef}
          className="diff-search-input"
          type="search"
          value={searchQuery}
          placeholder="Search changed code…"
          autoComplete="off"
          spellCheck={false}
          onChange={(event) => {
            setSearchQuery(event.target.value)
            setSearchIndex(0)
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault()
              stepSearch(event.shiftKey ? -1 : 1)
            } else if (event.key === 'Escape') {
              event.preventDefault()
              event.stopPropagation()
              closeSearch()
            }
          }}
        />
        <output className="diff-search-count" aria-live="polite">
          {searchQuery.trim()
            ? searchMatches.length > 0
              ? `${boundedSearchIndex + 1}/${searchMatches.length}`
              : 'No results'
            : ''}
        </output>
        <button
          type="button"
          aria-label="Previous match"
          title="Previous match (Shift+Enter)"
          disabled={searchMatches.length === 0}
          onClick={() => stepSearch(-1)}
        >
          ↑
        </button>
        <button
          type="button"
          aria-label="Next match"
          title="Next match (Enter)"
          disabled={searchMatches.length === 0}
          onClick={() => stepSearch(1)}
        >
          ↓
        </button>
        <button
          type="button"
          aria-label="Close search"
          title="Close (Escape)"
          onClick={closeSearch}
        >
          ×
        </button>
      </div>
    </div>
  )

  return {
    view,
    entries,
    activePath: active ?? undefined,
    searchOpen,
    selectFile: selectByPath,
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
  }
}
