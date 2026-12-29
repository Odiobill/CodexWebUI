import { createReviewers } from "../reviewers.js"
import { observedReviewer, checkReviewerIntent, settingsUpdate, type Observation } from "./reviewer.js"
import type { Preference, ReviewerState } from "../../shared/reviewer.js"
import type { DatabaseSync } from "node:sqlite"
import type { FastifyInstance } from "fastify"
import { z } from "zod"
import { imageBytes, imageLimit, sendSchema, type Choice, type ModelOptions, type Receipt, type Send, type Target } from "../../shared/api.js"
import type { createOperations } from "../operations.js"
import { HistoryError } from "./history.js"
import { createPredictions } from "./predictions.js"
import type { Rpc } from "./transport.js"

const id = z.string().min(1)
const started = z.object({ approvalsReviewer: z.unknown().optional(), thread: z.object({ id, cwd: z.string() }) })
const newConversation = z.object({
  source: z.literal("appServer"), parentThreadId: z.null().optional(), ephemeral: z.literal(false),
  name: z.null(), archived: z.literal(false).optional(),
})
const turn = z.object({ id, status: z.string().optional() })
const turnEvent = z.object({ threadId: id, turn })
type Start = { startId: string; confirmedTurnId?: string }
type Work = Target & {
  observation?: Observation; rpc: Rpc; imageSize: number; turnId?: string; approval?: Start
  completed?: Map<string, z.infer<typeof turn>>
}

const config = z.object({ config: z.object({
  approvals_reviewer: z.unknown().optional(), model: id.nullish(), model_reasoning_effort: id.nullish(), model_provider: id.nullish(),
}) })
const modelPage = z.object({
  data: z.array(z.object({
    model: id, displayName: z.string().optional(), isDefault: z.boolean().optional(), hidden: z.boolean().optional(),
    defaultReasoningEffort: id, supportedReasoningEfforts: z.array(z.object({ reasoningEffort: id })),
  })),
  nextCursor: id.nullish(),
})

type NativeSettings = { approvalsReviewer?: unknown; model?: string | null; reasoningEffort?: string | null }

export function assistanceModels(rpc: Rpc) {
  return catalog(rpc, { model_provider: "openai" })
}

async function catalog(rpc: Rpc, source?: string | { model_provider: "openai" }, thread?: NativeSettings, saved?: Choice): Promise<ModelOptions> {
  const models: ModelOptions["models"] = []
  let preferred: string | undefined
  let cursor: string | null = null
  const seen = new Set<string>()
  try {
    const settings: z.infer<typeof config>["config"] = typeof source === "object" ? source
      : config.parse(await rpc.call("config/read", { cwd: source, includeLayers: false })).config
    do {
      const page = modelPage.parse(await rpc.call("model/list", { cursor, modelProvider: settings.model_provider }))
      for (const row of page.data) {
        if (row.hidden) continue
        const efforts = row.supportedReasoningEfforts.map(e => e.reasoningEffort)
        if (!efforts.length) continue
        if (row.isDefault) preferred = row.model
        models.push({ model: row.model, name: row.displayName || row.model, efforts,
          defaultEffort: efforts.includes(row.defaultReasoningEffort) ? row.defaultReasoningEffort : efforts[0] })
      }
      cursor = page.nextCursor ?? null
      if (cursor && seen.has(cursor)) throw new Error()
      if (cursor) seen.add(cursor)
    } while (cursor)
    if (!models.length) throw new Error()
    const find = (model?: string | null) => models.find(m => m.model === model)
    const model = find(saved?.model) ?? find(thread?.model) ?? find(settings.model) ?? find(preferred) ?? models[0]
    const threadEffort = !thread?.model || thread.model === model.model ? thread?.reasoningEffort : null
    const defaultEffort = !settings.model || settings.model === model.model ? settings.model_reasoning_effort : null
    const effort = [saved?.model === model.model ? saved.effort : null, threadEffort, defaultEffort]
      .find((e): e is string => !!e && model.efforts.includes(e)) ?? model.defaultEffort
    const requested = saved ?? { model: thread?.model ?? settings.model, effort: thread?.reasoningEffort ?? defaultEffort }
    const fallback = (!!requested.model && requested.model !== model.model) || (!!requested.effort && requested.effort !== effort)
    const routing = observedReviewer(settings.approvals_reviewer)
    return { models, ...(!thread && settings.approvals_reviewer != null && {
      defaultReviewer: routing.observed, unsupportedReviewer: routing.availability === "unsupported",
    }), effective: { model: model.model, effort }, fallback }
  } catch {
    throw new HistoryError(503, "Model list unavailable. Try again shortly.", true)
  }
}

