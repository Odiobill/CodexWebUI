import type { NameState } from "../../shared/names.js"
import { randomUUID } from "node:crypto"
import { realpathSync } from "node:fs"
import { isAbsolute } from "node:path"
import { z } from "zod"
import {
  pageSchema, summarySchema, turnSchema,
  type Item, type Page, type Summary, type Target, type Turn,
} from "../../shared/api.js"
import { historyImage } from "../images.js"
import type { Rpc } from "./transport.js"

const sources = ["cli", "vscode", "appServer"]
const pageSize = 20
const thread = z.object({
  id: z.string().min(1), cwd: z.string(), source: z.unknown(), updatedAt: z.int(),
  name: z.string().nullish(), preview: z.string(), parentThreadId: z.string().nullish(),
  ephemeral: z.boolean(), archived: z.boolean().optional(),
  modelProvider: z.string().nullish(), model: z.string().nullish(), reasoningEffort: z.string().nullish(),
  status: z.object({
    type: z.enum(["notLoaded", "idle", "active", "systemError"]),
    activeFlags: z.array(z.string()).optional(),
  }),
})
const metadata = z.object({ thread })
const input = z.object({ type: z.string(), text: z.string().optional(), url: z.string().optional() })
// Diffs stay with Codex. Both stored items and live patch replacements
// supply the same array of affected paths.
const changes = z.array(z.object({
  path: z.string(), kind: z.object({ type: z.enum(["add", "delete", "update"]), move_path: z.string().nullish() }),
}))
const nativeItem = z.preprocess(value => {
  // Only public summaries are displayable. Reasoning content is a private
  // string array, distinct from the structured input parts of user messages.
  if (value && typeof value === "object" && "type" in value && value.type === "reasoning") {
    return { ...value, content: undefined, text: undefined }
  }
  return value
}, z.object({
  clientId: z.string().nullish(),
  id: z.string().min(1), type: z.string().min(1), text: z.string().optional(),
  content: z.array(input).optional(), command: z.string().optional(),
  changes: changes.optional(),
  aggregatedOutput: z.string().nullish(), exitCode: z.int().nullish(), status: z.string().optional(),
  query: z.string().optional(), tool: z.string().optional(), summary: z.array(z.string()).optional(),
}))
const nativeTurn = z.object({
  id: z.string().min(1), status: turnSchema.shape.state,
  items: z.array(nativeItem), itemsView: z.enum(["full", "summary", "notLoaded"]).optional(),
})
const entry = z.object({ turnId: z.string(), item: nativeItem })
const listParams = { sourceKinds: sources, archived: false, sortKey: "updated_at", sortDirection: "desc" }
type Thread = z.infer<typeof thread>

export class HistoryError extends Error {
  constructor(readonly statusCode: number, message: string, readonly retryable = false) {
    super(message)
  }
}

function unknown() {
  return new HistoryError(404, "Unknown thread")
}

type Reader = Pick<Rpc, "call">

async function call<T>(rpc: Reader, method: string, params: object, schema: z.ZodType<T>) {
  try {
    return schema.parse(await rpc.call(method, params))
  } catch (error) {
    if (error instanceof HistoryError) throw error
    const category = error instanceof Error && "category" in error ? error.category : undefined
    if (category === "unknown_thread") throw unknown()
    if (category === "active_writer") {
      throw new HistoryError(409, "Close the CLI session and retry after Codex releases the thread. This can take a minute.", true)
    }
    if (method === "thread/items/list" && error instanceof Error && "code" in error && error.code === -32601) {
      throw new HistoryError(503, "Item pagination unavailable")
    }
    throw new HistoryError(503, "Codex history unavailable. Retry shortly.", true)
  }
}

async function page<T>(rpc: Reader, method: string, params: object, item: z.ZodType<T>): Promise<{ data: T[]; next: string | null }> {
  const schema = z.object({ data: z.array(item), nextCursor: z.string().nullish() })
  const { data, nextCursor } = await call(rpc, method, params, schema)
  return { data, next: nextCursor ?? null }
}

