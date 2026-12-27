import { randomUUID } from "node:crypto"
import type { FastifyInstance } from "fastify"
import { z } from "zod"
import type { Target } from "../../shared/api.js"
import type { CommandProblem } from "../../shared/command-approval.js"
import type { NoticeReason } from "../../shared/notices.js"
import {
  pendingSchema, requestKeySchema, type Decision, type Pending, type RequestEvent, type RequestKey,
} from "../../shared/events.js"
import { createApprovalIds } from "./approval-ids.js"
import { parseCommand, type ParsedCommand } from "./command-approval.js"
import { HistoryError } from "./history.js"
import type { Rpc } from "./transport.js"

const mcp = "mcpServer/elicitation/request"
const id = z.string().min(1)
const context = z.looseObject({ threadId: id, turnId: id.nullish() })
const attribution = context.pick({ threadId: true })
const resolved = requestKeySchema.pick({ threadId: true, requestId: true }).strip()
const completed = z.object({ threadId: id, turn: z.object({ id }) })
type Offer = { pending: Pending; command?: Extract<ParsedCommand, { ok: true }> }
type Entry = Offer & { rpc: Rpc; key: RequestKey; startId?: string }
type Held = Entry & { timer: NodeJS.Timeout }

function normalize(method: string, key: RequestKey, params: z.infer<typeof context>, active?: string): Offer | CommandProblem | undefined {
  const { threadId, turnId, ...scope } = params
  const base = { ...key, turnId: turnId ?? active ?? null, text: scope.reason ?? "" }
  const decisions = ["accept", "acceptForSession", "decline", "cancel"]
  if (!turnId && method !== mcp) return
  switch (method) {
    case "item/commandExecution/requestApproval": {
      const command = parseCommand(scope)
      if (!command.ok) return command.reason
      const pending = pendingSchema.parse({ ...base, kind: "command", ...command.view })
      return { pending, command }
    }
    case "item/fileChange/requestApproval":
      return { pending: pendingSchema.parse({ ...base, kind: "file", scope, decisions }) }
    case "item/permissions/requestApproval":
      return { pending: pendingSchema.parse({ ...base, kind: "permissions", scope, decisions: ["turn", "session", "decline"] }) }
    case "item/tool/requestUserInput": {
      const { questions, ...details } = scope
      return { pending: pendingSchema.parse({ ...base, kind: "input", fields: questions, scope: details, decisions: ["submit", "cancel"] }) }
    }
    case mcp: {
      const { requestedSchema, message, _meta, ...details } = scope
      return { pending: pendingSchema.parse({ ...base, kind: "mcp", fields: requestedSchema, text: message,
        scope: details, decisions: ["accept", "decline", "cancel"] }) }
    }
  }
}

function invalid(): never {
  throw new HistoryError(400, "Invalid decision or field value")
}

const formats = { email: z.email(), uri: z.url(), date: z.iso.date(), "date-time": z.iso.datetime({ offset: true }) }
type Form = Extract<Pending, { kind: "mcp" }>["fields"]
function checkField(field: Form["properties"][string], value: unknown) {
  switch (field.type) {
    case "boolean": return typeof value === "boolean"
    case "integer":
    case "number":
      return typeof value === "number" && (field.type === "number" || Number.isSafeInteger(value)) &&
        value >= (field.minimum ?? -Infinity) && value <= (field.maximum ?? Infinity)
    case "string":
      if (typeof value !== "string") return false
      if ("enum" in field) return field.enum.includes(value)
      if ("oneOf" in field) return field.oneOf.some(option => option.const === value)
      const length = Array.from(value).length
      return length >= (field.minLength ?? 0) && length <= (field.maxLength ?? Infinity) &&
        (!field.format || formats[field.format].safeParse(value).success)
    case "array":
      const choices = "enum" in field.items ? field.items.enum : field.items.anyOf.map(item => item.const)
      return Array.isArray(value) && value.length >= (field.minItems ?? 0) && value.length <= (field.maxItems ?? Infinity) &&
        value.every(v => choices.includes(v)) && new Set(value).size === value.length
  }
}

function response(entry: Entry, decision: Decision): unknown {
  const p = entry.pending
  const { action } = decision
  if (p.kind === "command") {
    if (action !== "command" || !entry.command) invalid()
    const choice = entry.command.choices[decision.index]
    if (choice === undefined || (typeof choice !== "string") !== Object.hasOwn(decision, "confirmed")) invalid()
    return { decision: choice }
  }
  if (action === "command" || !p.decisions.includes(action)) invalid()
  if ("values" in decision && p.kind !== "input" && p.kind !== "mcp") invalid()
  switch (p.kind) {
    case "mcp": {
      if (action !== "accept") return { action }
      if (!("values" in decision)) invalid()
      const { values } = decision
      if (p.fields.required?.some(key => !Object.hasOwn(values, key))) invalid()
      for (const [key, value] of Object.entries(values)) {
        if (!Object.hasOwn(p.fields.properties, key) || !checkField(p.fields.properties[key], value)) invalid()
      }
      return { action, content: values }
    }
    case "input": {
      if (action === "cancel") return { answers: {} }
      if (decision.action !== "submit" || Object.keys(decision.values).length !== p.fields.length) invalid()
      return { answers: Object.fromEntries(p.fields.map(q => {
        const answer = decision.values[q.id]
        if (!Object.hasOwn(decision.values, q.id) || (!q.isOther && q.options?.length && !q.options.some(o => o.label === answer))) invalid()
        return [q.id, { answers: [answer] }]
      })) }
    }
    case "permissions":
      return action === "decline" ? { permissions: {}, scope: "turn" } : { permissions: p.scope.permissions, scope: action }
    case "file":
      return { decision: action }
  }
}

