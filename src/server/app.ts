import { resolve } from "node:path"
import type { DatabaseSync } from "node:sqlite"
import fastifyStatic from "@fastify/static"
import Fastify, { type FastifyInstance } from "fastify"
import { installAuth } from "./auth.js"
import type { Config } from "./config.js"
import { installProjects } from "./projects.js"

export function buildApp(config: Config, db: DatabaseSync, options: { busy?: (id: string) => boolean } = {}): FastifyInstance {
  const app = Fastify()
  installAuth(app, db, config)
  installProjects(app, db, options.busy)
  app.get("/ready", async (_request, reply) => {
    if (!db.isOpen) reply.code(503)
    return { ready: db.isOpen }
  })
  app.register(fastifyStatic, { root: resolve(import.meta.dirname, "../../dist/web") })
  return app
}
