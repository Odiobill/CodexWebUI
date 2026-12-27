import type { DatabaseSync } from "node:sqlite"
import { createOperations } from "./operations.js"
import { answerSchema } from "../shared/events.js"
import { createRequests } from "./codex/requests.js"
import { createTurns } from "./codex/turns.js"
import type { FastifyInstance } from "fastify"
import { historyQuerySchema, operationIdSchema, stopSchema, threadSearchSchema, type Send } from "../shared/api.js"
import { createHistory, HistoryError } from "./codex/history.js"

declare module "fastify" {
  interface FastifyInstance {
    requests: ReturnType<typeof createRequests>
    turns: ReturnType<typeof createTurns>
    history: ReturnType<typeof createHistory>
  }
}

export function installHistory(app: FastifyInstance, db: DatabaseSync) {
  const history = createHistory(() => app.runtime.current, app.projects.requireRegistration)
  app.decorate("history", history)
  const turns = createTurns(app, createOperations(db))
  app.decorate("turns", turns)
  app.decorate("requests", createRequests(app))
  app.register(async routes => {
    routes.setErrorHandler((error, _request, reply) => {
      if (error instanceof HistoryError) {
        return reply.code(error.statusCode).send({ code: "history", message: error.message, retryable: error.retryable })
      }
      if (error instanceof Error && "statusCode" in error && (error.statusCode === 404 || error.statusCode === 409)) {
        return reply.code(error.statusCode).send({ code: "project", message: error.message, retryable: false })
      }
      throw error
    })
    routes.post("/api/answers", async request => {
      const input = answerSchema.safeParse(request.body)
      if (!input.success) throw new HistoryError(400, "Invalid answer")
      app.requests.answer(input.data.key, input.data.decision)
      return { ok: true }
    })
    routes.post<{ Body: Send }>("/api/turns", { bodyLimit: 256 * 1024 }, async request => turns.submit(request.body))
    routes.get<{ Params: { id: string } }>("/api/operations/:id", async request => {
      const id = operationIdSchema.safeParse(request.params.id)
      if (!id.success) throw new HistoryError(400, "Invalid operation ID")
      return turns.lookup(id.data)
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
