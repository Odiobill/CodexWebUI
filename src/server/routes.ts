import type { FastifyInstance } from "fastify"
import { historyQuerySchema, threadSearchSchema } from "../shared/api.js"
import { createHistory, HistoryError } from "./codex/history.js"

declare module "fastify" {
  interface FastifyInstance {
    history: ReturnType<typeof createHistory>
  }
}

export function installHistory(app: FastifyInstance) {
  const history = createHistory(() => app.runtime.current, app.projects.requireRegistration)
  app.decorate("history", history)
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