function belongs(candidate: Thread, path: string) {
  if (candidate.ephemeral || candidate.archived || candidate.parentThreadId ||
      typeof candidate.source !== "string" || !sources.includes(candidate.source) || !isAbsolute(candidate.cwd)) return false
  try {
    return realpathSync.native(candidate.cwd) === path
  } catch {
    return false
  }
}

function state({ status }: Thread): Summary["state"] {
  if (status.type === "notLoaded") return "idle"
  if (status.type === "active" && status.activeFlags?.length) return "waiting"
  return status.type
}

function normalize(item: z.infer<typeof nativeItem>): Item {
  const { id, type, status, exitCode } = item
  if (type === "userMessage") {
    const parts = item.content ?? []
    const text = parts.filter(part => part.type === "text").map(part => part.text).join("\n")
    const images = parts.filter(part => part.type === "image" || part.type === "localImage").map(() => null)
    return { id, type, text, clientId: item.clientId ?? undefined, ...(images.length && { images }) }
  }
  if (type === "fileChange") {
    const text = item.changes?.map(({ path, kind }) => {
      if (kind.type === "update" && kind.move_path) return "Move " + path + " → " + kind.move_path
      return { add: "Add ", delete: "Delete ", update: "Update " }[kind.type] + path
    }).join("\n") ?? ""
    return { id, type, text, ...(status !== undefined && { status }) }
  }
  const text = item.text ?? item.command ?? item.query ?? item.tool ?? item.summary?.join("\n") ?? ""
  return { id, type, text, status, exitCode, output: item.aggregatedOutput ?? undefined }
}

export const normalizedItem = nativeItem.transform(normalize)
export const patchUpdated = z.object({ itemId: z.string().min(1), changes })
  .transform(({ itemId, changes }) => normalize({ type: "fileChange", id: itemId, changes }))

// Only authenticated history reads hydrate images. Live events and sidebar
// previews use placeholders so neither the socket queue nor replay buffer keep bytes.
async function historyItem(item: z.infer<typeof nativeItem>) {
  const result = normalize(item)
  if (result.images) {
    let index = 0
    for (const part of item.content ?? []) {
      if (part.type === "image") result.images[index++] = await historyImage(part.url)
      if (part.type === "localImage") index++
    }
  }
  return result
}

async function* items(rpc: Rpc, threadId: string, turnId?: string): AsyncGenerator<Item> {
  let cursor: string | null = null
  do {
    const result: { data: z.infer<typeof entry>[]; next: string | null } =
      await page(rpc, "thread/items/list", { threadId, turnId, cursor, sortDirection: "asc", limit: 1 }, entry)
    for (const row of result.data) {
      if (turnId && turnId !== row.turnId) throw new HistoryError(503, "Invalid Codex history", true)
      yield turnId ? await historyItem(row.item) : normalize(row.item)
    }
    cursor = result.next
  } while (cursor)
}

// A single turn with 40 MiB of uploads can occupy ~54 MiB of a 64 MiB
// Codex frame. Never infer history sizes from the short-lived operation ledger.
const pageBytes = 64 * 1024 * 1024

async function readTurns(rpc: Rpc, threadId: string, cursor: string | null): Promise<Page<Turn>> {
  const turns: Turn[] = []
  let bytes = 0
  do {
    const result = await page(rpc, "thread/turns/list", {
      threadId, cursor, limit: 1, sortDirection: "desc", itemsView: "full",
    }, nativeTurn)
    for (const turn of result.data) {
      const row: Turn = { id: turn.id, state: turn.status, items: [] }
      let size = Buffer.byteLength(JSON.stringify(row)) + 1
      function add(item: Item) {
        size += Buffer.byteLength(JSON.stringify(item)) + 1
        if (size > pageBytes) throw new HistoryError(503, "This turn is too large to display.")
        row.items.push(item)
      }
      if (turn.itemsView && turn.itemsView !== "full") {
        for await (const item of items(rpc, threadId, turn.id)) add(item)
      } else {
        for (const item of turn.items) add(await historyItem(item))
      }
      if (bytes + size > pageBytes) return { items: turns, next: cursor }
      turns.push(row)
      bytes += size
    }
    cursor = result.next
    // Stop before fetching another potentially large turn when the page
    // already contains more than half the budget.
  } while (cursor && turns.length < pageSize && bytes <= pageBytes / 2)
  return { items: turns, next: cursor }
}

