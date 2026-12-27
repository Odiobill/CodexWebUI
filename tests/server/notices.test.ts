import { expect, it } from "vitest"
import { applyEnvelope, envelopeSchema, type Envelope, type Snapshot } from "../../src/shared/events.js"
import { noticeSchema, noticeText, type Notice } from "../../src/shared/notices.js"

const target = { projectId: "p", threadId: "t" }
const uuid = (n: number) => "00000000-0000-4000-8000-" + String(n).padStart(12, "0")
const additions: Envelope[] = Array.from({ length: 66 }, (_, index) => {
  const notice: Notice = { id: uuid(index), target, turnId: "turn", reason: "missingChoices", count: 1, dismissed: false }
  return { generation: "g", seq: index + 1, change: { type: "unsupported", notice, summaryId: uuid(100 + index) } }
})
function empty(): Snapshot {
  return { generation: "g", seq: 0, target, projects: [], summaries: [], next: {}, pending: [], partials: [],
    unread: [], turns: { items: [], next: null }, notices: [], runtime: { generation: "g", message: "" }, warning: null }
}

it("keeps uncertainty distinct from rejection and excludes raw diagnostic data", () => {
  const notice: Notice = { id: uuid(1), target, turnId: "turn", reason: "uncertain", count: 1, dismissed: false }
  expect(noticeText(notice)).toMatch(/uncertain/i)
  expect(noticeText(notice)).not.toMatch(/rejected|granted|cancelled/i)
  expect(noticeSchema.safeParse({ ...notice, message: "private" }).success).toBe(false)
  expect(noticeSchema.safeParse({ ...notice, reason: "private" }).success).toBe(false)
})

it("rotates overflow identity and keeps recent failures", () => {
  const before = additions.slice(0, 65).reduce(applyEnvelope, empty())
  const previousSummary = before.notices[0]
  expect(previousSummary).toMatchObject({ reason: "overflow", count: 2, id: uuid(164) })
  const last = additions[65]
  if (last.change.type !== "unsupported") throw new Error("Missing addition")
  const incoming = last.change.notice
  const rows = applyEnvelope(before, last).notices
  expect(rows).toHaveLength(64)
  expect(rows[0]).toMatchObject({ reason: "overflow", count: 3, target: null, turnId: null, dismissed: false })
  expect(rows[0].id).not.toBe(previousSummary.id)
  expect(rows.at(-1)).toEqual(incoming)
  expect(rows.slice(1).map(n => n.id)).toEqual(Array.from({ length: 63 }, (_, i) => uuid(i + 3)))
  const replay = additions.map(event => envelopeSchema.parse(event)).reduce(applyEnvelope, empty())
  expect(replay.notices).toEqual(rows)
  expect(applyEnvelope(replay, { generation: "g", seq: 67, change: { type: "projects", projects: [] } }).notices)
    .toEqual([rows[0]])
})

it("evicts dismissed explanations before outstanding ones", () => {
  const full = additions.slice(0, 64).reduce(applyEnvelope, empty())
  const dismissedId = uuid(55)
  const dismissed = applyEnvelope(full, { generation: "g", seq: 65, change: { type: "noticeDismissed", id: dismissedId } })
  expect(full.notices[55].dismissed).toBe(false)
  expect(dismissed.notices[55].dismissed).toBe(true)
  const rows = applyEnvelope(dismissed, { ...additions[64], seq: 66 }).notices
  expect(rows).toHaveLength(64)
  expect(rows.some(n => n.id === dismissedId)).toBe(false)
  expect(rows[0]).toEqual(full.notices[0])
})
