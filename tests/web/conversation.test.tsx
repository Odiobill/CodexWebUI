// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest"
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import type { LiveTurn, Pending, Snapshot } from "../../src/shared/events"
import { Conversation } from "../../src/web/Conversation"
import { RequestForm } from "../../src/web/RequestForm"
import type { Workspace } from "../../src/web/workspace"
import { ApiError } from "../../src/web/client"

const target = { projectId: "p", threadId: "t" }
const key = { ...target, generation: "g", requestId: 7, token: crypto.randomUUID() }
const base = { ...key, turnId: "result", text: "Confirm?" }
const mcp: Extract<Pending, { kind: "mcp" }> = {
  ...base, kind: "mcp", scope: { serverName: "Example", mode: "form" }, decisions: ["accept", "decline", "cancel"],
  fields: { type: "object", properties: {
    consent: { type: "boolean", default: false }, optional: { type: "boolean" },
    count: { type: "integer", default: 1, minimum: 1 },
    color: { type: "string", oneOf: [{ const: "r", title: "Red" }] },
    tags: { type: "array", items: { type: "string", enum: ["A", "B"] }, default: ["B"] },
  }, required: ["consent", "count", "color"] },
}
const result: LiveTurn = { id: "result", state: "completed", items: [
  { id: "msg", type: "agentMessage", text: "<img src=x>\n\n<script>bad()</script>\n\n![x](https://bad) [bad](javascript:bad) [x](//bad) [ok](https://example.com)" },
] }
function workspace(data: Partial<Snapshot> = {}): Workspace {
  return { connection: "connected", refresh: vi.fn(), loadTurns: vi.fn(), loadThreads: vi.fn(), snapshot: {
    generation: "stream", seq: 1, pending: [], projects: [], target, summaries: [], partials: [], unread: [],
    runtime: { generation: "g", message: "" }, warning: null, turns: { items: [result], next: null }, next: {}, notices: [], ...data,
  } }
}
const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }))
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks() })

it("renders consent without granting it or executing transcript HTML", async () => {
  const submitted = vi.fn().mockRejectedValue(new ApiError(409, "expired", "Expired", false))
  render(<><Conversation workspace={workspace()} target={target} /><RequestForm request={mcp} onAnswer={submitted} /></>)
  const consent = screen.getByRole<HTMLInputElement>("checkbox", { name: /consent/ })
  expect(consent.checked).toBe(false)
  expect(document.querySelector("article img, article script")).toBeNull()
  expect(screen.getAllByRole("link").map(a => a.getAttribute("href"))).toEqual(["https://example.com"])
  expect(submitted.mock.calls).toHaveLength(0)
  click("Accept")
  expect(submitted).not.toHaveBeenCalled()
  fireEvent.change(screen.getByLabelText(/color/), { target: { value: screen.getByRole<HTMLOptionElement>("option", { name: "Red" }).value } })
  fireEvent.change(screen.getByLabelText(/count/), { target: { value: "3" } })
  click("Accept")
  expect(submitted).toHaveBeenCalledWith(key, { action: "accept", values: { consent: false, count: 3, color: "r", tags: ["B"] } })
  expect(await screen.findByText("Already answered")).toBeVisible()
  expect(screen.queryByRole("button", { name: "Accept" })).toBeNull()
})

it("declines without validation or values, blocks double submission and resets reused IDs", () => {
  const submit = vi.fn(() => new Promise<void>(() => {}))
  const view = render(<RequestForm request={mcp} onAnswer={submit} />)
  fireEvent.click(screen.getByLabelText(/consent/))
  click("Decline")
  expect(submit).toHaveBeenCalledWith(key, { action: "decline" })
  expect(screen.getByText("Cancel")).toBeDisabled()
  view.rerender(<RequestForm request={{ ...mcp, token: crypto.randomUUID() }} onAnswer={submit} />)
  expect(screen.getByLabelText(/consent/)).not.toBeChecked()
  expect(screen.getByText("Cancel")).toBeEnabled()
})

