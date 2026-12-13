import { useMemo, useSyncExternalStore } from 'react'

import type { Comment, CommentStatus, ServedComment } from '../../src/types.ts'
import { debugLog } from './debugLog.ts'

export type SaveState = 'saving' | 'failed'
export type CommentSubmission = Pick<
  Comment,
  'path' | 'side' | 'start' | 'end' | 'body' | 'kind'
> & {
  editing: string | null
  /** A new comment's ID, when the caller needs it; one is made up otherwise. */
  id?: string
}

interface CommentTransport {
  save: (comment: ServedComment, query: string, editing: boolean) => Promise<ServedComment>
  remove: (id: string) => Promise<void>
  setStatus: (id: string, status: CommentStatus) => Promise<Comment>
  reply: (id: string, body: string) => Promise<Comment>
  makeComment: (id: string) => Promise<Comment>
}

interface PendingSave {
  kind: 'save'
  branch: string
  comment: ServedComment
  query: string
  editing: boolean
  status: SaveState | null
  changedAt: number
}

interface PendingDelete {
  kind: 'delete'
  comment: null
  status: 'saving' | null
  changedAt: number
}

/** Own optimistic text, write ordering and refresh reconciliation for one repository. */
export function createCommentPersistence(transport: CommentTransport) {
  let served: ServedComment[] = []
  let branch = ''
  let clock = 0
  let readVersion = 0
  let snapshot: { comments: ServedComment[]; saving: Map<string, SaveState> } = {
    comments: [],
    saving: new Map(),
  }
  const local = new Map<string, PendingSave | PendingDelete>()
  const writes = new Map<string, Promise<void>>()
  const persisted = new Set<string>()
  const listeners = new Set<() => void>()

  const publish = () => {
    const comments = new Map(served.map((comment) => [comment.id, comment]))
    const saving = new Map<string, SaveState>()
    for (const [id, entry] of local) {
      if (entry.comment) {
        if (entry.branch !== branch) continue
        comments.set(id, entry.comment)
        if (entry.status) saving.set(id, entry.status)
      } else comments.delete(id)
    }
    snapshot = { comments: [...comments.values()], saving }
    for (const listener of listeners) listener()
  }

  // Serialize only writes to the same comment; unrelated comments remain independent.
  const enqueue = (id: string, operation: () => Promise<void>) => {
    const task = (writes.get(id) ?? Promise.resolve()).then(operation)
    const tail = task.catch(() => {})
    writes.set(id, tail)
    void tail.then(() => {
      if (writes.get(id) === tail) writes.delete(id)
      return undefined
    })
    return task
  }

  const save = (comment: ServedComment, query: string, editing = false, commentBranch = branch) => {
    const entry: PendingSave = {
      kind: 'save',
      branch: commentBranch,
      comment,
      query,
      editing,
      status: 'saving',
      changedAt: ++clock,
    }
    local.set(comment.id, entry)
    publish()
    return enqueue(comment.id, async () => {
      try {
        // A queued edit can follow a failed creation. It still needs to create
        // the comment; PATCH is only valid once the server has acknowledged it.
        entry.editing = editing && persisted.has(comment.id)
        entry.comment = await transport.save(comment, query, entry.editing)
        persisted.add(comment.id)
        entry.status = null
      } catch {
        entry.status = 'failed'
      }
      entry.changedAt = ++clock
      if (local.get(comment.id) === entry) publish()
    })
  }

  // Shows the change at once, then keeps what the server answers of the thread.
  const discuss = (
    id: string,
    change: (comment: ServedComment) => Partial<Comment>,
    send: () => Promise<Comment>,
  ) => {
    const comment = snapshot.comments.find((item) => item.id === id)
    if (!comment) return Promise.resolve()
    const previous = local.get(id)
    const entry: PendingSave = {
      kind: 'save',
      branch,
      comment: { ...comment, ...change(comment) },
      query: '',
      editing: true,
      status: 'saving',
      changedAt: ++clock,
    }
    local.set(id, entry)
    publish()
    return enqueue(id, async () => {
      try {
        const saved = await send()
        entry.comment = {
          ...entry.comment,
          status: saved.status,
          resolvedBy: saved.resolvedBy,
          replies: saved.replies,
          sentAt: saved.sentAt,
          kind: saved.kind,
        }
        entry.status = null
      } catch (error) {
        if (local.get(id) === entry) {
          if (previous) local.set(id, previous)
          else local.delete(id)
          publish()
        }
        throw error
      }
      entry.changedAt = ++clock
      if (local.get(id) === entry) publish()
    })
  }

  const setStatus = (id: string, status: CommentStatus) =>
    discuss(
      id,
      () => ({ status, resolvedBy: status === 'resolved' ? 'reviewer' : undefined }),
      () => transport.setStatus(id, status),
    )

  return {
    getSnapshot: () => snapshot,
    subscribe: (listener: () => void) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    // Capture when the read began, not when its response arrived: a stale read
    // must not overwrite a write that completed while it was in flight.
    refresh: () => {
      const startedAt = clock
      const version = ++readVersion
      return (comments: ServedComment[], nextBranch: string) => {
        if (version !== readVersion) return
        branch = nextBranch
        served = comments
        for (const comment of comments) persisted.add(comment.id)
        for (const [id, entry] of local) {
          if (
            entry.status === null &&
            entry.changedAt <= startedAt &&
            (entry.kind === 'delete' || entry.branch === branch)
          ) {
            local.delete(id)
          }
        }
        publish()
      }
    },
    submit: (
      draft: CommentSubmission,
      { range, query, commentBranch }: { range: string; query: string; commentBranch: string },
    ) => {
      const existing = snapshot.comments.find((comment) => comment.id === draft.editing)
      return save(
        {
          id: draft.editing ?? draft.id ?? crypto.randomUUID(),
          path: draft.path,
          side: draft.side,
          start: draft.start,
          end: draft.end,
          body: draft.body,
          ...((existing?.kind ?? draft.kind) && { kind: existing?.kind ?? draft.kind }),
          range: existing?.range ?? range,
          branch: existing?.branch ?? commentBranch,
          createdAt: existing?.createdAt ?? new Date().toISOString(),
          anchor: existing?.anchor ?? [],
          code: existing?.code ?? [],
          stale: existing?.stale ?? false,
        },
        query,
        draft.editing !== null,
        commentBranch,
      )
    },
    retry: (id: string) => {
      const entry = local.get(id)
      // Keep the comparison on which the text was written, even after navigation.
      if (entry?.kind === 'save' && entry.status === 'failed')
        return save(entry.comment, entry.query, entry.editing, entry.branch)
      return Promise.resolve()
    },
    remove: (id: string) => {
      const comment = snapshot.comments.find((item) => item.id === id)
      if (!comment) return Promise.resolve()
      const previous = local.get(id)
      const commentBranch = branch
      const entry: PendingDelete = {
        kind: 'delete',
        comment: null,
        status: 'saving',
        changedAt: ++clock,
      }
      local.set(id, entry)
      publish()
      return enqueue(id, async () => {
        try {
          await transport.remove(id)
          entry.status = null
          entry.changedAt = ++clock
        } catch (error) {
          if (local.get(id) === entry) {
            // A preceding save may have settled while this delete was queued.
            const restored: PendingSave =
              previous?.kind === 'save'
                ? previous
                : {
                    kind: 'save',
                    branch: commentBranch,
                    comment,
                    query: '',
                    editing: true,
                    status: null,
                    changedAt: 0,
                  }
            restored.changedAt = ++clock
            local.set(id, restored)
            publish()
          }
          throw error
        }
        if (local.get(id) === entry) publish()
      })
    },
    /** The server stamped these comments as sent to an agent: nothing to write. */
    markSent: (sent: Comment[]) => {
      const sentAt = new Map(sent.map((comment) => [comment.id, comment.sentAt]))
      served = served.map((comment) =>
        sentAt.has(comment.id) ? { ...comment, sentAt: sentAt.get(comment.id) } : comment,
      )
      for (const [id, entry] of local)
        if (entry.comment && sentAt.has(id))
          entry.comment = { ...entry.comment, sentAt: sentAt.get(id) }
      publish()
    },
    /** Optimistic like a delete: the comment leaves the review, and comes back if the write fails. */
    resolve: (id: string) => setStatus(id, 'resolved'),
    /** Optimistic too: a comment the agent resolved comes back into the review. */
    reopen: (id: string) => setStatus(id, 'open'),
    /** The answer showed something to fix: the question joins the comments, thread and all. */
    makeComment: (id: string) =>
      discuss(
        id,
        () => ({ kind: undefined }),
        () => transport.makeComment(id),
      ),
    /** The reviewer's answer reopens the comment, to go out with the next Send. */
    reply: (id: string, body: string) =>
      discuss(
        id,
        (comment) => ({
          status: 'open',
          resolvedBy: undefined,
          sentAt: undefined,
          replies: [
            ...(comment.replies ?? []),
            { author: 'reviewer', body: body.trim(), createdAt: new Date().toISOString() },
          ],
        }),
        () => transport.reply(id, body),
      ),
  }
}

