import { createCommentPersistence, type CommentSubmission } from '../web/src/commentPersistence.ts'
import type { Comment, ServedComment } from '../src/types.ts'
import type { Check } from './harness.ts'

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: Error) => void
  const promise = new Promise<T>((yes, no) => {
    resolve = yes
    reject = no
  })
  return { promise, resolve, reject }
}

const original: ServedComment = {
  id: 'one',
  path: 'file.ts',
  side: 'additions',
  start: 1,
  end: 1,
  body: 'original',
  range: 'main..feature',
  createdAt: '2026-09-20T00:00:00Z',
  anchor: ['old code'],
  code: ['old code'],
  stale: false,
}
const scope = {
  range: original.range,
  query: '?base=main&target=feature',
  commentBranch: 'feature',
}
const draft = (body: string, editing: string | null = 'one'): CommentSubmission => ({
  body,
  editing,
  path: original.path,
  side: original.side,
  start: original.start,
  end: original.end,
})

function setup() {
  const saves: ({ comment: ServedComment; query: string } & ReturnType<
    typeof deferred<ServedComment>
  >)[] = []
  const deletes: ({ id: string } & ReturnType<typeof deferred<void>>)[] = []
  const resolves: ({ id: string } & ReturnType<typeof deferred<Comment>>)[] = []
  const store = createCommentPersistence({
    save: (comment, query) => {
      const request = { comment, query, ...deferred<ServedComment>() }
      saves.push(request)
      return request.promise
    },
    remove: (id) => {
      const request = { id, ...deferred<void>() }
      deletes.push(request)
      return request.promise
    },
    setStatus: (id) => {
      const request = { id, ...deferred<Comment>() }
      resolves.push(request)
      return request.promise
    },
    reply: (id) => {
      const request = { id, ...deferred<Comment>() }
      resolves.push(request)
      return request.promise
    },
    makeComment: (id) => {
      const request = { id, ...deferred<Comment>() }
      resolves.push(request)
      return request.promise
    },
  })
  store.refresh()([original], scope.commentBranch)
  return { store, saves, deletes, resolves }
}

