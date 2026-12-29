import { samplingAvailable } from "./codex/sampling.js"
import { createPreferences } from "./preferences.js"
import { preferenceEditSchema } from "../shared/preferences.js"
import { agentStopSchema } from "../shared/agents.js"
import { createAgents } from "./codex/agents.js"
import { previewRequest } from "../shared/preview.js"
import { openPreview } from "./previews.js"
import { PreviewError } from "./preview-file.js"
import { readInstalled } from "./codex/plugins.js"
import { webVersion } from "./version.js"
import { usageRequest } from "../shared/usage.js"
import { preferenceSchema } from "../shared/reviewer.js"
import { targetSchema } from "../shared/api.js"
import type { DatabaseSync } from "node:sqlite"
import { createNames } from "./codex/names.js"
import { createTitles } from "./codex/titles.js"
import { cancelTitleInput, suggestTitleInput, suggestPromptInput, renameInput } from "../shared/names.js"
import { createOperations } from "./operations.js"
import { answerSchema, readSchema, snapshotQuerySchema } from "../shared/events.js"
import { dismissSchema } from "../shared/notices.js"
import { createLive } from "./live.js"
import { createRequests } from "./codex/requests.js"
import { assistanceModels, createTurns } from "./codex/turns.js"
import multipart from "@fastify/multipart"
import type { FastifyInstance, FastifyRequest } from "fastify"
import { decodeImages, fieldBytes, ImageError, multipartLimits } from "./images.js"
import {
  historyQuerySchema, modelQuerySchema, operationIdSchema, setChoiceSchema, stopSchema, threadSearchSchema,
  sendFieldsSchema, imageBytes, imageLimit, type Send,
} from "../shared/api.js"
import { createHistory, HistoryError } from "./codex/history.js"

declare module "fastify" {
  interface FastifyInstance {
    titles: ReturnType<typeof createTitles>
    names: ReturnType<typeof createNames>
    preferences: ReturnType<typeof createPreferences>
    agents: ReturnType<typeof createAgents>
    live: ReturnType<typeof createLive>
    requests: ReturnType<typeof createRequests>
    turns: ReturnType<typeof createTurns>
    history: ReturnType<typeof createHistory>
  }
}

async function submission(request: FastifyRequest): Promise<Send> {
  const invalid = () => new HistoryError(400, "Invalid submission")
  if (!request.isMultipart()) {
    const input = sendFieldsSchema.safeParse(request.body)
    if (!input.success) throw invalid()
    return input.data
  }
  // Multipart streams bypass Fastify's JSON body limit. Allow a bounded amount
  // of framing in addition to the files and the one JSON metadata field.
  const length = Number(request.headers["content-length"])
  if (!Number.isSafeInteger(length)) throw invalid()
  if (length > imageLimit * imageBytes + fieldBytes + 65536) throw new ImageError(413)
  let fields: unknown
  async function* uploads() {
    for await (const part of request.parts()) {
      if (part.type === "file") {
        if (part.fieldname !== "image") throw invalid()
        yield part
      } else {
        if (part.valueTruncated) throw new ImageError(413)
        if (part.fieldname !== "send" || typeof part.value !== "string") throw invalid()
        if (Buffer.byteLength(part.value) > fieldBytes) throw new ImageError(413)
        fields = JSON.parse(part.value)
      }
    }
  }
  try {
    const images = await decodeImages(uploads())
    const input = sendFieldsSchema.safeParse(fields)
    if (!input.success || !images.length) throw invalid()
    return { ...input.data, images }
  } catch (error) {
    if (error instanceof ImageError) throw error
    if (error instanceof Error && "statusCode" in error && error.statusCode === 413) {
      throw new ImageError(413)
    }
    throw invalid()
  }
}