function validate(options: ModelOptions, choice: Choice) {
  if (!options.models.some(m => m.model === choice.model && m.efforts.includes(choice.effort))) {
    throw new HistoryError(400, "Model or reasoning effort unavailable. Refresh and choose again.")
  }
}

function stale() {
  return new HistoryError(409, "Turn changed. Refresh the conversation.")
}

export function createTurns(app: FastifyInstance, operations: ReturnType<typeof createOperations>, db: DatabaseSync,
  verifiedPredictions = false) {
  const predictions = createPredictions(app, verifiedPredictions)
  const stored = db.prepare("SELECT model, effort FROM choices WHERE projectId=? AND threadId=?")
  const upsert = db.prepare(`INSERT INTO choices VALUES (?, ?, ?, ?)
    ON CONFLICT(projectId, threadId) DO UPDATE SET model=excluded.model, effort=excluded.effort`)
  const work = new Map<string, Work>()
  const preferences = createReviewers(db)
  // Negative capability survives unsubscribe, but never a changed runtime or directory.
  const identity = db.prepare("SELECT device,inode,path,source FROM projects WHERE id=?")
  const blocked = new Map<string, { rpc: Rpc; reason: "unsupported" | "restricted" }>()
  const scope = (t: Target) => JSON.stringify([t.projectId, t.threadId, identity.get(t.projectId)])
  function observe(current: Work, raw: unknown) {
    const observation = current.observation = observedReviewer(raw)
    const key = scope(current)
    if (observation.availability === "unsupported") blocked.set(key, { rpc: current.rpc, reason: "unsupported" })
    if (observation.availability === "supported" && blocked.get(key)?.reason === "unsupported") blocked.delete(key)
  }
  function reviewer(target: Target): ReviewerState {
    const current = work.get(target.threadId)
    const observed = current && current.projectId === target.projectId && current.rpc === app.runtime.current
      ? current.observation : undefined
    const unavailable = blocked.get(scope(target))
    const result = { ...preferences.get(target), ...observed ?? observedReviewer(null) }
    if (unavailable && unavailable.rpc === app.runtime.current) result.availability = unavailable.reason
    return result
  }
  function announce(target: Target) {
    const value = reviewer(target)
    app.live.publish({ type: "reviewer", target: { projectId: target.projectId, threadId: target.threadId }, value })
    return value
  }
  async function setReviewer(target: Target, input: Preference | null, valid: () => boolean) {
    const rpc = app.runtime.current
    if (!rpc) throw new HistoryError(503, "Codex is offline.")
    const registration = await app.projects.requireRegistration(target.projectId)
    if (operations.retryEmpty(target)) await app.history.checkStarted(target, rpc, registration)
    else await app.history.check(target, rpc, registration)
    verify(rpc)
    if (!valid()) throw new HistoryError(401, "Session expired")
    if (!input) return reviewer(target)
    const availability = reviewer(target).availability
    if (input.choice && (availability === "unsupported" || availability === "restricted")) {
      throw new HistoryError(409, "Reviewer selection is unavailable.")
    }
    preferences.set(target, input.revision, input.choice)
    return announce(target)
  }
  const locks = new Set<string>()
  const projects = new Map<string, string>()

  function verify(rpc: Rpc) {
    if (app.runtime.current !== rpc) throw new HistoryError(503, "Codex restarted", true)
  }

  function remember(target: Target, choice: Choice) {
    upsert.run(target.projectId, target.threadId, choice.model, choice.effort)
    app.live.publish({ type: "choice", target, choice })
  }

  async function choices(target?: { projectId: string; threadId?: string }): Promise<ModelOptions> {
    const rpc = app.runtime.current
    if (!rpc) throw new HistoryError(503, "Codex is offline", true)
    const project = target && await app.projects.requireProject(target.projectId)
    const thread = target?.threadId && project
      ? await app.history.check({ projectId: project.id, threadId: target.threadId }, rpc) : undefined
    const saved = target?.threadId ? stored.get(target.projectId, target.threadId) as Choice | undefined : undefined
    const options = await catalog(rpc, project?.path, thread, saved)
    if (project) await app.projects.requireProject(project.id)
    verify(rpc)
    return options
  }

  async function choose(target: Target, choice: Choice) {
    if (locks.has(target.threadId)) throw stale()
    locks.add(target.threadId)
    try {
      const options = await choices(target)
      validate(options, choice)
      remember(target, choice)
      return { ...options, effective: choice, fallback: false }
    } finally { locks.delete(target.threadId) }
  }

  function requireActive(target: Target, turnId: string, rpc: Rpc) {
    const current = work.get(target.threadId)
    if (!current || current.rpc !== rpc || current.projectId !== target.projectId || current.turnId !== turnId) {
      throw stale()
    }
    return current
  }

  async function release(current: Work, status?: string) {
    if (work.get(current.threadId) !== current) return
    work.delete(current.threadId)
    if (current.turnId) app.agents.finishRoot(current.rpc, current.threadId, current.turnId, status)
    app.requests.release(current.rpc, current.threadId)
    if (current.rpc === app.runtime.current && current.observation) announce(current)
    if (app.runtime.current === current.rpc) {
      if (status === "completed" && current.turnId) {
        const { threadId, projectId } = current
        app.titles.completed({ threadId, projectId }, current.rpc, current.turnId)
        void predictions.predict({ threadId, projectId }, current.turnId)
      }
      // The mutation already completed. A cleanup error must never turn it into a retry.
      await app.history.release(current).catch(() => {})
    }
  }

  function invalidate(current: Work) {
    const start = current.approval
    if (!start) return
    current.approval = undefined
    app.requests.rejectStart(current.rpc, current.threadId, start.startId)
  }

  function confirm(current: Work, evidence: z.infer<typeof turn>) {
    const { approval, threadId, rpc } = current
    if (!approval || work.get(threadId) !== current || app.runtime.current !== rpc) return
    if (current.completed?.has(evidence.id) || (current.turnId && current.turnId !== evidence.id) ||
      (approval.confirmedTurnId && approval.confirmedTurnId !== evidence.id)) return invalidate(current)
    if (evidence.status !== "inProgress") {
      if (evidence.status) {
        app.requests.release(rpc, threadId, evidence.id)
        invalidate(current)
      }
      return
    }
    if (approval.confirmedTurnId) return
    approval.confirmedTurnId = evidence.id
    app.agents.root(rpc, { projectId: current.projectId, threadId }, evidence.id)
    app.requests.confirmStart(rpc, threadId, approval.startId, evidence.id)
  }

  app.runtime.onFrame((frame, rpc) => {
    if (frame.kind === "exit") {
      for (const [key, entry] of blocked) if (entry.rpc === rpc) blocked.delete(key)
      for (const [key, value] of work) if (value.rpc === rpc) work.delete(key)
      return
    }
    if (frame.kind === "notification" && rpc === app.runtime.current && frame.method === "thread/settings/updated") {
      const data = settingsUpdate.safeParse(frame.params).data
      const current = data && work.get(data.threadId)
      if (current?.rpc === rpc && data) {
        observe(current, data.threadSettings.approvalsReviewer)
        announce(current)
      }
      return
    }
    if (frame.kind !== "notification" || rpc !== app.runtime.current ||
      (frame.method !== "turn/completed" && frame.method !== "turn/started")) return
    const event = turnEvent.safeParse(frame.params)
    if (!event.success) return
    const current = work.get(event.data.threadId)
    if (!current || current.rpc !== rpc) return
    if (frame.method === "turn/started") return confirm(current, event.data.turn)
    if (!current.turnId) {
      // Until the start reply identifies the turn, a delayed prior completion
      // must not overwrite the matching terminal state.
      current.completed ??= new Map()
      current.completed.set(event.data.turn.id, event.data.turn)
      if (current.approval?.confirmedTurnId === event.data.turn.id) {
        app.requests.release(rpc, current.threadId, event.data.turn.id)
        invalidate(current)
      }
    } else if (current.turnId === event.data.turn.id) void release(current, event.data.turn.status)
  })

  async function submit(raw: Send, valid = () => true): Promise<Receipt> {
    function authorize() {
      if (!valid()) throw new HistoryError(401, "Session expired")
    }
    authorize()
    const parsed = sendSchema.safeParse(raw)
    if (!parsed.success) throw new HistoryError(400, "Invalid submission")
    const input = parsed.data
    const { projectId, opId, expectedTurnId, text, choice, images = [] } = input
    const imageSize = images.reduce((size, image) =>
      size + Buffer.byteLength(image.url.slice(image.url.indexOf(",") + 1), "base64"), 0)
    const rpc = app.runtime.current
    const previous = operations.begin(input, rpc?.generation)
    if (previous) return previous
    if (!rpc) throw new HistoryError(503, "Codex is offline", true)
    projects.set(opId, projectId)
    let threadId = input.threadId
    const naming = !threadId && text.trim() && rpc.sample ? app.preferences.get().naming : undefined
    let revision = input.reviewerRevision ?? 0
    const routingFor = (local: Preference) =>
      checkReviewerIntent(local, app.preferences.get().reviewer, input.defaultReviewerRevision)
    let initialReviewer: unknown
    let overridesNativeReviewer = false
    let locked = false
    let current: Work | undefined
    let steering: Work | undefined
    let phase = "reserved"
    let sent = false
    try {
      if (threadId) {
        if (locks.has(threadId)) throw stale()
        locks.add(threadId)
        locked = true
      }
      const project = await app.projects.requireProject(projectId)
      verify(rpc)
      if (!threadId && choice) validate(await catalog(rpc, project.path), choice)
      verify(rpc)
      authorize()
      if (!threadId) {
        routingFor({ choice: input.draftReviewer ?? null, revision: 0 })
        phase = "create"
        operations.save(opId, phase, "pending")
        sent = true
        const result = await rpc.call("thread/start", { cwd: project.path })
        const created = started.parse(result)
        const { thread } = created
        initialReviewer = created.approvalsReviewer
        threadId = thread.id
        sent = false
        operations.save(opId, phase, "pending", threadId)
        if (thread.cwd !== project.path || locks.has(threadId)) throw stale()
        if (naming?.enabled && z.object({ thread: newConversation }).safeParse(result).success) {
          app.titles.enroll({ projectId, threadId }, rpc, naming.revision)
        }
        locks.add(threadId)
        locked = true
      }
      const target = { projectId, threadId }
      const parts = text.trim() ? [{ type: "text", text }, ...images] : images
      const params = { threadId, input: parts, clientUserMessageId: opId }
      if (expectedTurnId) {
        steering = requireActive(target, expectedTurnId, rpc)
        // The entire active turn can be echoed back in a single 64 MiB Codex frame.
        if (steering.imageSize + imageSize > imageLimit * imageBytes) {
          throw new HistoryError(413, "This turn has a 40 MiB image limit. Send the image in the next turn.")
        }
        phase = "steer"
        operations.save(opId, phase, "pending", threadId, expectedTurnId)
        sent = true
        steering.imageSize += imageSize
        const response = z.object({ turnId: id }).parse(await rpc.call("turn/steer", { ...params, expectedTurnId }))
        if (response.turnId !== expectedTurnId) throw stale()
        return operations.save(opId, phase, "accepted", threadId, response.turnId)
      }
      if (work.has(threadId)) throw stale()
      if (input.threadId) routingFor(preferences.check(target, revision))
      else {
        phase = "start"
        await app.projects.requireProject(projectId)
        verify(rpc)
        authorize()
        if (input.draftReviewer) revision = preferences.set(target, 0, input.draftReviewer).revision
      }
      app.titles.invalidate(target)
      predictions.cancel(threadId)
      let native: NativeSettings | undefined
      if (input.threadId) {
        if (operations.retryEmpty(target)) {
          if (!text.trim()) throw new HistoryError(400, "Enter a message to start a conversation")
          const thread = await app.history.checkStarted(target, rpc)
          authorize()
          native = thread.status.type !== "idle" || thread.preview.trim() ? await app.history.resume(target) : thread
        } else {
          native = await app.history.resume(target, !text.trim())
        }
      }
      verify(rpc)
      current = { ...target, rpc, imageSize }
      observe(current, native?.approvalsReviewer ?? initialReviewer)
      work.set(threadId, current)
      if (current.observation?.availability !== "unknown" || revision) announce(target)
      let override = choice
      let fallback = false
      if (!choice) {
        const saved = stored.get(projectId, threadId) as Choice | undefined
        // Check configured defaults even on a new chat. Keep native behavior
        // unless a complete listing proves a setting vanished or a choice was saved.
        const listing = catalog(rpc, project.path, native, saved)
        const options = saved ? await listing : await listing.catch(() => undefined)
        fallback = !!options?.fallback
        if (saved || fallback) override = options?.effective
      } else if (input.threadId) validate(await catalog(rpc, project.path), choice)
      await app.projects.requireProject(projectId)
      verify(rpc)
      phase = "start"
      authorize()
      const routing = routingFor(preferences.check(target, revision))
      const availability = reviewer(target).availability
      overridesNativeReviewer = !!routing
      if (routing && (availability === "unsupported" || availability === "restricted")) {
        throw new HistoryError(409, "Reviewer unavailable. Check your selection.")
      }
      if (choice) remember(target, choice)
      if (fallback && override) app.live.publish({ type: "choice", target, choice: override, fallback })
      operations.save(opId, phase, "pending", threadId)
      sent = true
      current.approval = { startId: opId }
      const result = await rpc.call("turn/start", { ...params, ...override,
        ...(routing && { approvalsReviewer: routing }) })
      const response = z.object({ turn }).parse(result).turn
      current.turnId = response.id
      const completed = current.completed?.get(response.id)
      // A fast turn may finish without turn/started. Its start reply still
      // identifies the spawning web turn, even though its approvals must expire.
      if (current.approval && !current.approval.confirmedTurnId &&
        (completed || ["completed", "interrupted", "failed"].includes(response.status ?? ""))) {
        app.agents.root(rpc, target, response.id)
      }
      confirm(current, response)
      current.completed = undefined
      const receipt = operations.save(opId, phase, "accepted", threadId, response.id)
      if (!completed && app.runtime.current === rpc) {
        app.live.accepted(target, result, input)
      }
      if (completed || (response.status && response.status !== "inProgress")) {
        // Acceptance is recorded. Drop this submit's lock before the synchronous
        // handoff, and never clear a later sender's lock in finally.
        locks.delete(threadId)
        locked = false
        await release(current, completed ? completed.status : response.status)
      }
      return receipt
    } catch (error) {
      const known = error instanceof Error && (("code" in error && typeof error.code === "number") ||
        ("uncertain" in error && error.uncertain === false))
      if (sent && known && steering) steering.imageSize -= imageSize
      const state = sent && !known ? "uncertain" : "rejected"
      const receipt = operations.save(opId, phase, state, threadId, sent ? expectedTurnId : undefined)
      if (current) {
        if (sent && known && phase === "start" && error instanceof Error && "category" in error &&
          error.category === "reviewer_restricted" && overridesNativeReviewer) {
          blocked.set(scope(current), { rpc, reason: "restricted" })
        }
        invalidate(current)
        await release(current)
      }
      if (!sent) throw error
      if (known && expectedTurnId) throw stale()
      if (error instanceof Error && "code" in error && error.code === "runtime_lost" && known) {
        throw new HistoryError(503, "Codex disconnected", true)
      }
      return receipt
    } finally {
      if (locked && threadId) locks.delete(threadId)
      projects.delete(opId)
    }
  }

  async function lookup(opId: string): Promise<Receipt> {
    const row = operations.lookup(opId)
    if (!row) throw new HistoryError(404, "Unknown operation")
    if (row.state !== "uncertain" || row.settledAt !== null || !app.runtime.current) return operations.receipt(row)
    const { projectId, threadId } = row
    if (threadId) {
      const history = await app.history.read({ projectId, threadId }).catch(async error => {
        // An empty rollout can disappear from the native index on restart.
        if (!(error instanceof HistoryError) || error.statusCode !== 404) throw error
        await app.history.list(projectId, "")
        return null
      })
      const match = history?.items.find(t => t.items.some(item => item.type === "userMessage" && item.clientId === opId))
      if (match) return operations.save(opId, "reviewed", "accepted", threadId, match.id)
    } else {
      await app.history.list(projectId, "")
    }
    // Absence from the latest page never proves rejection. Keep the warning and deduplication key.
    return operations.save(opId, "reviewed", "uncertain", threadId ?? undefined, row.turnId ?? undefined)
  }

  async function stop(target: Target, turnId: string): Promise<void> {
    const { threadId } = target
    const rpc = app.runtime.current
    if (!rpc) throw new HistoryError(503, "Codex is offline", true)
    if (locks.has(threadId)) throw stale()
    locks.add(threadId)
    try {
      await app.projects.requireProject(target.projectId)
      verify(rpc)
      requireActive(target, turnId, rpc)
      try {
        await rpc.call("turn/interrupt", { threadId, turnId })
      } catch {
        verify(rpc)
        throw stale()
      }
    } finally {
      locks.delete(threadId)
    }
  }

  return {
    submit, stop, lookup, choices, choose, reviewer, setReviewer, scope,
    mutating: (threadId: string) => locks.has(threadId) || work.has(threadId) ||
      operations.unresolved().some(entry => entry.threadId === threadId),
    active: (threadId: string) => work.get(threadId)?.turnId,
    approvalStart(threadId: string): Start | undefined {
      const current = work.get(threadId)
      if (current && current.rpc === app.runtime.current) return current.approval
    },
    target(threadId: string): Target | undefined {
      const current = work.get(threadId)
      if (current) return { threadId, projectId: current.projectId }
    },
    busy: (id: string) => [...projects.values()].includes(id) || [...work.values()].some(t => t.projectId === id),
  }
}
