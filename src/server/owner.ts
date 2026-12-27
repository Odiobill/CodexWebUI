import { createInterface } from "node:readline"
import type { DatabaseSync } from "node:sqlite"
import type { Readable, Writable } from "node:stream"
import { argon2id, hash } from "argon2"
import { readConfig } from "./config.js"
import { openStore } from "./store.js"

interface Terminal {
  input: Readable & { isTTY?: boolean }
  output: Writable & { isTTY?: boolean }
}

async function readPassword({ input, output }: Terminal) {
  if (!input.isTTY || !output.isTTY) throw new Error("A terminal is required")
  // Readline switches the terminal to raw mode. Omitting its output disables echo.
  const reader = createInterface({ input, terminal: true })
  const lines = reader[Symbol.asyncIterator]()
  try {
    output.write("New password: ")
    const first = await lines.next()
    if (!first.value) throw new Error("Password required")
    output.write("\nConfirm password: ")
    const second = await lines.next()
    if (second.value !== first.value) throw new Error("Passwords do not match")
    return first.value
  } finally {
    reader.close()
    output.write("\n")
  }
}

export async function runOwner(
  args: string[],
  db: DatabaseSync,
  terminal: Terminal = { input: process.stdin, output: process.stdout },
): Promise<void> {
  const [command, id] = args
  if (command === "password" && args.length === 1) {
    const passwordHash = await hash(await readPassword(terminal), { type: argon2id })
    db.exec("BEGIN IMMEDIATE")
    try {
      db.prepare("INSERT OR REPLACE INTO owner (id, password_hash) VALUES (1, ?)").run(passwordHash)
      db.exec("DELETE FROM sessions")
      db.exec("COMMIT")
    } catch (error) {
      db.exec("ROLLBACK")
      throw error
    }
    terminal.output.write("Password set. All sessions revoked.\n")
    return
  }
  if (command === "sessions" && args.length === 1) {
    const sessions = db.prepare("SELECT id, expires_at FROM sessions WHERE expires_at > ? ORDER BY expires_at")
    for (const row of sessions.all(Date.now())) {
      terminal.output.write(`${row.id}  expires ${new Date(Number(row.expires_at)).toISOString()}\n`)
    }
    return
  }
  if (command === "revoke" && args.length === 2 && id) {
    const result = db.prepare("DELETE FROM sessions WHERE id = ?").run(id)
    if (!result.changes) throw new Error("Unknown session")
    terminal.output.write("Session revoked.\n")
    return
  }
  throw new Error("Usage: npm run owner -- password | sessions | revoke <id>")
}

if (import.meta.main) {
  try {
    const db = openStore(readConfig(process.env).stateDir)
    try {
      await runOwner(process.argv.slice(2), db)
    } finally {
      db.close()
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : "Owner command failed")
    process.exitCode = 1
  }
}
