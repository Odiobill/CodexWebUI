import { ownerSettingsSchema } from "./preferences.js"
import { activitySchema } from "./agents.js"
import { usageView } from "./usage.js"
import { reviewerState } from "./reviewer.js"
import { nameState } from "./names.js"
import { z } from "zod"
import { appendNotice, noticeSchema } from "./notices.js"
import { commandSelectionSchema, commandViewSchema, permissionsSchema } from "./command-approval.js"
import { choiceSchema, itemSchema, pageSchema, projectSchema, receiptSchema, summarySchema, targetSchema, turnSchema, type Item, type Target } from "./api.js"

const id = z.string().min(1)
export const requestKeySchema = targetSchema.extend({ generation: id, token: z.uuid(), requestId: z.union([z.string(), z.int()]) })
export type RequestKey = z.infer<typeof requestKeySchema>
const simple = z.enum(["accept", "acceptForSession", "decline", "cancel", "turn", "session"])
const name = id.refine(value => !["__proto__", "constructor", "prototype"].includes(value))
const value = z.union([z.string(), z.boolean(), z.number(), z.array(z.string())])
export const decisionSchema = z.union([
  z.strictObject({ action: simple }),
  commandSelectionSchema,
  z.strictObject({ action: z.literal("accept"), values: z.record(name, value) }),
  z.strictObject({ action: z.literal("submit"), values: z.record(name, z.string()) }),
])
export type Decision = z.infer<typeof decisionSchema>
export const answerSchema = z.strictObject({ key: requestKeySchema, decision: decisionSchema, agentToken: id.optional() })

const label = { title: z.string().nullish(), description: z.string().nullish() }
const options = z.array(z.strictObject({ const: z.string(), title: z.string() })).min(1)
const strings = z.array(z.string()).min(1)
const limit = z.int().nonnegative().nullish()
const string = { ...label, type: z.literal("string"), default: z.string().nullish() }
const field = z.union([
  z.strictObject({ ...label, type: z.literal("boolean"), default: z.boolean().nullish() }),
  z.strictObject({ ...label, type: z.enum(["number", "integer"]), default: z.number().nullish(),
    minimum: z.number().nullish(), maximum: z.number().nullish() }),
  z.strictObject({ ...string, minLength: limit, maxLength: limit,
    format: z.enum(["email", "uri", "date", "date-time"]).nullish() }),
  z.strictObject({ ...string, enum: strings, enumNames: strings.nullish() }),
  z.strictObject({ ...string, oneOf: options }),
  z.strictObject({ ...label, type: z.literal("array"), default: z.array(z.string()).nullish(),
    minItems: limit, maxItems: limit, items: z.union([
      z.strictObject({ type: z.literal("string"), enum: strings }), z.strictObject({ anyOf: options }),
    ]) }),
])
export const formSchema = z.strictObject({
  $schema: z.string().nullish(), type: z.literal("object"), properties: z.record(name, field), required: z.array(name).nullish(),
}).refine(form => form.required?.every(key => Object.hasOwn(form.properties, key)) ?? true)

export const questionsSchema = z.array(z.strictObject({
  id: name, header: z.string(), question: z.string(), isSecret: z.boolean().default(false), isOther: z.boolean().default(false),
  options: z.array(z.strictObject({ label: z.string(), description: z.string() })).nullish(),
})).min(1).refine(rows => new Set(rows.map(q => q.id)).size === rows.length)