async function* firstInputs(rpc: Rpc, threadId: string): AsyncGenerator<Item> {
  try {
    yield* items(rpc, threadId)
    return
  } catch (error) {
    if (!(error instanceof HistoryError) || error.message !== "Item pagination unavailable") throw error
  }
  // Legacy rollouts expose full turns but lack the paginated item endpoint.
  let cursor: string | null = null
  do {
    const result: { data: z.infer<typeof nativeTurn>[]; next: string | null } =
      await page(rpc, "thread/turns/list", { threadId, cursor, sortDirection: "asc", itemsView: "full", limit: 1 }, nativeTurn)
    for (const turn of result.data) {
      for (const item of turn.items) yield normalize(item)
    }
    cursor = result.next
  } while (cursor)
}

// Selected history is newest first. Never start a second item walk under
// the conversation lock, or present a later page as the original input.
function loadedPreview(page: Page<Turn>) {
  if (page.next !== null) return
  for (const turn of page.items.toReversed()) {
    for (const item of turn.items) {
      if (item.type !== "userMessage") continue
      if (item.text.trim()) return item.text
      if (item.images?.length) return "Image"
    }
  }
}

async function preview(rpc: Rpc, candidate: Thread) {
  if (candidate.preview.trim()) return candidate.preview
  for await (const item of firstInputs(rpc, candidate.id)) {
    if (item.type !== "userMessage") continue
    if (item.text.trim()) return item.text
    if (item.images?.length) return "Image"
  }
  return ""
}

async function unsubscribe(rpc: Rpc, threadId: string) {
  await call(rpc, "thread/unsubscribe", { threadId }, z.object({ status: z.string() }))
}

interface Registration {
  id: string
  path: string
  source: string
  device: string
  inode: string
}

function identity({ id, path, source, device, inode }: Registration) {
  return JSON.stringify([id, path, source, device, inode])
}

