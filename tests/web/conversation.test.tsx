// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest"
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import type { LiveTurn, Pending, Snapshot } from "../../src/shared/events"
import { Conversation } from "../../src/web/Conversation"
import { RequestForm } from "../../src/web/RequestForm"
import type { Workspace } from "../../src/web/workspace"
import { ApiError } from "../../src/web/client"
import { merge } from "../../src/web/workspace"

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
  expect(await screen.findByText("Request expired or already answered.")).toBeVisible()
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

const command: Extract<Pending, { kind: "command" }> = {
  ...base, kind: "command", scope: { kind: "command", itemId: "x", startedAtMs: 1, command: "pwd",
    reason: "Show the test directory?", cwd: "/tmp/example", environmentId: "local" },
  options: [{ kind: "accept" }, { kind: "exec", prefix: ["pwd"] }, { kind: "cancel" }],
}
const review = "Allow and save a rule for commands starting with “pwd”"

it("reviews a rule without reserving or sending", () => {
  const submit = vi.fn(() => new Promise<void>(() => {}))
  render(<RequestForm request={command} onAnswer={submit} />)
  expect(screen.getAllByRole("button").map(b => b.textContent)).toEqual([
    "Allow once", "Allow and save a rule for commands starting with “pwd”", "Cancel and stop this turn",
  ])
  click(review)
  expect(screen.getByRole("button", { name: "Back" })).toHaveFocus()
  expect(screen.getByText('["pwd"]')).toBeVisible()
  expect(screen.getByText("Show the test directory?")).toBeVisible()
  expect(screen.getByText(/Environment · local/)).toBeVisible()
  fireEvent.keyDown(document.activeElement!, { key: "Escape" })
  click(review)
  click("Back")
  click(review)
  expect(submit).not.toHaveBeenCalled()
  const save = screen.getByRole("button", { name: "Allow and save" })
  fireEvent.click(save)
  fireEvent.click(save)
  expect(submit).toHaveBeenCalledOnce()
  expect(submit).toHaveBeenCalledWith(key, { action: "command", index: 1, confirmed: true })
})

it("drops review when sync is lost or a fresh snapshot replaces the same token", () => {
  const fetch = vi.fn()
  vi.stubGlobal("fetch", fetch)
  const chat = (pending: Pending[], connection: Workspace["connection"] = "connected") =>
    <Conversation target={target} workspace={{ ...workspace({ pending }), connection }} />
  const view = render(chat([command]))
  click(review)
  view.rerender(chat([command]))
  expect(screen.getByRole("button", { name: "Back" })).toBeVisible()
  view.rerender(chat([command], "offline"))
  expect(screen.getByRole("button", { name: review })).toBeDisabled()
  for (const next of [structuredClone(command), structuredClone(command), { ...command, token: crypto.randomUUID() }]) {
    view.rerender(chat([next]))
    expect(screen.queryByRole("button", { name: "Back" })).toBeNull()
    click(review)
  }
  view.rerender(chat([]))
  expect(screen.queryByRole("button", { name: "Allow and save" })).toBeNull()
  view.rerender(chat([command]))
  click(review)
  view.unmount()
  expect(fetch).not.toHaveBeenCalled()
})

it("requires a fresh review after uncertain delivery", async () => {
  const submit = vi.fn().mockRejectedValue(new Error())
  const view = render(<RequestForm request={command} onAnswer={submit} />)
  click(review)
  click("Allow and save")
  await screen.findByText(/Delivery uncertain/)
  expect(screen.getByRole("button", { name: review })).toBeDisabled()
  view.rerender(<RequestForm request={{ ...command }} onAnswer={submit} />)
  expect(screen.getByRole("button", { name: review })).toBeEnabled()
  expect(screen.queryByRole("button", { name: "Back" })).toBeNull()
  expect(submit).toHaveBeenCalledOnce()
})