const approval = { itemId: id, startedAtMs: z.int(), reason: z.string().nullish() }
const environmentId = z.string().nullish()
const prompt = requestKeySchema.extend({
  turnId: id.nullable(), text: z.string(),
  source: z.strictObject({ agentToken: id, label: id, via: id.optional(), task: id.optional() }).optional(),
})
const base = prompt.extend({ decisions: z.array(z.union([simple, z.literal("submit")])) })
export const pendingSchema = z.discriminatedUnion("kind", [
  commandViewSchema.safeExtend({ ...prompt.shape, kind: z.literal("command") }),
  base.extend({ kind: z.literal("file"), fileSummary: z.string().max(8192).optional(), scope: z.strictObject({ ...approval, grantRoot: z.string().nullish() }) }),
  base.extend({ kind: z.literal("permissions"), scope: z.strictObject({ ...approval, environmentId, cwd: id, permissions: permissionsSchema }) }),
  base.extend({ kind: z.literal("input"), scope: z.strictObject({ itemId: id, isBlocking: z.boolean(), autoResolutionMs: limit }),
    fields: questionsSchema }),
  base.extend({ kind: z.literal("mcp"), scope: z.strictObject({ serverName: id, environmentId,
    mode: z.enum(["form", "openai/form", "openaiForm"]) }), fields: formSchema }),
])
export type Pending = z.infer<typeof pendingSchema>
export const requestEventSchema = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("pending"), pending: pendingSchema }),
  z.strictObject({ type: z.literal("suspended"), key: requestKeySchema }),
  z.strictObject({ type: z.literal("resolved"), key: requestKeySchema, cueId: z.uuid().optional() }),
  z.strictObject({ type: z.literal("unsupported"), notice: noticeSchema, summaryId: z.uuid() }),
])
export type RequestEvent = z.infer<typeof requestEventSchema>

export const snapshotQuerySchema = z.union([z.strictObject({}), z.strictObject({ projectId: id, threadId: id })])
export const readSchema = z.strictObject({ projectId: id, threadId: id, turnId: id })
export const runtimeSchema = z.strictObject({ generation: id.nullable(), message: z.string() })
export const liveTurnSchema = turnSchema.extend({
  state: turnSchema.shape.state.or(z.literal("unknown")),
  error: z.string().optional(),
})
export type LiveTurn = z.infer<typeof liveTurnSchema>
export const liveSummarySchema = summarySchema.extend({
  state: summarySchema.shape.state.or(z.enum(["completed", "interrupted", "failed", "unknown"])),
  turnId: id.optional(),
  unreadTurnId: id.optional(),
  unread: z.boolean().default(false),
})
export type LiveSummary = z.infer<typeof liveSummarySchema>
const index = z.int().nonnegative()
const cursor = { generation: id, seq: index }
const target = targetSchema
const prediction = z.strictObject({ target, sourceTurnId: id, text: id })
const choiceChange = z.strictObject({ type: z.literal("choice"), target, choice: choiceSchema, fallback: z.boolean().optional() })
const cueSchema = z.strictObject({
  id: z.uuid(), kind: z.enum(["done", "attention", "worker"]), target: target.nullable(), alias: id.nullable(),
}).refine(value => value.target ? !!value.alias : value.alias === null && value.kind === "attention")
export type Cue = z.infer<typeof cueSchema>
export const changeSchema = z.discriminatedUnion("type", [
  ...requestEventSchema.options,
  z.strictObject({ type: z.literal("cue"), value: cueSchema }),
  z.strictObject({ type: z.literal("activity"), value: activitySchema }),
  z.strictObject({ type: z.literal("usage"), value: usageView }),
  z.strictObject({ type: z.literal("noticeDismissed"), id: z.uuid() }),
  z.strictObject({ type: z.literal("name"), value: nameState }),
  z.strictObject({ type: z.literal("resyncNames") }),
  z.strictObject({ type: z.literal("reviewer"), target, value: reviewerState }),
  z.strictObject({ type: z.literal("preferences"), value: ownerSettingsSchema }),
  choiceChange,
  prediction.extend({ type: z.literal("prediction") }),
  z.strictObject({ type: z.literal("runtime"), runtime: runtimeSchema, titlesAvailable: z.boolean().optional() }),
  z.strictObject({ type: z.literal("projects"), projects: z.array(projectSchema) }),
  z.strictObject({ type: z.literal("read"), target, turnId: id }),
  z.strictObject({ type: z.literal("turn"), target, turn: liveTurnSchema, updatedAt: z.int() }),
  z.strictObject({ type: z.literal("item"), target, turnId: id, item: itemSchema }),
  z.strictObject({ type: z.literal("delta"), target, turnId: id, itemId: id, kind: id,
    field: z.enum(["text", "output"]), offset: index, delta: z.string() }),
])
export type Change = z.infer<typeof changeSchema>
export const envelopeSchema = z.strictObject({ ...cursor, change: changeSchema })
export type Envelope = z.infer<typeof envelopeSchema>
export const snapshotSchema = z.strictObject({
  preferences: ownerSettingsSchema.optional(),
  titlesAvailable: z.boolean().default(false),
  activity: z.array(activitySchema).default([]),
  usage: usageView.optional(),
  reviewer: reviewerState.optional(),
  selectedName: nameState.optional(),
  selectedAlias: id.optional(),
  unresolved: z.array(receiptSchema).optional(),
  choiceChange: choiceChange.optional(), prediction: prediction.optional(),
  ...cursor, target: target.nullable(), projects: z.array(projectSchema), summaries: z.array(liveSummarySchema),
  unread: z.array(readSchema),
  next: z.record(id, z.string().nullable()), turns: pageSchema(liveTurnSchema),
  partials: z.array(target.extend({ turn: liveTurnSchema })), pending: z.array(pendingSchema),
  notices: z.array(noticeSchema).max(64), runtime: runtimeSchema, warning: z.string().nullable(),
})
type ParsedSnapshot = z.infer<typeof snapshotSchema>
export type Snapshot = Omit<ParsedSnapshot, "activity" | "titlesAvailable"> & Partial<Pick<ParsedSnapshot, "activity" | "titlesAvailable">>