export function createHistory(current: () => Rpc | null, requireRegistration: (id: string) => Promise<Registration>) {
  const artifactScans = new WeakMap<Rpc, number>()
  const cursors = new Map<string, { scope: string; value: string }>()
  const pending = new Map<string, Promise<void>>()
  type Reservations = Map<string, "held" | "releasing">
  type SamplingLease = { owns: boolean; registration: string; valid: () => boolean }
  const sampling = new WeakMap<Rpc, Map<string, SamplingLease>>()
  const subscriptionChanges = new WeakMap<Rpc, Set<string>>()
  const held = new WeakMap<Rpc, Reservations>()

  async function recheck(initial: Registration) {
    const latest = await requireRegistration(initial.id)
    if (identity(initial) !== identity(latest)) {
      throw new HistoryError(409, "Project changed. Refresh history and retry.")
    }
  }

  function connection() {
    const rpc = current()
    if (!rpc) throw new HistoryError(503, "Codex is offline. Retry when connected.", true)
    return rpc
  }

  // Scope native cursors to their original query and process. Never put native values in URLs.
  function cursor(scope: string, key?: string) {
    if (!key) return null
    const saved = cursors.get(key)
    if (!saved || saved.scope !== scope) throw new HistoryError(400, "Invalid history cursor")
    return saved.value
  }

  function save(scope: string, value: string | null) {
    if (!value) return null
    if (cursors.size >= 512) cursors.delete(cursors.keys().next().value!)
    const key = randomUUID()
    cursors.set(key, { scope, value })
    return key
  }

  // A concurrent snapshot must never unsubscribe a thread between resume and turn/start.
  async function serialized<T>(target: Target, action: (rpc: Rpc, reserved: Reservations) => Promise<T>) {
    const rpc = connection()
    const key = rpc.generation + ":" + target.threadId
    const previous = pending.get(key)
    const done = Promise.withResolvers<void>()
    pending.set(key, done.promise)
    try {
      await previous
      if (current() !== rpc) throw new HistoryError(503, "Codex restarted. Retry shortly.", true)
      const reserved: Reservations = held.get(rpc) ?? new Map()
      held.set(rpc, reserved)
      return await action(rpc, reserved)
    } finally {
      done.resolve()
      if (pending.get(key) === done.promise) pending.delete(key)
    }
  }

  // Only for first-send recovery after the operation ledger confirms this exact target.
  async function checkStarted(target: Target, rpc: Reader = connection(), project?: Registration) {
    const { projectId, threadId } = target
    const initial = project ?? await requireRegistration(projectId)
    const result = await call(rpc, "thread/read", { threadId, includeTurns: false }, metadata)
    await recheck(initial)
    if (result.thread.id !== threadId || !belongs(result.thread, initial.path)) throw unknown()
    return result.thread
  }

  async function check(target: Target, rpc: Reader = connection(), project?: Registration) {
    const { projectId, threadId } = target
    const initial = project ?? await requireRegistration(projectId)
    const candidate = await checkStarted(target, rpc, initial)
    // The metadata response has no archived flag. Ask the native index for just this ID.
    const visible = await page(rpc, "thread/list", { ...listParams, includedThreadIds: [threadId], limit: 1 }, thread)
    await recheck(initial)
    if (!visible.data.some(t => t.id === threadId && belongs(t, initial.path))) throw unknown()
    return candidate
  }

  // Preview authorization needs native finality, without resuming the thread,
  // hydrating attachments or entering the unbounded transcript paginator.
  async function finalMessage(target: Target, turnId: string, itemId: string, rpc = connection(), initial?: Registration) {
    const project = initial ?? await requireRegistration(target.projectId)
    await check(target, rpc, project)
    const { threadId } = target
    let budget = 20
    async function find<T>(load: (cursor: string | null) => Promise<{ data: T[]; next: string | null }>,
      match: (value: T) => boolean): Promise<T> {
      let cursor: string | null = null
      const seen = new Set<string>()
      while (budget-- > 0 && current() === rpc) {
        const response = await load(cursor)
        if (response.next !== null && (!response.next || seen.has(response.next))) throw unknown()
        const found = response.data.find(match)
        if (found) return found
        cursor = response.next
        if (!cursor || seen.has(cursor)) break
        seen.add(cursor)
      }
      throw unknown()
    }
    const turn = await find(cursor => page(rpc, "thread/turns/list",
      { threadId, cursor, sortDirection: "desc", itemsView: "full", limit: 1 }, nativeTurn), t => t.id === turnId)
    if (turn.status === "inProgress") throw unknown()
    let item = !turn.itemsView || turn.itemsView === "full" ? turn.items.find(i => i.id === itemId) : undefined
    if (!item && turn.itemsView && turn.itemsView !== "full") {
      const row = await find(cursor => page(rpc, "thread/items/list",
        { threadId, turnId, cursor, sortDirection: "asc", limit: 1 }, entry), row => {
        if (row.turnId !== turnId) throw unknown()
        return row.item.id === itemId
      })
      item = row.item
    }
    if (!item || item.type !== "agentMessage" || typeof item.text !== "string") throw unknown()
    await recheck(project)
    if (rpc !== current()) throw unknown()
    return item.text
  }

  async function artifactMessage(target: Target, turnId: string, itemId: string, rpc: Rpc, initial: Registration): Promise<string> {
    if (initial.id !== target.projectId) throw unknown()
    const active = artifactScans.get(rpc) ?? 0
    const exhausted = () => new HistoryError(503, "Artifact history limit reached. Retry shortly.", true)
    if (active >= 2) throw exhausted()
    artifactScans.set(rpc, active + 1)
    const deadline = performance.now() + 10_000
    const timeout = Promise.withResolvers<never>()
    let expired = false
    const timer = setTimeout(() => {
      expired = true
      timeout.reject(exhausted())
    }, 10_000)
    function validate() {
      if (expired || performance.now() >= deadline) throw exhausted()
      if (current() !== rpc) throw new HistoryError(503, "Codex restarted. Retry shortly.", true)
    }
    let remaining = 100
    const bounded: Reader = {
      async call(method, params) {
        validate()
        if (method.endsWith("/list") && remaining-- <= 0) throw exhausted()
        const result = await rpc.call(method, params)
        validate()
        return result
      },
    }
    async function find<T>(method: string, params: object, schema: z.ZodType<T>, match: (value: T) => boolean) {
      let cursor: string | null = null
      const seen = new Set<string>()
      do {
        const result: { data: T[]; next: string | null } = await page(bounded, method, { ...params, cursor }, schema)
        if (result.next !== null && (!result.next || seen.has(result.next))) throw unknown()
        const found = result.data.find(match)
        if (found) return found
        cursor = result.next
        if (cursor) seen.add(cursor)
      } while (cursor)
      throw unknown()
    }
    async function scan() {
      await check(target, bounded, initial)
      const { threadId } = target
      const turn = await find("thread/turns/list",
        { threadId, sortDirection: "desc", limit: 20, itemsView: "notLoaded" }, nativeTurn, t => t.id === turnId)
      if (turn.status === "inProgress") throw unknown()
      let item
      if (turn.itemsView === "full" || (!turn.itemsView && turn.items.length)) {
        item = turn.items.find(i => i.id === itemId)
      } else {
        const row = await find("thread/items/list", { threadId, turnId, limit: 1, sortDirection: "asc" }, entry, row => {
          if (row.turnId !== turnId) throw unknown()
          return row.item.id === itemId
        })
        item = row.item
      }
      if (!item || item.type !== "agentMessage" || typeof item.text !== "string") throw unknown()
      await recheck(initial)
      validate()
      return item.text
    }
    // A caller can time out while stdio is still serving its request.
    // Keep that slot until the outstanding work has actually finished.
    const work = scan().catch(error => {
      if (error instanceof HistoryError && error.message === "Item pagination unavailable") {
        throw new HistoryError(503, "Artifact history could not be verified. Retry shortly.", true)
      }
      throw error
    }).finally(() => {
      clearTimeout(timer)
      artifactScans.set(rpc, artifactScans.get(rpc)! - 1)
    })
    return Promise.race([work, timeout.promise])
  }

  return {
    // Claim the handoff before ordinary post-turn release. Only subscription
    // changes serialize with sends. A stalled metadata read must not delay them.
    async sampleSource(target: Target, rpc: Rpc, expectedName: string | null, valid: () => boolean,
      stopped?: Promise<unknown>, automatic = false) {
      const { threadId } = target
      const leases = sampling.get(rpc) ?? new Map<string, SamplingLease>()
      sampling.set(rpc, leases)
      // Serialize dispatch on stdio, never the optional native reply. Keep a
      // stalled change fenced against other samples until it actually settles.
      const changing = subscriptionChanges.get(rpc) ?? new Set<string>()
      subscriptionChanges.set(rpc, changing)
      function dispatch<T>(operation: () => Promise<T>) {
        changing.add(threadId)
        return { result: operation().finally(() => changing.delete(threadId)) }
      }
      const claim = await serialized(target, async (runtime, reserved) => {
        if (runtime !== rpc || !valid() || reserved.get(threadId) === "releasing" ||
          changing.has(threadId) || changing.size >= 2) return
        const registration = await requireRegistration(target.projectId)
        if (!valid()) return
        // A superseding manual request can inherit the cancelled job's lease.
        // Its old cleanup can no longer release this subscription.
        const previous = leases.get(threadId)
        if (previous && (previous.valid() || previous.registration !== identity(registration))) return
        const lease = { owns: previous?.owns ?? false, registration: identity(registration), valid }
        leases.set(threadId, lease)
        return { lease, project: registration }
      })
      if (!claim) return
      const { lease, project } = claim
      const ownsLease = () => current() === rpc && leases.get(threadId) === lease
      const release = async () => {
        if (!ownsLease()) return
        const latest = lease.owns ? await check(target, rpc, project).catch(() => undefined) : undefined
        const cleanup = await serialized(target, async (_, reservations) => {
          if (!ownsLease()) return
          leases.delete(threadId)
          if (reservations.has(threadId) || latest?.status.type !== "idle") return
          await recheck(project)
          if (current() === rpc) return dispatch(() => unsubscribe(rpc, threadId))
        })
        await cleanup?.result
      }
      let acquired = false
      try {
        const reading = check(target, rpc, project)
        const candidate = await (stopped ? Promise.race([reading, stopped.then(() => undefined)]) : reading)
        if (!candidate || candidate.modelProvider !== "openai" || candidate.name !== expectedName || !ownsLease() || !valid()) return
        if (automatic && candidate.source !== "appServer") return
        if (automatic && candidate.status.type === "active") return null
        if (candidate.status.type === "notLoaded") {
          if (automatic) return
          const loaded = await serialized(target, async (_, reserved) => {
            await recheck(project)
            if (!ownsLease() || !valid() || reserved.has(threadId)) return
            return dispatch(() => call(rpc, "thread/resume", { threadId, excludeTurns: true }, metadata))
          })
          if (!loaded) return
          const { thread: resumed } = await loaded.result
          if (!ownsLease() || resumed.id !== threadId || !belongs(resumed, project.path) || resumed.status.type !== "idle") return
          lease.owns = true
          if (resumed.modelProvider !== "openai" || !valid()) return
        } else if (candidate.status.type !== "idle") return
        acquired = true
        return {
          release,
          async latest(subject?: (items: Item[]) => boolean) {
            if (!valid() || !ownsLease()) return
            const latest = await page(rpc, "thread/turns/list",
              { threadId, sortDirection: "desc", itemsView: subject ? "full" : "notLoaded", limit: 1 }, nativeTurn)
            const source = await check(target, rpc, project)
            if (source.modelProvider !== "openai" || (automatic && source.source !== "appServer") || source.status.type !== "idle" || source.name !== expectedName || !valid() ||
              !ownsLease() || latest.data.length !== 1) return
            const turn = latest.data[0]
            if (turn.status !== "completed") return
            if (subject) {
              if (turn.itemsView && turn.itemsView !== "full") return null
              const messages = turn.items.filter(item => item.type === "userMessage" ||
                (item.type === "agentMessage" && item.text !== undefined))
              if (!subject(messages.map(normalize))) return null
            }
            return turn.id
          },
        }
      } finally {
        if (!acquired) void release().catch(() => {})
      }
    },
    artifactMessage,
    finalMessage,
    check,
    checkStarted,
    async locate(threadId: string, rpc: Rpc, projects: { id: string, path: string, available: boolean }[]) {
      const result = await call(rpc, "thread/read", { threadId, includeTurns: false }, metadata)
      const project = projects.find(p => p.available && belongs(result.thread, p.path))
      if (project && result.thread.id === threadId) return { projectId: project.id, threadId }
    },
    async readName(target: Target, rpc = connection()): Promise<NameState> {
      const project = await requireRegistration(target.projectId)
      const candidate = await check(target, rpc, project)
      const text = await preview(rpc, candidate)
      await recheck(project)
      if (!text) throw unknown()
      if (candidate.name === undefined || rpc !== current()) throw new HistoryError(503, "Title unavailable")
      return { projectId: target.projectId, threadId: target.threadId, nativeName: candidate.name,
        title: candidate.name?.trim() || text }
    },
    async list(projectId: string, q: string, key?: string): Promise<Page<Summary>> {
      const project = await requireRegistration(projectId)
      const rpc = connection()
      const scope = JSON.stringify([rpc.generation, identity(project), q])
      let next = cursor(scope, key)
      const results: Summary[] = []
      do {
        const result = await page(rpc, "thread/list", {
          ...listParams, cursor: next, searchTerm: q || undefined, limit: pageSize - results.length,
        }, thread)
        for (const candidate of result.data) {
          if (!belongs(candidate, project.path)) continue
          const text = await preview(rpc, candidate)
          if (!text) continue
          results.push({
            projectId, threadId: candidate.id, title: candidate.name?.trim() || text,
            updatedAt: candidate.updatedAt * 1000, state: state(candidate),
          })
        }
        next = result.next
      } while (next && results.length < pageSize)
      await recheck(project)
      return pageSchema(summarySchema).parse({ items: results, next: save(scope, next) })
    },

    async read(target: Target, key?: string, onName?: (value: NameState) => void): Promise<Page<Turn>> {
      return serialized(target, async (rpc, reserved) => {
        const { threadId, projectId } = target
        const project = await requireRegistration(projectId)
        const scope = JSON.stringify([rpc.generation, identity(project), threadId, "turns"])
        const cursorValue = cursor(scope, key)
        const candidate = await check(target, rpc, project)
        try {
          const result = await readTurns(rpc, threadId, cursorValue)
          if (onName && candidate.name !== undefined) {
            const title = candidate.name?.trim() || (candidate.preview.trim() ? candidate.preview : loadedPreview(result))
            if (title) onName({ ...target, title, nativeName: candidate.name })
          }
          return pageSchema(turnSchema).parse({ items: result.items, next: save(scope, result.next) })
        } finally {
          const samplingHere = sampling.get(rpc)?.get(threadId)?.registration === identity(project) ||
            subscriptionChanges.get(rpc)?.has(threadId)
          if (candidate.status.type === "idle" && reserved.get(threadId) !== "held" && !samplingHere) {
            const latest = await checkStarted(target, rpc, project)
            if (latest.status.type === "idle") {
              await unsubscribe(rpc, threadId)
              reserved.delete(threadId)
            }
          }
          await recheck(project)
        }
      })
    },

    async resume(target: Target, requireMessage = false) {
      return serialized(target, async (rpc, reserved) => {
        const { threadId } = target
        const project = await requireRegistration(target.projectId)
        const candidate = await check(target, rpc, project)
        if (reserved.get(threadId) === "held" || candidate.status.type === "active") {
          throw new HistoryError(409, "Thread has active work")
        }
        if (requireMessage && !await preview(rpc, candidate)) {
          throw new HistoryError(400, "Enter a message to start a conversation")
        }
        if (reserved.get(threadId) === "releasing") {
          if (candidate.status.type === "idle") await unsubscribe(rpc, threadId)
          reserved.delete(threadId)
          await recheck(project)
        }
        const { thread: resumed, approvalsReviewer } = await call(rpc, "thread/resume", { threadId, excludeTurns: true },
          metadata.extend({ approvalsReviewer: z.unknown().optional() }))
        await recheck(project)
        if (resumed.id !== threadId || !belongs(resumed, project.path)) throw unknown()
        if (resumed.status.type === "active") throw new HistoryError(409, "Thread has active work")
        sampling.get(rpc)?.delete(threadId)
        reserved.set(threadId, "held")
        return { ...candidate, approvalsReviewer }
      })
    },

    async release(target: Target): Promise<void> {
      return serialized(target, async (rpc, reserved) => {
        const { threadId } = target
        const lease = sampling.get(rpc)?.get(threadId)
        if (lease && lease.registration === identity(await requireRegistration(target.projectId))) {
          reserved.delete(threadId)
          lease.owns = true
          return
        }
        // An active status may lag the completion event. Retry cleanup on the next read or resume.
        if (reserved.has(threadId)) reserved.set(threadId, "releasing")
        const candidate = await check(target, rpc)
        if (candidate.status.type === "active") return
        if (candidate.status.type === "idle") await unsubscribe(rpc, threadId)
        reserved.delete(threadId)
      })
    },
  }
}
