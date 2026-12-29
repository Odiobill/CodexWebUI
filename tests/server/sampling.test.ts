import { applyEnvelope } from "../../src/shared/events.js"
import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { buildApp } from "../../src/server/app.js"
import { readConfig } from "../../src/server/config.js"
import { openStore } from "../../src/server/store.js"
import { samplingAvailable, cancelSample, sampleText } from "../../src/server/codex/sampling.js"
import type { Rpc } from "../../src/server/codex/transport.js"
import { pwdScope } from "../fixtures/approval.js"

let root: string
let db: ReturnType<typeof openStore>
let app: ReturnType<typeof buildApp>
let rpc: Rpc
const input = { threadId: "hold", expectedTurnId: "last", prompt: "synthetic", disableMcp: true } as const

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "sampling-"))
  const codexPath = join(root, "fake.mjs")
  copyFileSync(new URL("../fixtures/fake-codex.mjs", import.meta.url), codexPath)
  writeFileSync(codexPath + ".e2e", root)
  writeFileSync(codexPath + ".subscription", "")
  const config = readConfig({ ORIGIN: "https://example.test", STATE_DIR: join(root, "state"), CODEX_PATH: codexPath })
  db = openStore(config.stateDir)
  app = buildApp(config, db)
  await app.runtime.retry()
  rpc = app.runtime.current!
})

afterEach(async () => {
  await app.close()
  db.close()
  rmSync(root, { recursive: true, force: true })
})

it("negotiates only at initialization and keeps cancelled IDs mapped through late replies", async () => {
  expect(await rpc.call("fixture/optional", {})).toMatchObject({
    hello: { params: { capabilities: { experimentalApi: true, requestAttestation: false } } }, optionalCalls: [],
  })
  expect(samplingAvailable(rpc)).toBe(true)
  const first = rpc.sample!(input)
  const second = rpc.sample!(input)
  expect(first.id).not.toBe(second.id)
  await cancelSample(rpc, first.id)
  expect(() => rpc.sample!(input)).toThrow(/busy/i)
  expect(await rpc.call("fixture/optional", {})).toMatchObject({ optionalCalls: [
    { id: first.id, method: "thread/sample", params: input },
    { id: second.id, method: "thread/sample", params: input },
    { method: "thread/sample/cancel", params: { requestId: first.id } },
  ] })
  await rpc.call("fixture/late", { id: second.id })
  await expect(second.result).resolves.toMatchObject({ text: "late" })
  const next = rpc.sample!({ ...input, threadId: "ok" })
  await expect(next.result).resolves.toMatchObject({ text: "ok" })
  await rpc.call("fixture/late", { id: first.id })
  await expect(first.result).resolves.toMatchObject({ text: "late" })
  expect(await rpc.call("echo", "ordinary")).toBe("ordinary")
})

it("rejects cancellation for settled samples and ordinary RPC IDs before native dispatch", async () => {
  const done = rpc.sample!({ ...input, threadId: "ok" })
  await expect(done.result).resolves.toMatchObject({ text: "ok" })
  const ordinary = rpc.call("echo", "ordinary")
  await expect(cancelSample(rpc, done.id)).rejects.toThrow("Unknown sample")
  await expect(cancelSample(rpc, done.id + 1)).rejects.toThrow("Unknown sample")
  await expect(ordinary).resolves.toBe("ordinary")
  expect(await rpc.call("fixture/optional", {})).toMatchObject({ optionalCalls: [{ method: "thread/sample" }] })
})

it("settles samples on exit and revokes availability", async () => {
  const sample = rpc.sample!(input)
  const settled = expect(sample.result).rejects.toMatchObject({ code: "runtime_lost" })
  await app.runtime.close()
  await settled
  expect(samplingAvailable(rpc)).toBe(false)
})

