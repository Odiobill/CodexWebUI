import { buildApp } from "./app.js"
import { readConfig } from "./config.js"
import { openStore } from "./store.js"

const config = readConfig(process.env)
const db = openStore(config.stateDir)
const app = buildApp(config, db, { runtime: true })

async function shutdown() {
  try {
    await app.close()
  } finally {
    db.close()
  }
}

try {
  await app.listen({ host: config.host, port: config.port })
  process.once("SIGTERM", shutdown)
} catch (error) {
  await shutdown()
  throw error
}
