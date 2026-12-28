import { createHash } from "node:crypto"
import type { DatabaseSync } from "node:sqlite"
import type { Receipt, Send, Target } from "../shared/api.js"
import { HistoryError } from "./codex/history.js"

type Entry = {
  opId: string
  projectId: string
  originalThread: string | null
  threadId: string | null
  turnId: string | null
  state: Receipt["state"]
  fingerprint: string
  phase: string
  settledAt: number | null
}

const retention = 30 * 86400000
const maxOutstanding = 256

export function createOperations(db: DatabaseSync) {
  // A previous process may have crashed anywhere between writing the pipe and saving the reply.
  db.exec("UPDATE operations SET state='uncertain' WHERE state='pending'")
  // Removed registrations cannot be reviewed. Retain the deduplication
  // record for the normal window without consuming outstanding capacity.
  const settleRemoved = db.prepare(`UPDATE operations SET settledAt=?
    WHERE settledAt IS NULL AND projectId NOT IN (SELECT id FROM projects)`)
  settleRemoved.run(Date.now())
  const unresolved = db.prepare(`SELECT * FROM operations WHERE state='uncertain'
    AND settledAt IS NULL AND projectId IN (SELECT id FROM projects) ORDER BY rowid`)
  const find = db.prepare("SELECT * FROM operations WHERE opId=?")
  const prune = db.prepare("DELETE FROM operations WHERE settledAt < ?")
  const record = db.prepare(`UPDATE operations SET phase=?, threadId=?, turnId=?, state=?, settledAt=?
    WHERE opId=? AND state=?`)
  const reserve = db.prepare(`INSERT INTO operations
    (opId,projectId,originalThread,threadId,fingerprint,generation,phase,state)
    VALUES (?,?,?,?,?,?,'reserved','pending')`)

  function lookup(id: string) {
    return find.get(id) as Entry | undefined
  }

  function receipt(row: Entry): Receipt {
    const { opId, state, threadId, turnId, projectId, originalThread } = row
    return { opId, state, projectId, firstSend: originalThread === null,
      threadId: threadId ?? undefined, turnId: turnId ?? undefined }
  }

  function save(id: string, phase: string, state: Entry["state"], threadId?: string, turnId?: string) {
    const settled = state === "accepted" || state === "rejected" || phase === "reviewed"
    record.run(phase, threadId ?? null, turnId ?? null, state, settled ? Date.now() : null, id,
      phase === "reviewed" ? "uncertain" : "pending")
    return receipt(lookup(id)!)
  }

  function begin(input: Send, generation?: string) {
    const { opId, projectId, threadId, ...action } = input
    const fingerprint = createHash("sha256").update(JSON.stringify(action)).digest("hex")
    db.exec("BEGIN IMMEDIATE")
    try {
      prune.run(Date.now() - retention)
      const row = lookup(opId)
      if (row) {
        if (row.projectId !== projectId || row.originalThread !== (threadId ?? null) || row.fingerprint !== fingerprint) {
          throw new HistoryError(409, "Operation ID already used for a different action")
        }
        return receipt(row)
      }
      if (!generation) throw new HistoryError(503, "Codex is offline", true)
      settleRemoved.run(Date.now())
      if (db.prepare("SELECT 1 FROM operations WHERE settledAt IS NULL LIMIT 1 OFFSET ?").get(maxOutstanding - 1)) {
        throw new HistoryError(503, "Resolve outstanding submissions before sending more")
      }
      // A project has one new-chat draft. Its reviewer can change after a lost
      // reply, and older hashes cannot tell us which preference was reviewed.
      if (db.prepare(`SELECT 1 FROM operations WHERE projectId=? AND settledAt IS NULL AND state='uncertain'
          AND (threadId=? OR (originalThread IS NULL AND ? IS NULL))`)
        .get(projectId, threadId ?? null, threadId ?? null)) {
        throw new HistoryError(409, "Review the previous submission in history first")
      }
      reserve.run(opId, projectId, threadId ?? null, threadId ?? null, fingerprint, generation)
    } catch (error) {
      db.exec("ROLLBACK")
      throw error
    } finally {
      if (db.isTransaction) db.exec("COMMIT")
    }
  }

  return {
    begin, lookup, save, receipt,
    unresolved: () => (unresolved.all() as Entry[]).map(receipt),
    retryEmpty({ projectId, threadId }: Target) {
      return !!db.prepare(`SELECT 1 FROM operations WHERE projectId=? AND threadId=?
        AND originalThread IS NULL AND state='rejected' AND phase='start'
        AND NOT EXISTS (SELECT 1 FROM operations WHERE threadId=? AND state='accepted')`)
        .get(projectId, threadId, threadId)
    },
  }
}
