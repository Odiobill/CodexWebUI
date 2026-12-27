import { resolve } from "node:path"
import type { DatabaseSync } from "node:sqlite"
import fastifyStatic from "@fastify/static"
import Fastify, { type FastifyInstance } from "fastify"
import type { Config } from "./config.js"

export function buildApp(config: Config, db: DatabaseSync): FastifyInstance {
  const app = Fastify()
  app.get("/ready", async (_request, reply) => {
    if (!db.isOpen) reply.code(503)
    return { ready: db.isOpen }
  })
  app.register(fastifyStatic, { root: resolve(import.meta.dirname, "../../dist/web") })
  return app
}