it("shows command scope, posts the offered amendment index and reconciles stale answers", async () => {
  const fetch = vi.fn().mockResolvedValue(Response.json({ message: "Expired" }, { status: 409 }))
  vi.stubGlobal("fetch", fetch)
  const ws = workspace({ pending: [{ ...base, kind: "command", scope: {
    kind: "command", itemId: "x", startedAtMs: 1, cwd: "/tmp/example", command: "test",
    proposedNetworkPolicyAmendments: [{ host: "a.test", action: "allow" }, { host: "b.test", action: "deny" }],
  }, decisions: ["network", "cancel"] }], notices: [{ type: "unsupported", key, message: "Unsupported request" }] })
  render(<Conversation target={target} workspace={ws} />)
  expect(screen.getByText("Directory · /tmp/example")).toBeVisible()
  expect(screen.getByText("Unsupported request")).toBeVisible()
  expect(screen.queryByText("Accept")).toBeNull()
  expect(screen.getByRole("button", { name: "Update network policy to allow a.test" })).toBeVisible()
  click("Update network policy to deny b.test")
  expect(fetch.mock.calls[0][0]).toBe("/api/answers")
  expect(JSON.parse(fetch.mock.calls[0][1].body)).toEqual({ key, decision: { action: "network", index: 1 } })
  await waitFor(() => expect(ws.refresh).toHaveBeenCalled())
})

it("keeps answers typed, masks secrets and offers only valid choices", () => {
  const submit = vi.fn(() => new Promise<void>(() => {}))
  render(<RequestForm request={{ ...base, kind: "input", decisions: ["submit", "cancel"], scope: { itemId: "i", isBlocking: true },
    fields: [{ id: "q", question: "Which?", header: "Plan", isOther: false, isSecret: false, options: [{ label: "Yes", description: "Proceed" }] },
      { id: "s", question: "Token?", header: "Auth", isSecret: true, isOther: false }] }} onAnswer={submit} />)
  const secret = screen.getByLabelText(/Token/)
  expect(secret).toHaveAttribute("type", "password")
  fireEvent.change(secret, { target: { value: "abc" } })
  fireEvent.click(screen.getByLabelText(/Yes/))
  click("Submit")
  expect(submit).toHaveBeenCalledWith(key, { action: "submit", values: { q: "Yes", s: "abc" } })
})

it("copies long fenced code and thread ID and shows tool output as plain text", async () => {
  const writeText = vi.fn().mockResolvedValue(undefined)
  vi.stubGlobal("navigator", { clipboard: { writeText } })
  const code = "x".repeat(10000)
  const turn = { ...result, items: [
    { type: "agentMessage", id: "a", text: "~~~ts\n" + code + "\n~~~" },
    { type: "commandExecution", id: "b", text: "test", output: "[x](https://bad)" },
  ] }
  render(<Conversation target={target} workspace={workspace({ turns: { items: [turn], next: null } })} />)
  click("Copy code")
  click("Copy thread ID")
  await screen.findAllByText("Copied")
  expect(writeText.mock.calls).toEqual([[code + "\n"], ["t"]])
  fireEvent.click(screen.getByText(/test/))
  expect(screen.getByText("[x](https://bad)")).toBeVisible()
  expect(screen.queryByRole("link")).toBeNull()
})