it.each([
  ["Allow for this session", 0], ["Decline and continue", 1], ["Cancel and stop this turn", 2], ["Allow once", 3],
])("sends %s immediately", (label, index) => {
  const submit = vi.fn(() => new Promise<void>(() => {}))
  render(<RequestForm request={{ ...command, options: [
    { kind: "acceptForSession" }, { kind: "decline" }, { kind: "cancel" }, { kind: "accept" },
  ] }} onAnswer={submit} />)
  expect(screen.getByText(/matching commands/i)).toBeVisible()
  click(label)
  expect(submit).toHaveBeenCalledWith(key, { action: "command", index })
})

it("shows inert command and permission scope with visible controls and argument boundaries", () => {
  render(<RequestForm request={{ ...command, scope: { ...command.scope, command: "<script>bad()</script>\u001b\u202e\u{e0001}",
    additionalPermissions: { fileSystem: { entries: [{ access: "deny", path: { type: "glob_pattern", pattern: "/tmp/*" } }],
      globScanMaxDepth: 3 }, network: { enabled: false } } }, options: [{ kind: "exec", prefix: ["test", "a b", ""] }],
  }} onAnswer={vi.fn()} />)
  expect(document.querySelector("script")).toBeNull()
  expect(screen.getByText("<script>bad()</script>\\u001b\\u202e\\udb40\\udc01")).toBeVisible()
  const permissions = screen.getByText(/globScanMaxDepth/)
  for (const value of ["deny", "/tmp/*", "3", "false"]) expect(permissions).toHaveTextContent(value)
  fireEvent.click(screen.getByRole("button"))
  expect(screen.getByText('["test","a b",""]')).toBeVisible()
})

it.each(["deny", "allow"])("reviews the exact network %s rule and reconciles stale answers", async action => {
  const fetch = vi.fn().mockResolvedValue(Response.json({ message: "Expired" }, { status: 409 }))
  vi.stubGlobal("fetch", fetch)
  const host = "packages.example.test"
  const ws = workspace({ pending: [{ ...command, scope: { ...command.scope, networkApprovalContext: { host, protocol: "https" } },
    options: [{ kind: "network", host, action: "deny" }, { kind: "network", host, action: "allow" }],
  }], notices: [
    { id: crypto.randomUUID(), target, turnId: "result", reason: "missingChoices", count: 1, dismissed: true },
    { id: crypto.randomUUID(), target: null, turnId: null, reason: "unassigned", count: 1, dismissed: false },
    { id: crypto.randomUUID(), target: { ...target, projectId: "other" }, turnId: "result", reason: "missingChoices", count: 1, dismissed: false },
  ] })
  render(<Conversation target={target} workspace={ws} />)
  expect(screen.getByText("Directory · /tmp/example")).toBeVisible()
  expect(screen.getByText(/Codex didn’t specify which decisions are available/)).toBeVisible()
  expect(screen.getByText(/https · packages.example.test/)).toBeVisible()
  click(`Review ${action} rule for ${host}`)
  expect(fetch).not.toHaveBeenCalled()
  click(`Save ${action} rule`)
  expect(fetch.mock.calls[0][0]).toBe("/api/answers")
  expect(JSON.parse(fetch.mock.calls[0][1].body)).toEqual({ key, decision: {
    action: "command", index: action === "deny" ? 0 : 1, confirmed: true,
  } })
  await waitFor(() => expect(ws.refresh).toHaveBeenCalled())
  expect(await screen.findByText("Request expired or already answered.")).toBeVisible()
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
    { type: "userMessage", id: "user", text: "| User |\n| --- |\n| ~~literal~~ |" },
  ] }
  render(<Conversation target={target} workspace={workspace({ turns: { items: [turn], next: null } })} />)
  click("Copy code")
  click("Copy thread ID")
  await screen.findAllByText("Copied")
  expect(writeText.mock.calls).toEqual([[code + "\n"], ["t"]])
  fireEvent.click(screen.getByText(/test/))
  expect(screen.getByText("[x](https://bad)")).toBeVisible()
  expect(screen.getByText(/~~literal~~/)).toBeVisible()
  expect(screen.queryByRole("table")).toBeNull()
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