export function sameTarget(a: Target | null, b: Target) {
  return a?.threadId === b.threadId && a.projectId === b.projectId
}

// Read markers cover all registered threads, independently of native page boundaries.
export function unreadTurnId(snapshot: Snapshot, target: Target) {
  return snapshot.unread.find(marker => sameTarget(marker, target))?.turnId
}

export function siblingWarning(summaries: LiveSummary[], selected: Target | null) {
  if (selected && summaries.some(s => s.projectId === selected.projectId && s.threadId !== selected.threadId &&
    (s.state === "active" || s.state === "waiting"))) return "Another chat is working in this directory."
  return null
}

function putItem(items: Item[], next: Item) {
  let pos = items.findIndex(i => i.id === next.id || (next.clientId && i.clientId === next.clientId))
  // The accepted first input uses the operation ID until Codex provides the
  // real item. Older servers may omit clientId on that first user message.
  if (next.type === "userMessage") {
    const first = items.findIndex(i => i.type === "userMessage")
    if (first >= 0 && next.id === next.clientId) return items
    if (first >= 0 && items[first].id === items[first].clientId) pos = first
  }
  if (pos < 0) return [...items, next]
  const old = items[pos]
  // Live placeholders must not overwrite inline images already hydrated by HTTP.
  if (old.images && next.images) next = { ...next, images: next.images.map((url, i) => url ?? old.images![i] ?? null) }
  // A native read or completion can already include some or all of a streamed prefix.
  const text = next.type !== "fileChange" && old.text.startsWith(next.text) ? old.text : next.text
  const output = old.output?.startsWith(next.output ?? "") ? old.output : next.output
  return items.with(pos, { ...old, ...next, text, ...(output !== undefined && { output }) })
}

export function overlayTurn(items: LiveTurn[], next: LiveTurn) {
  const pos = items.findIndex(t => t.id === next.id)
  if (pos < 0) return [next, ...items]
  const previous = items[pos]
  if (previous.state !== "inProgress" && previous.state !== "unknown" &&
    (next.state === "unknown" || next.state === "inProgress")) return items
  return items.with(pos, { ...previous, ...next, items: next.items.reduce(putItem, previous.items) })
}

