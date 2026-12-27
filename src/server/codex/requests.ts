import { randomUUID } from "node:crypto"
import type { FastifyInstance } from "fastify"
import { z } from "zod"
import {
  pendingSchema, requestKeySchema, type Decision, type Pending, type RequestEvent, type RequestKey,
} from "../../shared/events.js"
import { parseCommand, type ParsedCommand } from "./command-approval.js"
import { HistoryError } from "./history.js"
import type { Rpc } from "./transport.js"

const mcp = "mcpServer/elicitation/request"
const id = z.string().min(1)
const context = z.looseObject({ threadId: id, turnId: id.nullish() })
const resolved = requestKeySchema.pick({ threadId: true, requestId: true }).strip()
const completed = z.object({ threadId: id, turn: z.object({ id }) })
type Offer = { pending: Pending; command?: Extract<ParsedCommand, { ok: true }> }
type Entry = Offer & { rpc: Rpc; key: RequestKey }

function normalize(method: string, key: RequestKey, params: z.infer<typeof context>, active?: string): Offer | undefined {
  const { threadId, turnId, ...scope } = params
  const base = { ...key, turnId: turnId ?? active ?? null, text: scope.reason ?? "" }
  const decisions = ["accept", "acceptForSession", "decline", "cancel"]
  if (!turnId && method !== mcp) return
  switch (method) {
    case "item/commandExecution/requestApproval": {
      const command = parseCommand(scope)
      if (!command.ok) return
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
  const waiting = new Map<RequestKey["requestId"], Entry>()
  const listeners = new Set<(event: RequestEvent) => void>()
  function publish(event: RequestEvent) {
    for (const listener of listeners) {
      try { listener(event) } catch { console.error("Request subscriber failed") }
    }
  }

  function expire(entry: Entry) {
    if (waiting.get(entry.key.requestId) !== entry) return
    waiting.delete(entry.key.requestId)
    entry.rpc.forget?.(entry.key.requestId)
    publish({ type: "resolved", key: entry.key })
  }

  function release(rpc: Rpc, threadId: string, turnId?: string) {
    for (const entry of waiting.values()) {
      if (entry.rpc === rpc && entry.key.threadId === threadId &&
        (!turnId || !entry.pending.turnId || entry.pending.turnId === turnId)) expire(entry)
    }
  }

  app.runtime.onFrame((frame, rpc) => {
    if (frame.kind === "exit") {
      for (const entry of waiting.values()) if (entry.rpc === rpc) expire(entry)
      return
    }
    if (app.runtime.current !== rpc) return
    if (frame.kind === "notification") {
      if (frame.method === "serverRequest/resolved") {
        const data = resolved.safeParse(frame.params).data
        const entry = data && waiting.get(data.requestId)
        if (entry && entry.rpc === rpc && entry.key.threadId === data.threadId) expire(entry)
      } else if (frame.method === "turn/completed") {
        const data = completed.safeParse(frame.params).data
        if (data) release(rpc, data.threadId, data.turn.id)
      }
      return
    }

    const params = context.safeParse(frame.params).data
    const target = params && app.turns.target(params.threadId)
    const active = params && app.turns.active(params.threadId)
    if (!params || !target || !app.projects.list().some(project => project.id === target.projectId && project.available) ||
      (params.turnId && active && params.turnId !== active)) {
      rpc.replyError(frame.id, -32602, "No matching active conversation")
      return
    }
    const key = { ...target, generation: rpc.generation, requestId: frame.id, token: randomUUID() }
    let offer: Offer | undefined
    try { offer = normalize(frame.method, key, params, active) } catch { /* Unsupported schema */ }
    if (!offer) {
      const message = "This request is unsupported in the web UI and was cancelled."
      publish({ type: "unsupported", key, message })
      if (frame.method === mcp) rpc.reply(frame.id, { action: "cancel" })
      else rpc.replyError(frame.id, -32601, message)
      return
    }
    waiting.set(frame.id, { ...offer, key, rpc })
    publish({ type: "pending", pending: offer.pending })
  })

  function answer(key: RequestKey, decision: Decision): void {
    const entry = waiting.get(key.requestId)
    const active = app.turns.active(key.threadId)
    if (!entry || entry.key.token !== key.token || entry.rpc !== app.runtime.current || entry.rpc.generation !== key.generation ||
      entry.key.projectId !== key.projectId || entry.key.threadId !== key.threadId ||
      app.turns.target(key.threadId)?.projectId !== key.projectId ||
      (active && entry.pending.turnId && active !== entry.pending.turnId)) {
      throw new HistoryError(409, "Request expired. Refresh the conversation.")
    }
    const result = response(entry, decision)
    waiting.delete(key.requestId)
    try {
      entry.rpc.reply(key.requestId, result)
    } catch {
      entry.rpc.forget?.(key.requestId)
      throw new HistoryError(503, "Delivery uncertain. Check the conversation.")
    } finally {
      publish({ type: "resolved", key })
    }
  }

  return {
    answer, release,
    pending: () => Array.from(waiting.values(), e => e.pending),
    busy: (id: string) => [...waiting.values()].some(e => e.key.projectId === id),
    subscribe(fn: (event: RequestEvent) => void) {
      listeners.add(fn)
      return () => listeners.delete(fn)
    },
  }
}
