import { afterEach, expect, it, vi } from "vitest"
import { readInstalled } from "../../src/server/codex/plugins.js"
import type { Rpc } from "../../src/server/codex/transport.js"
import { webVersion, parseCliVersion } from "../../src/server/version.js"
import { clientInfo } from "../../src/server/codex/protocol.js"

const tool = { id: "tool", name: "Tool", installed: true, version: "catalog", enabled: false }
const market = { name: "source", path: "/private", plugins: [tool, tool, { ...tool, installed: false, id: "extra" }] }
const child = (response: unknown) => ({ call: vi.fn(async () => response) }) as unknown as Rpc
afterEach(() => vi.useRealTimers())

it("extracts only the verified CLI agent token and uses package metadata", () => {
  expect(webVersion).toBe(clientInfo.version)
  expect(parseCliVersion("codex_web_ui/0.172.0 (Linux) unrelated/1.2.3")).toBe("0.172.0")
  for (const agent of ["other/1.2.3", "codex_web_ui/1.2.3x", "codex_web_ui/1.2.3 codex_web_ui/4.5.6", "fake"]) {
    expect(parseCliVersion(agent)).toBeNull()
  }
})

it("requests installed plugins only and never substitutes catalog versions", async () => {
  const rpc = child({ marketplaces: [market], marketplaceLoadErrors: [{ message: "private" }] })
  expect(await readInstalled(rpc)).toEqual({ status: "incomplete", rows: [{ name: "Tool", localVersion: null, enabled: false }] })
  expect(rpc.call).toHaveBeenCalledWith("plugin/installed", {})
})

it("distinguishes complete emptiness, partial data, unavailable method and failure", async () => {
  expect(await readInstalled(child({ marketplaces: [] }))).toEqual({ status: "complete", rows: [] })
  expect(await readInstalled(child({ marketplaces: [], marketplaceLoadErrors: [{}] }))).toEqual({ status: "incomplete", rows: [] })
  expect((await readInstalled(child({ marketplaces: [{ ...market, plugins: [{}] }] }))).status).toBe("incomplete")
  expect((await readInstalled(child({}))).status).toBe("failed")
  for (const code of [-32601, -32602]) {
    const rpc = child(null)
    vi.mocked(rpc.call).mockRejectedValue(Object.assign(new Error("private"), { code }))
    expect((await readInstalled(rpc)).status).toBe(code === -32601 ? "unavailable" : "failed")
  }
})

it("preserves same names across markets, missing state, and truncates explicitly", async () => {
  const other = { ...market, name: "other", plugins: [{ ...tool, localVersion: "1.2", enabled: undefined }] }
  const value = await readInstalled(child({ marketplaces: [market, other] }))
  expect(value.rows).toEqual([{ name: "Tool", localVersion: null, enabled: false },
    { name: "Tool", localVersion: "1.2", enabled: null }])
  const plugins = Array.from({ length: 501 }, (_, i) => ({ ...tool, id: String(i) }))
  const large = await readInstalled(child({ marketplaces: [{ ...market, plugins }] }))
  expect(large.status).toBe("incomplete")
  expect(large.rows).toHaveLength(500)
})

it("shares ongoing discovery without queuing calls after a deadline and drops obsolete replies", async () => {
  vi.useFakeTimers()
  const gate = Promise.withResolvers<unknown>()
  const rpc = child(gate.promise)
  const pending = Promise.all([readInstalled(rpc), readInstalled(rpc)])
  await vi.advanceTimersByTimeAsync(10000)
  expect((await pending).map(r => r.status)).toEqual(["failed", "failed"])
  expect((await readInstalled(rpc)).status).toBe("failed")
  expect(rpc.call).toHaveBeenCalledTimes(1)
  expect((await readInstalled(child({ marketplaces: [] }))).status).toBe("complete")
  gate.resolve({ marketplaces: [market] })
  await vi.advanceTimersByTimeAsync(0)
})