it("disables unsupported sampling without losing ordinary RPCs", async () => {
  const sample = rpc.sample!({ ...input, threadId: "unsupported" })
  await expect(sample.result).rejects.toMatchObject({ code: -32601 })
  expect((await app.live.snapshot()).titlesAvailable).toBe(false)
  expect(await rpc.call("echo", "ordinary")).toBe("ordinary")
})

it("preserves the experimental command menu and replies with the exact native amendment", async () => {
  expect(samplingAvailable(rpc)).toBe(true)
  const session = app.projects.forSession("owner")
  const projectId = (await session.register("Test", await session.preview(root, false))).id
  const { threadId } = await app.turns.submit({ opId: crypto.randomUUID(), projectId, text: "start" })
  await rpc.call("fixture/approval", { threadId, scope: pwdScope })
  const pending = app.requests.pending()[0]
  expect(pending).toMatchObject({ options: [{ kind: "accept" }, { kind: "exec", prefix: ["pwd"] }, { kind: "cancel" }] })
  const { generation, requestId, token } = pending
  await app.requests.answer({ projectId, threadId: pending.threadId, generation, requestId, token },
    { action: "command", index: 1, confirmed: true }, () => true)
  expect(await rpc.call("fixture/status", {})).toMatchObject({
    receivedDecisions: [{ decision: { acceptWithExecpolicyAmendment: { execpolicy_amendment: ["pwd"] } } }],
  })
  expect(await rpc.call("fixture/optional", {})).toMatchObject({ optionalCalls: [] })
})

it("accepts only native text bound to the expected source and excludes tool intent", () => {
  const response = { sourceTurnId: "last", responseId: "sample", text: "ok", inputTokens: 10 }
  expect(sampleText(response, "last")).toBe("ok")
  expect(sampleText(response, "previous")).toBeNull()
  expect(sampleText({ ...response, text: null }, "last")).toBeNull()
  expect(sampleText({ ...response, toolCall: { name: "shell" } }, "last")).toBeNull()
})

it("retains cancellation of another pending sample if the method becomes unavailable", async () => {
  const held = rpc.sample!(input)
  const settled = held.result.catch(() => null)
  const failed = rpc.sample!({ ...input, threadId: "unsupported" })
  await expect(failed.result).rejects.toMatchObject({ code: -32601 })
  await expect(cancelSample(rpc, held.id)).resolves.toEqual({})
  await rpc.call("fixture/late", { id: held.id })
  expect(await settled).toMatchObject({ text: "late" })
})

it("keeps the selected conversation intact on capability loss within a generation", async () => {
  const snapshot = await app.live.snapshot()
  const changed = applyEnvelope({ ...snapshot, selectedAlias: "verified" }, {
    generation: snapshot.generation, seq: snapshot.seq + 1,
    change: { type: "runtime", runtime: snapshot.runtime, titlesAvailable: false },
  })
  expect(changed.titlesAvailable).toBe(false)
  expect(changed.selectedAlias).toBe("verified")
})

it("forwards a dedicated model and keeps sampling available after a stale source", async () => {
  await expect(rpc.sample!({ ...input, threadId: "stale" }).result).rejects.toMatchObject({ code: -32600 })
  await rpc.sample!({ ...input, threadId: "ok", model: "luna" }).result
  expect(await rpc.call("fixture/optional", {})).toMatchObject({ optionalCalls: [
    { method: "thread/sample" }, { params: { model: "luna" } },
  ] })
})

it("rechecks subscription availability when authentication changes mid-connection", async () => {
  const marker = join(root, "fake.mjs.subscription")
  rmSync(marker)
  await rpc.call("fixture/account-changed", {})
  await vi.waitFor(() => expect(rpc.sample).toBeUndefined())
  expect((await app.live.snapshot()).titlesAvailable).toBe(false)
  writeFileSync(marker, "")
  await rpc.call("fixture/account-changed", {})
  await vi.waitFor(() => expect(rpc.sample).toBeDefined())
  expect((await app.live.snapshot()).titlesAvailable).toBe(true)
})