export function createRequests(app: FastifyInstance) {
  const reservations = new WeakMap<Rpc, ReturnType<typeof createApprovalIds>>()
  const waiting = new Map<RequestKey["requestId"], Entry>()
  const held = new Map<RequestKey["requestId"], Held>()
  const listeners = new Set<(event: RequestEvent) => void>()

  function claimRequest(rpc: Rpc, threadId: string, requestId: RequestKey["requestId"]) {
    let ids = reservations.get(rpc)
    if (!ids) {
      ids = createApprovalIds()
      reservations.set(rpc, ids)
    }
    return ids.claim(threadId, requestId)
  }

  function entries() {
    return [...held.values(), ...waiting.values()]
  }

  function availableTarget(threadId: string) {
    const target = app.turns.target(threadId)
    if (target && app.projects.list().some(project => project.id === target.projectId && project.available)) return target
  }

  function publish(event: RequestEvent) {
    for (const listener of listeners) {
      try { listener(event) } catch { console.error("Request subscriber failed") }
    }
  }

  function offer(entry: Entry) {
    waiting.set(entry.key.requestId, entry)
    publish({ type: "pending", pending: entry.pending })
  }

  function warningFor(owner: Target | null, suppliedTurn: string | null) {
    // Never pass through a request key, even though it also satisfies Target.
    const target = owner && { projectId: owner.projectId, threadId: owner.threadId }
    const active = target && app.turns.active(target.threadId)
    const verified = target && (app.turns.approvalStart(target.threadId)?.confirmedTurnId ?? active)
    const turnId = verified && suppliedTurn === verified && (!active || active === verified) ? verified : null
    // Capture attribution before a completion or child exit can remove the active turn.
    return (reason: NoticeReason) => {
      if (target && !app.projects.list().some(project => project.id === target.projectId)) return
      publish({ type: "unsupported", summaryId: randomUUID(),
        notice: { id: randomUUID(), target, turnId, reason, count: 1, dismissed: false } })
    }
  }

  async function reject(rpc: Rpc, id: RequestKey["requestId"], reason: NoticeReason | null,
    target: Target | null = null, turnId: string | null = null, cancelMcp = false) {
    if (app.runtime.current !== rpc) return
    const warn = warningFor(target, turnId)
    let write: void | Promise<void> = undefined
    try {
      if (cancelMcp) write = rpc.reply(id, { action: "cancel" })
      else if (!reason || reason === "unassigned" || reason === "invalidContext" ||
        reason === "ambiguousId" || reason === "trackingFull") {
        write = rpc.replyError(id, -32602, "Invalid request context")
      } else write = rpc.replyError(id, -32601, "This request is unsupported in the web UI.")
      if (write) await write
    } catch {
      // Only synchronous failures leave the original ID in the transport.
      if (!write) rpc.forget?.(id)
      reason = "uncertain"
    }
    if (reason) warn(reason)
  }

  function unhold(entry: Held) {
    clearTimeout(entry.timer)
    held.delete(entry.key.requestId)
  }

  function expire(entry: Entry, rejectOpen = false) {
    const id = entry.key.requestId
    const early = held.get(id)
    if (early === entry) unhold(early)
    else if (waiting.get(id) === entry) {
      waiting.delete(id)
      publish({ type: "resolved", key: entry.key })
    } else return
    if (rejectOpen) {
      const target = availableTarget(entry.key.threadId)
      const owner = target?.projectId === entry.key.projectId ? target : null
      reject(entry.rpc, id, owner ? "invalidContext" : "unassigned", owner)
    } else entry.rpc.forget?.(id)
  }

  function rejectStart(rpc: Rpc, threadId: string, startId: string) {
    for (const entry of entries()) {
      if (entry.rpc === rpc && entry.key.threadId === threadId && entry.startId === startId) expire(entry, true)
    }
  }

  function confirmStart(rpc: Rpc, threadId: string, startId: string, turnId: string) {
    if (!held.size || rpc !== app.runtime.current) return
    const target = availableTarget(threadId)
    for (const entry of held.values()) {
      if (entry.rpc !== rpc || entry.key.threadId !== threadId || entry.startId !== startId) continue
      if (entry.pending.turnId !== turnId || target?.projectId !== entry.key.projectId) expire(entry, true)
      else {
        unhold(entry)
        offer(entry)
      }
    }
  }

  function release(rpc: Rpc, threadId: string, turnId?: string) {
    for (const entry of entries()) {
      if (entry.rpc === rpc && entry.key.threadId === threadId &&
        (!turnId || !entry.pending.turnId || entry.pending.turnId === turnId)) expire(entry)
    }
  }

  app.runtime.onFrame((frame, rpc) => {
    if (frame.kind === "exit") {
      reservations.delete(rpc)
      for (const entry of entries()) if (entry.rpc === rpc) expire(entry)
      return
    }
    if (app.runtime.current !== rpc) return
    if (frame.kind === "notification") {
      if (frame.method === "serverRequest/resolved") {
        const data = resolved.safeParse(frame.params).data
        if (data) reservations.get(rpc)?.resolve(data.threadId, data.requestId)
        const entry = data && (held.get(data.requestId) ?? waiting.get(data.requestId))
        if (entry && entry.rpc === rpc && entry.key.threadId === data.threadId) expire(entry)
      } else if (frame.method === "turn/completed") {
        const data = completed.safeParse(frame.params).data
        if (data) release(rpc, data.threadId, data.turn.id)
      }
      return
    }

    if (frame.method === "execCommandApproval" || frame.method === "applyPatchApproval") {
      return reject(rpc, frame.id, "unassigned")
    }
    const approval = frame.method === "item/commandExecution/requestApproval" ||
      frame.method === "item/fileChange/requestApproval" || frame.method === "item/permissions/requestApproval"
    const params = context.safeParse(frame.params).data
    // Resolution identifies a thread and typed ID, never a request family.
    const threadId = params?.threadId ?? attribution.safeParse(frame.params).data?.threadId
    const claim = threadId ? claimRequest(rpc, threadId, frame.id) : "ok"
    const target = threadId && availableTarget(threadId)
    if (!target) return reject(rpc, frame.id, approval ? "unassigned" : null)
    if (claim === "ambiguousId" || (approval && claim === "trackingFull")) {
      return reject(rpc, frame.id, claim, target, params?.turnId)
    }
    if (!params) return reject(rpc, frame.id, "invalidContext", target)
    const active = app.turns.active(params.threadId)
    const start = approval ? app.turns.approvalStart(params.threadId) : undefined
    if (approval) {
      if (!start || !params.turnId || (start.confirmedTurnId && start.confirmedTurnId !== params.turnId) ||
        (active && active !== params.turnId)) return reject(rpc, frame.id, "invalidContext", target)
    } else if (params.turnId && active && params.turnId !== active) {
      return reject(rpc, frame.id, null)
    }
    const key = { ...target, generation: rpc.generation, requestId: frame.id, token: randomUUID() }
    let parsed: ReturnType<typeof normalize>
    try { parsed = normalize(frame.method, key, params, active) } catch { /* Unsupported schema */ }
    if (!parsed || typeof parsed === "string") {
      return reject(rpc, frame.id, parsed ?? "unsupportedRequest", target, params.turnId, frame.method === mcp)
    }
    const entry = { ...parsed, key, rpc, startId: start?.startId }
    if (start && !start.confirmedTurnId) {
      const early: Held = { ...entry, timer: setTimeout(() => expire(early, true), 15_000) }
      held.set(frame.id, early)
    } else offer(entry)
  })

  function assertPending(key: RequestKey): void {
    const entry = waiting.get(key.requestId)
    const active = app.turns.active(key.threadId)
    const start = entry?.startId && app.turns.approvalStart(key.threadId)
    if (!entry || entry.key.token !== key.token || entry.rpc !== app.runtime.current || entry.rpc.generation !== key.generation ||
      entry.key.projectId !== key.projectId || entry.key.threadId !== key.threadId ||
      app.turns.target(key.threadId)?.projectId !== key.projectId ||
      (entry.startId && (!start || start.startId !== entry.startId || start.confirmedTurnId !== entry.pending.turnId)) ||
      (active && entry.pending.turnId && active !== entry.pending.turnId)) {
      throw new HistoryError(409, "Request expired. Refresh the conversation.")
    }
  }

  async function answer(key: RequestKey, decision: Decision) {
    assertPending(key)
    const entry = waiting.get(key.requestId)!
    const result = response(entry, decision)
    const warn = warningFor(entry.key, entry.pending.turnId)
    waiting.delete(key.requestId)
    publish({ type: "resolved", key })
    let write: void | Promise<void> = undefined
    try {
      write = entry.rpc.reply(key.requestId, result)
      if (write) await write
    } catch {
      if (!write) entry.rpc.forget?.(key.requestId)
      warn("uncertain")
      throw new HistoryError(503, "Delivery uncertain. Check the conversation.")
    }
  }

  return {
    assertPending, answer, release, confirmStart, rejectStart,
    pending: () => Array.from(waiting.values(), e => e.pending),
    busy: (id: string) => entries().some(e => e.key.projectId === id),
    subscribe(fn: (event: RequestEvent) => void) {
      listeners.add(fn)
      return () => listeners.delete(fn)
    },
  }
}