it("jumps only on request and reanchors an older warning", async () => {
  const scroll = vi.fn()
  const original = HTMLElement.prototype.scrollIntoView
  HTMLElement.prototype.scrollIntoView = scroll
  const fetch = vi.fn().mockResolvedValue(new Response(null, { status: 204 }))
  vi.stubGlobal("fetch", fetch)
  const older = { ...result, id: "old", items: [{ type: "userMessage", id: "old-msg", text: "Older turn" }] }
  const first = { id: crypto.randomUUID(), target, turnId: older.id, reason: "missingChoices" as const, count: 1, dismissed: false }
  const second = { ...first, id: crypto.randomUUID(), turnId: result.id, reason: "invalidChoices" as const }
  const unread = [{ ...target, turnId: result.id }]
  const ws = workspace({ unread, turns: { items: [result], next: "older" } })
  const chat = (snapshot: Snapshot) => <Conversation target={target} workspace={{ ...ws, snapshot }} />
  const view = render(chat(ws.snapshot!))
  const article = screen.getByRole("article")
  const marker = article.querySelector(".result-end")
  Object.defineProperties(article, { scrollHeight: { value: 900 }, clientHeight: { value: 300 } })
  article.scrollTop = 90
  fireEvent.scroll(article)
  try {
    const arrived = { ...ws.snapshot!, notices: [first, second] }
    view.rerender(chat(arrived))
    expect(scroll).not.toHaveBeenCalled()
    expect(article.scrollTop).toBe(90)
    expect(screen.getByRole("status")).toHaveTextContent(/Approval unavailable.*2/)
    expect(within(article).queryByText("See details")).toBeNull()
    click("See details")
    expect(scroll).toHaveBeenCalledOnce()
    const explanation = "Codex didn’t specify which decisions are available. The web UI rejected the request. No permission was granted. Check CLI compatibility before trying again."
    expect(screen.getByText(explanation).closest("[tabindex]")).toHaveFocus()
    expect(screen.getByText(explanation).closest("section")).toBeNull()
    click("Load older turns")
    const paged = { ...arrived, turns: { items: [result, older], next: null } }
    view.rerender(chat(paged))
    const section = screen.getByText("Older turn").closest("section")!
    expect(screen.getByText(explanation).closest("section")).toBe(section)
    const dismiss = within(section).getByRole("button", { name: "Dismiss warning" })
    await act(async () => { fireEvent.click(dismiss); fireEvent.click(dismiss) })
    expect(dismiss).toBeDisabled()
    const event = { generation: "stream", seq: 2, change: { type: "noticeDismissed" as const, id: first.id } }
    view.rerender(chat(merge(paged, [event, event])))
    expect(within(section).getByText(explanation)).toBeVisible()
    expect(within(section).queryByRole("button")).toBeNull()
    expect(scroll).toHaveBeenCalledOnce()
    click("See details")
    expect(screen.getByText(/Codex offered unsupported/).closest("[tabindex]")).toHaveFocus()
    expect(article.querySelector(".result-end")).toBe(marker)
    expect(fetch.mock.calls.map(([url]) => url)).toEqual(["/api/notices/dismiss"])
  } finally { HTMLElement.prototype.scrollIntoView = original }
})