export function installHistory(app: FastifyInstance, db: DatabaseSync, origin: string, verifiedPredictions = false) {
  const history = createHistory(() => app.runtime.current, app.projects.requireRegistration)
  app.decorate("history", history)
  app.decorate("preferences", createPreferences(db, () => samplingAvailable(app.runtime.current)))
  // Observe terminal frames while the submission still owns its target.
  app.decorate("live", createLive(app, db, origin))
  app.decorate("agents", createAgents(app))
  app.runtime.onFrame((frame, rpc) => app.agents.observe(rpc, frame))
  const names = createNames(app)
  app.decorate("names", names)
  app.decorate("titles", createTitles(app))
  const operations = createOperations(db)
  const turns = createTurns(app, operations, db, verifiedPredictions)
  app.decorate("turns", turns)
  app.decorate("requests", createRequests(app))
  app.requests.subscribe(app.live.publish)
  app.register(async routes => {
    routes.setErrorHandler((error, _request, reply) => {
      if (error instanceof ImageError) {
        return reply.code(error.statusCode).send({ code: "image", message: error.message, retryable: false })
      }
      if (error instanceof HistoryError) {
        return reply.code(error.statusCode).send({ code: "history", message: error.message, retryable: error.retryable })
      }
      if (error instanceof Error && "statusCode" in error && (error.statusCode === 404 || error.statusCode === 409)) {
        return reply.code(error.statusCode).send({ code: "project", message: error.message, retryable: false })
      }
      throw error
    })
    routes.post("/api/previews/open", async (request, reply) => {
      reply.header("X-Content-Type-Options", "nosniff").header("Referrer-Policy", "no-referrer")
      const input = previewRequest.safeParse(request.body)
      if (!input.success) return reply.code(400).send({ code: "invalid" })
      const valid = () => app.auth.valid(request.session!.id)
      try {
        return await openPreview(app, input.data, valid)
      } catch (error) {
        if (!valid()) return reply.code(401).send({ code: "session" })
        const code = error instanceof PreviewError ? error.code : "unavailable"
        return reply.code(code === "unavailable" ? 404 : 409).send({ code })
      }
    })
    routes.get("/api/about", async () => ({ webVersion, cliVersion: app.runtime.current?.cliVersion ?? null }))
    routes.post("/api/plugins/installed", async request => {
      if (request.body !== undefined && (request.body === null || typeof request.body !== "object" ||
        Array.isArray(request.body) || Object.keys(request.body).length)) throw new HistoryError(400, "Invalid plugin request")
      const rpc = app.runtime.current
      if (!rpc) return { status: "unavailable", rows: [] }
      const epoch = app.live.usage.current().epoch
      const result = await readInstalled(rpc, epoch)
      if (!app.auth.valid(request.session!.id)) throw new HistoryError(401, "Session expired")
      if (rpc !== app.runtime.current || epoch !== app.live.usage.current().epoch) return { status: "failed", rows: [] }
      return result
    })
    routes.post("/api/usage", async request => {
      const input = usageRequest.safeParse(request.body)
      if (!input.success) throw new HistoryError(400, "Invalid usage request")
      const value = await app.live.usage.read(input.data.reason)
      if (!app.auth.valid(request.session!.id)) throw new HistoryError(401, "Session expired")
      return value
    })
    async function availableModels() {
      const rpc = app.runtime.current
      if (!rpc?.sample) throw new HistoryError(409, "Conversation assistance is unavailable.")
      const sample = rpc.sample
      const result = await assistanceModels(rpc)
      if (rpc !== app.runtime.current || sample !== rpc.sample) throw new HistoryError(409, "Codex changed. Refresh and retry.")
      return result
    }
    routes.get("/api/assistance/models", availableModels)
    routes.post("/api/preferences", async request => {
      const input = preferenceEditSchema.safeParse(request.body)
      if (!input.success) throw new HistoryError(400, "Invalid preference edit")
      if (!app.auth.valid(request.session!.id)) throw new HistoryError(401, "Session expired")
      if (input.data.key !== "reviewer" && (input.data.enabled || input.data.model !== undefined)) {
        if (!samplingAvailable(app.runtime.current)) throw new HistoryError(409, "Conversation assistance is unavailable.")
        const { model = app.preferences.get()[input.data.key].model } = input.data
        if (model && !(await availableModels()).models.some(row => row.model === model)) {
          throw new HistoryError(400, "Model unavailable. Refresh and choose again.")
        }
        if (!app.auth.valid(request.session!.id)) throw new HistoryError(401, "Session expired")
      }
      const value = app.preferences.set(input.data)
      if (input.data.key !== "reviewer") app.titles.revokeAll(input.data.key)
      app.live.publish({ type: "preferences", value })
      return value
    })
    routes.post("/api/reviewer/read", async request => {
      const input = targetSchema.safeParse(request.body)
      if (!input.success) throw new HistoryError(400, "Invalid conversation")
      return turns.setReviewer(input.data, null, () => app.auth.valid(request.session!.id))
    })
    routes.post("/api/reviewer", async request => {
      const input = targetSchema.extend(preferenceSchema.shape).safeParse(request.body)
      if (!input.success) throw new HistoryError(400, "Invalid reviewer choice")
      const { projectId, threadId, ...preference } = input.data
      return turns.setReviewer({ projectId, threadId }, preference, () => app.auth.valid(request.session!.id))
    })
    routes.post("/api/threads/suggest-title", async request => {
      const input = suggestTitleInput.safeParse(request.body)
      if (!input.success) throw new HistoryError(400, "Invalid title request")
      const { expectedName, requestId, ...target } = input.data
      const session = request.session!.id
      const valid = () => app.auth.valid(session)
      const result = await app.titles.suggest(target, expectedName, requestId, valid, session)
      if (!valid()) throw new HistoryError(401, "Session expired")
      return result
    })
    routes.post("/api/threads/suggest-prompt", async request => {
      const input = suggestPromptInput.safeParse(request.body)
      if (!input.success) throw new HistoryError(400, "Invalid prediction request")
      const { expectedName, requestId, sourceTurnId, revision, ...target } = input.data
      const session = request.session!.id
      const valid = () => app.auth.valid(session)
      const result = await app.titles.predict(target, expectedName, requestId, valid, session, { sourceTurnId, revision })
      if (!valid()) throw new HistoryError(401, "Session expired")
      return result
    })
    routes.post("/api/threads/cancel-title", async (request, reply) => {
      const input = cancelTitleInput.safeParse(request.body)
      if (!input.success) throw new HistoryError(400, "Invalid title request")
      const { requestId, ...target } = input.data
      app.titles.cancel(target, requestId, request.session!.id)
      return reply.code(204).send()
    })
    routes.post("/api/threads/rename", async request => {
      const input = renameInput.safeParse(request.body)
      if (!input.success) throw new HistoryError(400, "Enter a conversation title.")
      const valid = () => app.auth.valid(request.session!.id)
      const result = await names.save(input.data, valid)
      if (!valid()) throw new HistoryError(401, "Session expired")
      return result
    })
    routes.get("/api/models", async request => {
      const input = modelQuerySchema.safeParse(request.query)
      if (!input.success) throw new HistoryError(400, "Invalid model request")
      const { projectId, threadId } = input.data
      return turns.choices(projectId ? { projectId, threadId } : undefined)
    })
    routes.put("/api/choice", async request => {
      const input = setChoiceSchema.safeParse(request.body)
      if (!input.success) throw new HistoryError(400, "Invalid choice")
      const { choice, ...target } = input.data
      return turns.choose(target, choice)
    })
    routes.get("/api/snapshot", async request => {
      const input = snapshotQuerySchema.safeParse(request.query)
      if (!input.success) throw new HistoryError(400, "Invalid snapshot request")
      const snapshot = await app.live.snapshot(input.data.threadId ? { projectId: input.data.projectId, threadId: input.data.threadId } : undefined)
      return { ...snapshot, unresolved: operations.unresolved() }
    })
    routes.post("/api/read", async (request, reply) => {
      const input = readSchema.safeParse(request.body)
      if (!input.success) throw new HistoryError(400, "Invalid read marker")
      const { turnId, ...target } = input.data
      await app.projects.requireProject(target.projectId)
      app.live.read(target, turnId)
      return reply.code(204).send()
    })
    routes.post("/api/notices/dismiss", async (request, reply) => {
      const input = dismissSchema.safeParse(request.body)
      if (!input.success) throw new HistoryError(400, "Invalid warning dismissal")
      app.live.dismiss(input.data)
      return reply.code(204).send()
    })
    routes.post("/api/answers", async request => {
      const input = answerSchema.safeParse(request.body)
      if (!input.success) throw new HistoryError(400, "Invalid answer")
      const { key, decision, agentToken } = input.data
      await app.requests.answer(key, decision, () => app.auth.valid(request.session!.id), agentToken)
      return { ok: true }
    })
    routes.register(async uploads => {
      await uploads.register(multipart, { limits: multipartLimits })
      uploads.post("/api/turns", { bodyLimit: fieldBytes }, async request => {
        const input = await submission(request)
        if (!app.auth.valid(request.session!.id)) throw new HistoryError(401, "Sign in required")
        return turns.submit(input, () => app.auth.valid(request.session!.id))
      })
    })
    routes.get<{ Params: { id: string } }>("/api/operations/:id", async request => {
      const id = operationIdSchema.safeParse(request.params.id)
      if (!id.success) throw new HistoryError(400, "Invalid operation ID")
      return turns.lookup(id.data)
    })
    routes.post("/api/agents/stop", async (request, reply) => {
      const input = agentStopSchema.safeParse(request.body)
      if (!input.success) throw new HistoryError(400, "Invalid agent stop")
      await app.agents.stopAgent(input.data, () => app.auth.valid(request.session!.id))
      return reply.code(204).send()
    })
    routes.post("/api/stop", async (request, reply) => {
      const input = stopSchema.safeParse(request.body)
      if (!input.success) throw new HistoryError(400, "Invalid stop request")
      await turns.stop(input.data, input.data.turnId)
      return reply.code(204).send()
    })
    routes.post<{ Params: { id: string } }>("/api/projects/:id/threads/search", async request => {
      const input = threadSearchSchema.safeParse(request.body)
      if (!input.success) throw new HistoryError(400, "Invalid thread search")
      return history.list(request.params.id, input.data.q, input.data.cursor)
    })
    routes.get<{ Params: { id: string; tid: string } }>("/api/projects/:id/threads/:tid", async request => {
      const input = historyQuerySchema.safeParse(request.query)
      if (!input.success) throw new HistoryError(400, "Invalid history request")
      const { id, tid } = request.params
      return history.read({ projectId: id, threadId: tid }, input.data.cursor)
    })
  })
}