export type CommentPersistence = ReturnType<typeof createCommentPersistence>

export function createRepositoryCommentPersistence(repoId: string | null): CommentPersistence {
  return createCommentPersistence({
    save: async (comment, query, editing) => {
      const method = editing ? 'PATCH' : 'POST'
      debugLog.record('comment.request', { repoId, path: comment.path, method })
      try {
        const response = await fetch(`/r/${repoId}/api/comments${query}`, {
          method,
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(comment),
        })
        debugLog.record('comment.response', { repoId, status: response.status })
        if (!response.ok) throw new Error(`HTTP ${response.status}`)
        const body: { comment: ServedComment } = await response.json()
        return body.comment
      } catch (cause) {
        debugLog.record('comment.failed', {
          repoId,
          name: cause instanceof Error ? cause.name : typeof cause,
        })
        throw cause
      }
    },
    remove: async (id) => {
      const response = await fetch(`/r/${repoId}/api/comments?id=${encodeURIComponent(id)}`, {
        method: 'DELETE',
      })
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
    },
    setStatus: async (id, status) => {
      const verb = status === 'resolved' ? 'resolve' : 'reopen'
      const response = await fetch(`/r/${repoId}/api/comments/${verb}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ id }),
      })
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      const body: { comment: Comment } = await response.json()
      return body.comment
    },
    reply: async (id, text) => {
      const response = await fetch(`/r/${repoId}/api/comments/reply`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ id, body: text }),
      })
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      const body: { comment: Comment } = await response.json()
      return body.comment
    },
    makeComment: async (id) => {
      const response = await fetch(`/r/${repoId}/api/comments/make-comment`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ id }),
      })
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      const body: { comment: Comment } = await response.json()
      return body.comment
    },
  })
}

export function useCommentPersistence(repoId: string | null, retained?: CommentPersistence) {
  const persistence = useMemo(
    () => retained ?? createRepositoryCommentPersistence(repoId),
    [repoId, retained],
  )
  return [
    useSyncExternalStore(persistence.subscribe, persistence.getSnapshot),
    persistence,
  ] as const
}