it("holds the visible turn in place when an explanation appears above it", () => {
  const older = { ...result, id: "old", items: [] }
  const ws = workspace({ turns: { items: [result, older], next: null } })
  const view = render(<Conversation target={target} workspace={ws} />)
  const article = screen.getByRole("article")
  Object.defineProperties(article, { scrollHeight: { value: 900 }, clientHeight: { value: 300 } })
  const [first, current] = article.querySelectorAll("section")
  const bannerHeight = () => screen.queryByText("See details") ? 46 : 0
  vi.spyOn(article, "getBoundingClientRect").mockImplementation(() => ({ top: bannerHeight() }) as DOMRect)
  vi.spyOn(first, "getBoundingClientRect").mockReturnValue({ top: -450, bottom: -180 } as DOMRect)
  vi.spyOn(current, "getBoundingClientRect").mockImplementation(() => {
    const top = bannerHeight() + (first.textContent?.includes("Codex didn’t") ? 540 : 420) - article.scrollTop
    return { top, bottom: top + 480 } as DOMRect
  })
  article.scrollTop = 500
  fireEvent.scroll(article)
  const snapshot: Snapshot = { ...ws.snapshot!, notices: [
    { id: crypto.randomUUID(), target, turnId: older.id, reason: "missingChoices", count: 1, dismissed: false },
  ] }
  view.rerender(<Conversation target={target} workspace={{ ...ws, snapshot }} />)
  expect(article.scrollTop).toBe(620)
})

