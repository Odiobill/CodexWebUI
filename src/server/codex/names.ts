import type { FastifyInstance } from "fastify"
import { z } from "zod"
import type { Target } from "../../shared/api.js"
import type { NameState, RenameInput, RenameResult } from "../../shared/names.js"
import { HistoryError } from "./history.js"
import type { Rpc } from "./transport.js"

export function createNames(app: FastifyInstance) {
  // A timeout ends the HTTP wait, never the fence around a dispatched native write.
  const queues = new Map<string, { tail: Promise<void>, count: number, revision: number }>()
  const refreshing = new Map<string, { dirty: boolean }>()
  const backlog = new Map<string, () => void>()
  const current = (rpc: Rpc) => {
    if (rpc !== app.runtime.current) throw new HistoryError(503, "Codex reconnected. Check the title.")
  }
  function publish(value: NameState) {
    app.live.publish({ type: "name", value })
  }

  async function refresh(rpc: Rpc, threadId: string) {
    const key = rpc.generation + ":" + threadId
    const existing = refreshing.get(key)
    if (existing) { existing.dirty = true; return }
    if (refreshing.size >= 32) {
      if (backlog.size < 512) backlog.set(key, () => void refresh(rpc, threadId))
      else app.live.publish({ type: "resyncNames" })
      return
    }
    const state = { dirty: true }
    refreshing.set(key, state)
    try {
      while (state.dirty && app.runtime.current === rpc) {
        state.dirty = false
        const target = await app.history.locate(threadId, rpc, app.projects.list()).catch(() => undefined)
        if (!target) continue
        const value = await app.history.readName(target, rpc).catch(() => undefined)
        if (value && !state.dirty && app.runtime.current === rpc) publish(value)
      }
    } finally {
      refreshing.delete(key)
      const next = backlog.entries().next().value
      if (next) { backlog.delete(next[0]); next[1]() }
    }
  }
  app.runtime.onFrame((frame, rpc) => {
    if (frame.kind !== "notification" || frame.method !== "thread/name/updated" || rpc !== app.runtime.current) return
    const parsed = z.object({ threadId: z.string().min(1) }).safeParse(frame.params)
    if (!parsed.success) return
    app.titles.invalidateThread(rpc, parsed.data.threadId, true)
    const queue = queues.get(rpc.generation + ":" + parsed.data.threadId)
    if (queue) queue.revision++
    void refresh(rpc, parsed.data.threadId)
  })

  async function save(input: RenameInput, valid: () => boolean, automatic?: () => Promise<boolean>): Promise<RenameResult> {
    const rpc = app.runtime.current
    if (!rpc) throw new HistoryError(503, "Codex is offline.")
    const { projectId, threadId, name, expectedName } = input
    const target = { projectId, threadId }
    if (!automatic) {
      app.titles.manual(target)
      app.titles.invalidate(target)
    }
    const key = rpc.generation + ":" + threadId
    const queue = queues.get(key) ?? { tail: Promise.resolve(), count: 0, revision: 0 }
    if (queue.count >= 8 || queues.size >= 32) throw new HistoryError(409, "Rename busy. Check the title.")
    queues.set(key, queue)
    queue.count++
    let expired = false
    const operation = queue.tail.then(async (): Promise<RenameResult> => {
      current(rpc)
      let revision = queue.revision
      let before = await app.history.readName(target, rpc)
      while (!expired && revision !== queue.revision) {
        current(rpc)
        revision = queue.revision
        before = await app.history.readName(target, rpc)
      }
      current(rpc)
      if (!valid() || expired) throw new HistoryError(409, "Rename expired.")
      if (before.nativeName === name) return { status: "saved", current: before }
      if (before.nativeName !== expectedName) return { status: "conflict", current: before }
      if (automatic) {
        if (!await automatic() || revision !== queue.revision || !valid() || expired) {
          throw new HistoryError(409, "Automatic rename expired.")
        }
        current(rpc)
      }
      let uncertain = false
      try { await rpc.call("thread/name/set", { threadId, name }) }
      catch { uncertain = true }
      if (app.runtime.current !== rpc) return { status: "uncertain" }
      revision = queue.revision
      const value = await app.history.readName(target, rpc).catch(() => undefined)
      if (revision !== queue.revision) return { status: "uncertain" }
      if (!value || app.runtime.current !== rpc) return { status: "uncertain" }
      const pending = refreshing.get(key)
      if (pending) pending.dirty = true
      publish(value)
      return { status: uncertain || value.nativeName !== name ? "uncertain" : "saved", current: value }
    })
    function done() { if (--queue.count === 0) queues.delete(key) }
    queue.tail = operation.then(done, done)
    let timer: NodeJS.Timeout | undefined
    try {
      return await Promise.race([operation, new Promise<RenameResult>(resolve => {
        timer = setTimeout(() => { expired = true; resolve({ status: "uncertain" }) }, 10000)
      })])
    } finally { clearTimeout(timer) }
  }
  return {
    read: (target: Target) => app.history.readName(target), save,
    writing: (rpc: Rpc, threadId: string) => queues.has(rpc.generation + ":" + threadId),
  }
}