type Progress = Extract<Change, { type: "turn" | "item" | "delta" }>
function updateTurn(previous: LiveTurn | undefined, change: Progress): LiveTurn {
  if (change.type === "turn") return previous ? overlayTurn([previous], change.turn)[0] : change.turn
  const turn = previous ?? { id: change.turnId, state: "inProgress", items: [] }
  if (change.type === "item") return { ...turn, items: putItem(turn.items, change.item) }
  const { itemId, kind, field, offset, delta } = change
  const item = turn.items.find(i => i.id === itemId) ?? { id: itemId, type: kind, text: "" }
  const value = item[field] ?? ""
  // UTF-16 offsets match String.length on both sides. Skip the portion covered by history.
  const suffix = delta.slice(Math.max(0, value.length - offset))
  return { ...turn, items: putItem(turn.items, { ...item, [field]: value + suffix }) }
}

function applyChange(state: Snapshot, change: Change): Snapshot {
  switch (change.type) {
    case "activity": {
      const activity = (state.activity ?? []).filter(entry => !sameTarget(entry.target, change.value.target))
      if (change.value.agents.length) activity.push(change.value)
      return { ...state, activity }
    }
    case "preferences": {
      const current = state.preferences
      const next = change.value
      return { ...state, preferences: {
        reviewer: current && current.reviewer.revision >= next.reviewer.revision ? current.reviewer : next.reviewer,
        predictions: current && current.predictions.revision >= next.predictions.revision ? current.predictions : next.predictions,
        naming: current && current.naming.revision >= next.naming.revision ? current.naming : next.naming,
      } }
    }
    case "usage": {
      const current = state.usage
      return current && (current.epoch > change.value.epoch ||
        (current.epoch === change.value.epoch && current.sequence >= change.value.sequence))
        ? state : { ...state, usage: change.value }
    }
    case "cue":
    case "resyncNames": return state
    case "name":
      return { ...state, selectedName: sameTarget(state.target, change.value) ? change.value : state.selectedName,
        summaries: state.summaries.map(row => sameTarget(row, change.value) ? { ...row, title: change.value.title } : row) }
    case "reviewer":
      return sameTarget(state.target, change.target) && (state.reviewer?.revision ?? 0) <= change.value.revision
        ? { ...state, reviewer: change.value } : state
    case "choice":
      return sameTarget(state.target, change.target) ? { ...state, choiceChange: change } : state
    case "prediction": {
      const { target, sourceTurnId, text } = change
      const latest = state.turns.items[0]
      return sameTarget(state.target, target) && latest?.id === sourceTurnId && latest.state === "completed" && text.trim()
        ? { ...state, prediction: { target, sourceTurnId, text } } : state
    }
    case "runtime":
      if (change.runtime.generation === state.runtime.generation && change.runtime.message === state.runtime.message) {
        return { ...state, titlesAvailable: change.titlesAvailable ?? false }
      }
      return { ...state, runtime: change.runtime, titlesAvailable: change.titlesAvailable ?? false, selectedAlias: undefined,
        ...(change.runtime.generation !== state.runtime.generation ? { activity: [], pending: [] } : {}),
        usage: undefined, reviewer: undefined, selectedName: undefined, prediction: undefined }
    case "projects": {
      const registered = (t: Target) => change.projects.some(p => p.id === t.projectId)
      const accessible = (t: Target) => change.projects.some(p => p.id === t.projectId && p.available)
      const selected = !state.target || registered(state.target)
      return { ...state, projects: change.projects, summaries: state.summaries.filter(registered),
        activity: state.activity?.filter(group => accessible(group.target)),
        pending: state.pending.filter(p => !p.source || accessible(p)),
        unread: state.unread.filter(registered),
        partials: state.partials.filter(registered), notices: state.notices.filter(n => !n.target || registered(n.target)),
        reviewer: selected ? state.reviewer : undefined, selectedName: selected ? state.selectedName : undefined, target: selected ? state.target : null, turns: selected ? state.turns : { items: [], next: null } }
    }
    case "unsupported":
      return { ...state, notices: appendNotice(state.notices, change.notice, change.summaryId) }
    case "noticeDismissed":
      return { ...state, notices: state.notices.map(n => n.id === change.id ? { ...n, dismissed: true } : n) }
    case "pending":
    case "suspended":
    case "resolved": {
      const key = change.type === "pending" ? change.pending : change.key
      // A replacement may rotate the browser token while the native callback stays open.
      const pending = state.pending.slice()
      if (change.type === "pending") {
        const index = pending.findIndex(p => p.generation === key.generation && p.requestId === key.requestId)
        if (index < 0) pending.push(change.pending)
        else pending[index] = change.pending
      } else {
        const index = pending.findIndex(p => p.token === key.token)
        if (index >= 0) pending.splice(index, 1)
      }
      const waiting = pending.some(p => sameTarget(p, key))
      return { ...state, pending, summaries: state.summaries.map(s => sameTarget(s, key) &&
        (s.state === "active" || s.state === "waiting") ? { ...s, state: waiting ? "waiting" : "active" } : s) }
    }
    case "read":
      return { ...state,
        unread: state.unread.filter(m => !sameTarget(m, change.target) || m.turnId !== change.turnId),
        summaries: state.summaries.map(s => sameTarget(s, change.target) && s.unreadTurnId === change.turnId
          ? { ...s, unreadTurnId: undefined, unread: false } : s) }
  }
  const { target } = change
  const id = change.type === "turn" ? change.turn.id : change.turnId
  const partial = state.partials.find(p => sameTarget(p, target) && p.turn.id === id)
  const turn = updateTurn(partial?.turn, change)
  const active = turn.state === "inProgress"
  const previous = state.summaries.find(s => sameTarget(s, target))
  const waiting = state.pending.some(p => sameTarget(p, target))
  const completed = turn.state === "completed" && (previous?.turnId !== turn.id || previous.state !== "completed")
  const unread = completed
    ? [...state.unread.filter(m => !sameTarget(m, target)), { ...target, turnId: turn.id }]
    : state.unread
  const marker = completed ? turn.id : previous ? previous.unreadTurnId : unreadTurnId(state, target)
  const summary: LiveSummary = {
    ...target, title: previous?.title || (state.selectedName && sameTarget(state.selectedName, target) && state.selectedName.title) || turn.items.find(i => i.type === "userMessage")?.text.slice(0, 100) || "",
    updatedAt: change.type === "turn" ? change.updatedAt : previous?.updatedAt ?? 0,
    turnId: turn.id, state: turn.state === "inProgress" ? (waiting ? "waiting" : "active") : turn.state,
    unreadTurnId: marker, unread: !!marker,
  }
  const partials = state.partials.filter(p => !sameTarget(p, target))
  partials.push({ ...target, turn })
  // Keep the latest output during the handoff to durable history, never evict active work.
  if (!active && partials.filter(p => p.turn.state !== "inProgress").length > 16) {
    partials.splice(partials.findIndex(p => p.turn.state !== "inProgress"), 1)
  }
  const turns = sameTarget(state.target, target)
    ? { ...state.turns, items: overlayTurn(state.turns.items, turn) } : state.turns
  const prediction = turns === state.turns ? state.prediction : undefined
  return { ...state, prediction, unread, summaries: [summary, ...state.summaries.filter(s => !sameTarget(s, target))], partials, turns }
}

// The caller checks generation and sequence continuity before applying a frame.
export function applyEnvelope(state: Snapshot, { change, generation, seq }: Envelope): Snapshot {
  const next = applyChange(state, change)
  return { ...next, generation, seq, warning: siblingWarning(next.summaries, next.target) }
}
