import { resolve } from "node:path"
import type { DatabaseSync } from "node:sqlite"
import fastifyStatic from "@fastify/static"
import Fastify, { type FastifyInstance } from "fastify"
import { installAuth } from "./auth.js"
import { Runtime } from "./codex/transport.js"
import type { Config } from "./config.js"
import { installProjects } from "./projects.js"
import { installHistory } from "./routes.js"

declare module "fastify" {
  interface FastifyInstance {
    runtime: Runtime
  }
}

export function buildApp(config: Config, db: DatabaseSync, options: {
  busy?: (id: string) => boolean
  runtime?: boolean
  verifiedPredictions?: boolean
} = {}): FastifyInstance {
  const app = Fastify()
  installAuth(app, db, config)
  installProjects(app, db, id => app.turns.busy(id) || !!options.busy?.(id))
  const runtime = new Runtime(config)
  app.decorate("runtime", runtime)
  installHistory(app, db, config.origin, options.verifiedPredictions)
  app.addHook("onClose", () => runtime.close())
  if (options.runtime) {
    app.addHook("onReady", async () => { void runtime.retry() })
    app.get("/api/runtime", async () => runtime.status)
    app.post("/api/runtime/retry", async (_request, reply) => {
      await runtime.retry()
      if (!runtime.current) reply.code(503)
      return runtime.status
    })
  }
  app.get("/ready", async (_request, reply) => {
    if (!db.isOpen) reply.code(503)
    return { ready: db.isOpen }
  })
  app.register(fastifyStatic, { root: resolve(import.meta.dirname, "../../dist/web") })
  return app
}