export async function runCommentPersistence(check: Check): Promise<void> {
  {
    const { store, saves } = setup()
    const saving = store.submit(draft('feature edit'), scope)
    await Promise.resolve()
    store.refresh()([], 'other')
    check(
      'pending comments and saving indicators are hidden on another branch',
      store.getSnapshot().comments.length === 0 && store.getSnapshot().saving.size === 0,
    )
    saves[0]!.resolve(saves[0]!.comment)
    await saving
    check(
      'a save completing after branch navigation cannot restore its comment there',
      store.getSnapshot().comments.length === 0,
    )
    store.refresh()([saves[0]!.comment], scope.commentBranch)
    check(
      'returning to the original branch restores the saved comment',
      store.getSnapshot().comments[0]?.body === 'feature edit',
    )
  }
  {
    const { store, saves } = setup()
    const saving = store.submit(draft('keep failed feature text', null), scope)
    await Promise.resolve()
    const id = saves[0]!.comment.id
    saves[0]!.reject(new Error('offline'))
    await saving
    store.refresh()([], 'other')
    check('failed comments are hidden on another branch', store.getSnapshot().comments.length === 0)
    store.refresh()([], scope.commentBranch)
    check(
      'returning to a branch restores unsaved text and its retry state',
      store.getSnapshot().comments[0]?.body === 'keep failed feature text' &&
        store.getSnapshot().saving.get(id) === 'failed',
    )
    const retry = store.retry(id)
    await Promise.resolve()
    store.refresh()([], 'other')
    saves[1]!.resolve(saves[1]!.comment)
    await retry
    check(
      'retry keeps the original branch and stays hidden when completed elsewhere',
      saves[1]?.comment.branch === scope.commentBranch &&
        saves[1]?.query === scope.query &&
        store.getSnapshot().comments.length === 0,
    )
  }
  {
    const methods: boolean[] = []
    const store = createCommentPersistence({
      save: async (comment, _query, editing) => {
        methods.push(editing)
        if (methods.length === 1) throw new Error('offline')
        return comment
      },
      remove: async () => {},
      setStatus: async () => original,
      reply: async () => original,
      makeComment: async () => original,
    })
    store.refresh()([], scope.commentBranch)
    await store.submit(draft('new comment', null), scope)
    const id = store.getSnapshot().comments[0]!.id
    await store.submit(draft('revised after failure', id), scope)
    await store.submit(draft('edit after creation', id), scope)
    check(
      'editing a failed creation still creates before using PATCH',
      methods.join(',') === 'false,false,true',
    )
  }
  {
    const { store, saves } = setup()
    const save = store.submit(draft('edited'), scope)
    await Promise.resolve()
    const receive = store.refresh()
    receive([original], scope.commentBranch)
    check(
      'refresh cannot replace an unsaved edit with the served copy of its ID',
      store.getSnapshot().comments[0]?.body === 'edited' &&
        store.getSnapshot().saving.get('one') === 'saving',
    )
    const staleRead = store.refresh()
    const confirmed = { ...saves[0]!.comment, anchor: ['server code'], code: ['server code'] }
    saves[0]!.resolve(confirmed)
    await save
    staleRead([original], scope.commentBranch)
    check(
      'a read started before save completion cannot roll the edit back',
      store.getSnapshot().comments[0]?.body === 'edited',
    )
    check(
      'save responses supply server anchors, code and original creation time',
      store.getSnapshot().comments[0]?.code[0] === 'server code' &&
        store.getSnapshot().comments[0]?.createdAt === original.createdAt &&
        !store.getSnapshot().saving.has('one'),
    )
    store.refresh()([{ ...confirmed, code: ['changed again'], stale: true }], scope.commentBranch)
    check(
      'a fresh read can enrich a confirmed comment again',
      store.getSnapshot().comments[0]?.stale === true &&
        store.getSnapshot().comments[0]?.code[0] === 'changed again',
    )
    const old = store.refresh()
    const newer = store.refresh()
    newer([], scope.commentBranch)
    old([original], scope.commentBranch)
    check(
      'late refreshes cannot restore another comparison',
      store.getSnapshot().comments.length === 0,
    )
  }
  {
    const { store, saves } = setup()
    const saving = store.submit(draft('new comment', null), scope)
    await Promise.resolve()
    const id = saves[0]!.comment.id
    saves[0]!.reject(new Error('offline'))
    await saving
    store.refresh()([], scope.commentBranch)
    check(
      'failed new comments survive refresh with their text and retry state',
      store.getSnapshot().comments[0]?.body === 'new comment' &&
        store.getSnapshot().saving.get(id) === 'failed',
    )
    const retry = store.retry(id)
    await Promise.resolve()
    check(
      'retry retains its ID and original comparison after navigation',
      saves[1]?.comment.id === id &&
        saves[1]?.query === scope.query &&
        saves[1]?.comment.range === scope.range,
    )
    saves[1]!.resolve({ ...saves[1]!.comment, code: ['confirmed'] })
    await retry
    check(
      'successful retry clears the failure without duplicating the comment',
      store.getSnapshot().comments.length === 1 && store.getSnapshot().saving.size === 0,
    )
  }
  {
    const { store, saves } = setup()
    const first = store.submit(draft('first edit'), scope)
    const second = store.submit(draft('second edit'), scope)
    const independent = store.submit(draft('independent', 'two'), scope)
    await Promise.resolve()
    check(
      'writes to one ID serialize while other comments save independently',
      saves.length === 2 && saves[0]?.comment.id === 'one' && saves[1]?.comment.id === 'two',
    )
    saves[1]!.resolve(saves[1]!.comment)
    await independent
    saves[0]!.resolve(saves[0]!.comment)
    await first
    await Promise.resolve()
    check(
      'an older save response cannot replace the latest optimistic edit',
      store.getSnapshot().comments.find((c) => c.id === 'one')?.body === 'second edit' &&
        store.getSnapshot().saving.get('one') === 'saving',
    )
    check(
      'the latest edit reaches the server after its predecessor',
      saves[2]?.comment.body === 'second edit',
    )
    saves[2]!.resolve(saves[2]!.comment)
    await second
    check(
      'the last acknowledged edit is displayed',
      store.getSnapshot().comments.find((c) => c.id === 'one')?.body === 'second edit' &&
        store.getSnapshot().saving.size === 0,
    )
  }
  {
    const { store, saves, deletes } = setup()
    const saving = store.submit(draft('edited before delete'), scope)
    const removing = store.remove('one')
    await Promise.resolve()
    store.refresh()([original], scope.commentBranch)
    check(
      'optimistic deletion stays hidden across refresh and waits for the save',
      store.getSnapshot().comments.length === 0 && deletes.length === 0,
    )
    saves[0]!.resolve(saves[0]!.comment)
    await saving
    await Promise.resolve()
    const staleRead = store.refresh()
    check(
      'delete reaches the server after the pending save',
      deletes[0]?.id === 'one' && store.getSnapshot().comments.length === 0,
    )
    deletes[0]!.resolve()
    await removing
    staleRead([original], scope.commentBranch)
    check(
      'a late read cannot resurrect a confirmed deletion',
      store.getSnapshot().comments.length === 0,
    )
    store.refresh()([], scope.commentBranch)
    check(
      'a fresh read confirms the deletion',
      store.getSnapshot().comments.length === 0 && store.getSnapshot().saving.size === 0,
    )
  }
  {
    const { store, saves, deletes } = setup()
    const saving = store.submit(draft('keep this sentence'), scope)
    const removing = store.remove('one')
    const deletionFailure = removing.catch((error: unknown) => error)
    await Promise.resolve()
    saves[0]!.reject(new Error('save failed'))
    await saving
    await Promise.resolve()
    deletes[0]!.reject(new Error('delete failed'))
    check('delete failure reaches the caller', (await deletionFailure) instanceof Error)
    check(
      'failed deletion restores the pending text and its save failure',
      store.getSnapshot().comments[0]?.body === 'keep this sentence' &&
        store.getSnapshot().saving.get('one') === 'failed',
    )
    const retry = store.retry('one')
    await Promise.resolve()
    check(
      'restored pending text retries against its original scope',
      saves[1]?.query === scope.query,
    )
    saves[1]!.resolve(saves[1]!.comment)
    await retry
  }
  {
    const { store, resolves } = setup()
    const resolving = store.resolve('one').catch((error: unknown) => error)
    check(
      'resolving hides the comment at once',
      store.getSnapshot().comments[0]?.status === 'resolved',
    )
    await Promise.resolve()
    resolves[0]!.reject(new Error('resolve failed'))
    check('a failed resolve reaches the caller', (await resolving) instanceof Error)
    check(
      '  and brings the comment back as it was',
      store.getSnapshot().comments[0]?.status === undefined &&
        store.getSnapshot().saving.size === 0,
    )
  }

  {
    const { store, resolves } = setup()
    const replying = store.reply(original.id, ' Still vague. ')
    const shown = store.getSnapshot().comments[0]
    check(
      "the reviewer's reply shows at once and reopens the comment",
      shown?.status === 'open' && shown.replies?.at(-1)?.body === 'Still vague.',
    )
    await Promise.resolve()
    const createdAt = '2026-12-12T10:00:00.000Z'
    resolves[0]!.resolve({
      ...original,
      status: 'open',
      replies: [{ author: 'reviewer', body: 'Still vague.', createdAt }],
    })
    await replying
    check(
      '  then keeps the thread the server wrote',
      store.getSnapshot().comments[0]?.replies?.[0]?.createdAt === createdAt &&
        store.getSnapshot().saving.size === 0,
    )
  }
}