it("preserves the visible turn while paging backwards and reading above live output", async () => {
  const ws = workspace({ turns: { items: [result], next: "older" } })
  const view = render(<Conversation target={target} workspace={ws} />)
  const article = screen.getByRole("article")
  Object.defineProperties(article, { scrollHeight: { value: 900 }, clientHeight: { value: 300 } })
  article.scrollTop = 90
  fireEvent.scroll(article)
  const first = article.querySelector("section")!
  let top = 20
  vi.spyOn(first, "getBoundingClientRect").mockImplementation(() => ({ top }) as DOMRect)
  click("Load older turns")
  expect(ws.loadTurns).toHaveBeenCalledOnce()
  top += 200
  const older = { ...result, id: "old", items: [
    { type: "userMessage", id: "photo", text: "Image", images: ["data:image/png;base64,QQ=="] },
  ] }
  view.rerender(<Conversation target={target} workspace={workspace({ turns: { items: [result, older], next: null } })} />)
  expect(article.scrollTop).toBe(290)
  const photo = screen.getByRole<HTMLImageElement>("img", { name: "Attached image" })
  const reserved = [photo.width, photo.height]
  expect(reserved[0]).toBeGreaterThan(0)
  expect(reserved[1]).toBeGreaterThan(0)
  Object.defineProperties(photo, { naturalWidth: { value: 720 }, naturalHeight: { value: 1440 } })
  fireEvent.load(photo)
  expect([photo.width, photo.height]).toEqual(reserved)
  expect(article.scrollTop).toBe(290)
  view.rerender(<Conversation target={target} workspace={workspace({ turns: { items: [{ ...result, id: "live" }, result, older], next: null } })} />)
  expect(article.scrollTop).toBe(290)
})

it("acknowledges only a visible off-page completion in a foreground tab", async () => {
  const fetch = vi.fn().mockResolvedValue(new Response(null, { status: 204 }))
  vi.stubGlobal("fetch", fetch)
  const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true)
  let intersect!: (entries: { isIntersecting: boolean }[]) => void
  vi.stubGlobal("IntersectionObserver", class {
    constructor(callback: typeof intersect) { intersect = callback }
    observe() {}
    disconnect() {}
  })
  const marker = { ...target, turnId: result.id }
  const live: LiveTurn = { id: "next", state: "inProgress", items: [] }
  render(<Conversation workspace={workspace({ unread: [marker], turns: { items: [live, result], next: null } })} target={target} />)
  intersect([{ isIntersecting: true }])
  expect(fetch).not.toHaveBeenCalled()
  intersect([{ isIntersecting: false }])
  hidden.mockReturnValue(false)
  fireEvent(document, new Event("visibilitychange"))
  expect(fetch).not.toHaveBeenCalled()
  intersect([{ isIntersecting: true }])
  expect(fetch).toHaveBeenCalledWith("/api/read", expect.objectContaining({ method: "POST", body: JSON.stringify(marker) }))
})

it("shows file and permission scopes and disables disconnected or expired decisions", () => {
  const file: Pending = { ...base, kind: "file", scope: { itemId: "file", startedAtMs: 1, grantRoot: "/tmp/files" },
    decisions: ["acceptForSession", "decline", "cancel"] }
  const permissions: Pending = { ...base, token: crypto.randomUUID(), kind: "permissions",
    scope: { itemId: "access", startedAtMs: 1, cwd: "/tmp/files", permissions: { fileSystem: { write: ["/tmp/out"] } } },
    decisions: ["turn", "session", "decline"] }
  const ws = workspace({ pending: [file, permissions, { ...mcp, generation: "old" }, { ...mcp, threadId: "other" }] })
  const view = render(<Conversation target={target} workspace={{ ...ws, connection: "offline" }} />)
  expect(screen.getByText("Grant root · /tmp/files")).toBeVisible()
  expect(screen.getAllByText(/\/tmp\/out/)[0]).toBeVisible()
  expect(screen.getByText("Accept for session")).toBeDisabled()
  expect(screen.getByText("Allow for this turn")).toBeDisabled()
  expect(screen.queryByText("MCP request")).toBeNull()
  view.rerender(<Conversation target={target} workspace={ws} />)
  expect(screen.getByText("Allow for session")).toBeEnabled()
})