it("keeps a visible approval steady when a warning appears earlier in the same turn", () => {
  const ws = workspace({ pending: [command] })
  const view = render(<Conversation target={target} workspace={ws} />)
  const article = screen.getByRole("article")
  Object.defineProperties(article, { scrollHeight: { value: 1300 }, clientHeight: { value: 300 } })
  const section = article.querySelector("section")!
  const prompt = screen.getByText("Allow once").closest(".inline-request")!
  vi.spyOn(article, "getBoundingClientRect").mockReturnValue({ top: 0, bottom: 300 } as DOMRect)
  vi.spyOn(section, "getBoundingClientRect").mockReturnValue({ top: -500, bottom: 800 } as DOMRect)
  vi.spyOn(prompt, "getBoundingClientRect").mockImplementation(() => {
    const top = (section.querySelector(".warning-detail") ? 520 : 400) - article.scrollTop
    return { top, bottom: top + 900 } as DOMRect
  })
  article.scrollTop = 500
  fireEvent.scroll(article)
  const snapshot: Snapshot = { ...ws.snapshot!, notices: [
    { id: crypto.randomUUID(), target, turnId: result.id, reason: "missingChoices", count: 1, dismissed: false },
  ] }
  view.rerender(<Conversation target={target} workspace={{ ...ws, snapshot }} />)
  expect(prompt.getBoundingClientRect().top).toBe(-100)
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
  expect(screen.getByText(/affected files/)).toBeVisible()
  expect(screen.getByText("Grant root · /tmp/files")).toBeVisible()
  fireEvent.click(document.getElementById("request-" + permissions.token)!.querySelector("button")!)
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

it("clears a local policy confirmation when covered without answering the pending prompt", () => {
  const calls = vi.fn()
  vi.stubGlobal("fetch", calls)
  const ws = workspace({ pending: [command] })
  const view = render(<Conversation target={target} workspace={ws} />)
  click(review)
  view.rerender(<Conversation target={target} workspace={ws} covered />)
  view.rerender(<Conversation target={target} workspace={ws} />)
  expect(screen.queryByRole("button", { name: "Allow and save" })).toBeNull()
  expect(screen.getByRole("button", { name: review })).toBeEnabled()
  expect(calls).not.toHaveBeenCalled()
})

it("requires a fresh visible intersection after Settings covers a completion", () => {
  const calls = vi.fn().mockResolvedValue(new Response(null, { status: 204 }))
  vi.stubGlobal("fetch", calls)
  let intersect!: (entries: { isIntersecting: boolean }[]) => void
  vi.stubGlobal("IntersectionObserver", class {
    constructor(callback: typeof intersect) { intersect = callback }
    observe() {}
    disconnect() {}
  })
  const ws = workspace({ unread: [{ ...target, turnId: result.id }], turns: { items: [result], next: null } })
  const view = render(<Conversation workspace={ws} target={target} />)
  const stale = intersect
  view.rerender(<Conversation workspace={ws} target={target} covered />)
  stale([{ isIntersecting: true }])
  expect(calls).not.toHaveBeenCalled()
  view.rerender(<Conversation workspace={ws} target={target} />)
  expect(calls).not.toHaveBeenCalled()
  intersect([{ isIntersecting: true }])
  expect(calls).toHaveBeenCalledOnce()
})

it("keeps a visible approval steady as a table streams earlier in the same turn", () => {
  const ws = workspace({ pending: [command] })
  const view = render(<Conversation target={target} workspace={ws} />)
  const article = screen.getByRole("article")
  Object.defineProperties(article, { scrollHeight: { value: 1300 }, clientHeight: { value: 300 } })
  const section = article.querySelector("section")!
  const prompt = screen.getByText("Allow once").closest(".inline-request")!
  vi.spyOn(article, "getBoundingClientRect").mockReturnValue({ top: 0, bottom: 300 } as DOMRect)
  vi.spyOn(section, "getBoundingClientRect").mockReturnValue({ top: -500, bottom: 800 } as DOMRect)
  vi.spyOn(prompt, "getBoundingClientRect").mockImplementation(() => {
    const top = (section.querySelector("table") ? 520 : 400) - article.scrollTop
    return { top, bottom: top + 900 } as DOMRect
  })
  article.scrollTop = 500
  fireEvent.scroll(article)
  const snapshot: Snapshot = { ...ws.snapshot!, turns: { next: null, items: [{ ...result, items: [
    { type: "agentMessage", id: "msg", text: "| A | B |\n| --- | --- |\n| a | b |" },
  ] }] } }
  view.rerender(<Conversation target={target} workspace={{ ...ws, snapshot }} />)
  expect(prompt.getBoundingClientRect().top).toBe(-100)
})

it("never displays a matching parent file item as worker evidence", () => {
  const turn = { ...result, items: [{ type: "fileChange", id: "match", text: "Delete parent" }] }
  const file: Pending = { ...base, kind: "file", source: { agentToken: "a", label: "Worker" },
    scope: { itemId: "match", startedAtMs: 1 }, decisions: ["accept", "cancel"] }
  const chat = (fileSummary?: string) => <Conversation target={target} workspace={workspace({
    turns: { items: [turn], next: null }, pending: [{ ...file, fileSummary }],
  })} />
  const view = render(chat())
  expect(screen.getByText("File details unavailable.")).toBeVisible()
  view.rerender(chat("Add worker"))
  expect(screen.getByText("Add worker")).toBeVisible()
})

it("keeps the expanded command through completion and resets it for replacement text", () => {
  function show(text: string, status?: string, output?: string) {
    const turn = { ...result, items: [{ type: "commandExecution", id: "cmd", text, status, output }] }
    return <Conversation target={target} workspace={workspace({ turns: { items: [turn], next: null } })} />
  }
  const script = "echo a\necho b"
  const { rerender } = render(show(script, "inProgress"))
  const toggle = screen.getByRole("button", { name: "Expand" })
  expect(toggle).toHaveAttribute("aria-expanded", "false")
  const label = document.getElementById(toggle.getAttribute("aria-controls")!)!
  expect(label.textContent).toBe("echo a…")
  click("Expand")
  rerender(show(script, "completed", "result"))
  expect(toggle).toHaveAttribute("aria-expanded", "true")
  expect(label.textContent).toBe(script)
  click("Collapse")
  rerender(show(script, undefined, "result"))
  expect(screen.getByText("Output").tagName).toBe("SUMMARY")
  click("Expand")
  rerender(show("pwd"))
  expect(screen.queryByRole("button", { name: "Collapse" })).toBeNull()
  rerender(show("echo c\necho d"))
  expect(screen.getByRole("button", { name: "Expand" })).toBeVisible()
})