it("requires a decision on an unset consent field and never includes omitted optional fields", () => {
  const submit = vi.fn(() => new Promise<void>(() => {}))
  render(<RequestForm request={{ ...mcp, fields: { type: "object", properties: {
    consent: { type: "boolean" }, note: { type: "string" },
  }, required: ["consent"] } }} onAnswer={submit} />)
  click("Accept")
  expect(submit).not.toHaveBeenCalled()
  click("Set to false")
  click("Accept")
  expect(submit).toHaveBeenCalledWith(key, { action: "accept", values: { consent: false } })
})

it("displays interruptions, image placeholders and only embedded raster images", () => {
  const turn: LiveTurn = { id: "interrupted", state: "interrupted", items: [
    { type: "userMessage", id: "u", text: "Check", images: ["https://bad", "data:image/png;base64,QQ==", null] },
  ] }
  render(<Conversation workspace={workspace({ turns: { items: [turn], next: null } })} target={target} />)
  expect(screen.getByText("Interrupted")).toBeVisible()
  expect(screen.getByRole("img")).toHaveAttribute("src", "data:image/png;base64,QQ==")
  expect(screen.getAllByText("Image unavailable")).toHaveLength(2)
})

it("keeps an empty-string choice distinct from a missing selection", () => {
  const submit = vi.fn(() => new Promise<void>(() => {}))
  render(<RequestForm request={{ ...mcp, fields: { type: "object", properties: {
    mode: { type: "string", enum: ["", "on"], enumNames: ["Off", "On"], default: "" },
  }, required: ["mode"] } }} onAnswer={submit} />)
  expect(screen.getByLabelText(/mode/)).toHaveDisplayValue("Off")
  click("Accept")
  expect(submit).toHaveBeenCalledWith(key, { action: "accept", values: { mode: "" } })
})

it.each(["number", "integer"] as const)("rejects unsafe integer input before submitting a %s", type => {
  const submit = vi.fn(() => new Promise<void>(() => {}))
  render(<RequestForm request={{ ...mcp, fields: { type: "object", properties: { count: { type } } } }} onAnswer={submit} />)
  const input = screen.getByLabelText("count")
  for (const value of ["9007199254740992", "-9007199254740993"]) {
    fireEvent.change(input, { target: { value } })
    click("Accept")
    expect(submit).not.toHaveBeenCalled()
    expect(screen.getByRole("alert")).toHaveTextContent(/count/)
    expect((input as HTMLInputElement).value).toBe(value)
  }
  fireEvent.change(input, { target: { value: "9007199254740991" } })
  click("Accept")
  expect(submit).toHaveBeenCalledWith(key, { action: "accept", values: { count: Number.MAX_SAFE_INTEGER } })
})

it("shows readable tool names and progress labels", () => {
  const turn = { ...result, items: [
    { type: "commandExecution", id: "a", text: "", status: "inProgress" },
    { type: "fileChange", id: "b", text: "", status: "completed", output: "updated" },
    { type: "mcpToolCall", id: "c", text: "", status: "failed" },
  ] }
  render(<Conversation target={target} workspace={workspace({ turns: { items: [turn], next: null } })} />)
  expect(screen.getByText("Command · In progress")).toBeVisible()
  expect(screen.getByText("File change · Completed")).toBeVisible()
  expect(screen.getByText("MCP tool call · Failed")).toBeVisible()
})

it("includes only the matching file item as plaintext in the approval", () => {
  const turn = { ...result, items: [
    { type: "fileChange", id: "other", text: "Delete unrelated" },
    { type: "fileChange", id: "match", text: "Delete <script>\nMove a → b" },
  ] }
  const ws = workspace({ turns: { items: [turn], next: null }, pending: [{ ...base, kind: "file",
    scope: { itemId: "match", startedAtMs: 1 }, decisions: ["accept", "cancel"] }] })
  render(<Conversation target={target} workspace={ws} />)
  const form = screen.getByRole("group", { name: /File change approval/ })
  expect(form).toHaveTextContent("Delete <script> Move a → b")
  expect(form).not.toHaveTextContent("Delete unrelated")
  expect(form.querySelector("script")).toBeNull()
})
