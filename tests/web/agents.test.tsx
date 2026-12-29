// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest"
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react"
import { afterEach, expect, it, vi } from "vitest"
import type { Activity, AgentView } from "../../src/shared/agents"
import type { Pending, Snapshot } from "../../src/shared/events"
import { Conversation } from "../../src/web/Conversation"

const target = { projectId: "p", threadId: "parent" }
const agent = (): AgentView => ({ label: "Atlas", agentToken: crypto.randomUUID(), turnToken: crypto.randomUUID(), state: "waiting" })
const first = agent(), second = { ...agent(), via: "Nova" }
const activity: Activity = { target, agents: [first, second], parent: "interrupted" }
function question(id: number, worker?: AgentView): Pending {
  return { ...target, token: crypto.randomUUID(), generation: "g", turnId: "old", requestId: id,
    source: worker && { agentToken: worker.agentToken, label: worker.label, via: worker.via },
    text: "Question " + id, kind: "mcp", scope: { serverName: "Example", mode: "form" },
    decisions: ["accept", "cancel"], fields: { type: "object", properties: { ["Value " + id]: { type: "string" } } } }
}
const one = question(1, first), two = question(2, second), three = question(3, second), parent = question(4)
const refresh = vi.fn()
function chat(pending: Pending[], entry = activity, covered = false) {
  const snapshot: Snapshot = { target, generation: "stream", seq: 1, pending, projects: [], summaries: [], partials: [], unread: [],
    reviewer: { choice: null, revision: 0, observed: null, availability: "unknown" },
    preferences: { reviewer: { choice: null, revision: 0 }, predictions: { enabled: false, revision: 0 }, naming: { enabled: false, revision: 0 } },
    runtime: { generation: "g", message: "" }, warning: null, turns: { items: [], next: null }, next: {}, notices: [], activity: [entry] }
  return <Conversation target={target} covered={covered} workspace={{ connection: "connected", snapshot, refresh, loadTurns: vi.fn(), loadThreads: vi.fn() }} />
}
const card = (p: Pending) => document.getElementById("request-" + p.token)!
const toggle = (p: Pending) => fireEvent.click(card(p).querySelector("button")!)
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  vi.clearAllMocks()
  localStorage.clear()
  history.replaceState(null, "", "/")
})

it("keeps sibling edits while reviewing the earliest unanswered card", async () => {
  const fetch = vi.fn().mockResolvedValue(new Response(null, { status: 204 }))
  vi.stubGlobal("fetch", fetch)
  const view = render(chat([one, two, three, parent]))
  expect(screen.getByText(/2 agents still active/)).toBeVisible()
  expect(screen.getByText(/Main task stopped/)).toBeVisible()
  expect(screen.getByText(/4 requests awaiting your input/)).toBeVisible()
  expect(card(parent)).toHaveTextContent("Main task")
  expect(card(two)).toHaveTextContent("via Nova")
  expect(card(one)).toHaveTextContent("Atlas 1")
  expect(card(two)).toHaveTextContent("Atlas 2")
  const firstInput = screen.getByLabelText("Value 1")
  fireEvent.change(firstInput, { target: { value: "draft" } })
  expect(screen.getByLabelText("Value 2")).not.toBeVisible()
  fireEvent.click(screen.getByText(/2 agents still active/))
  expect(screen.getByText(/CLI/)).toBeVisible()
  fireEvent.click(screen.getByRole("button", { name: /Review Atlas 2/ }))
  expect(card(two)).toHaveFocus()
  expect(screen.getByLabelText("Value 2")).toBeVisible()
  toggle(two)
  expect(screen.getByLabelText("Value 2")).not.toBeVisible()
  toggle(two)
  fireEvent.click(within(card(two)).getByText("Accept"))
  await screen.findByText("Answered")
  expect(JSON.parse(fetch.mock.calls[0][1].body)).toMatchObject({ agentToken: second.agentToken, key: { token: two.token } })
  view.rerender(chat([one, three, parent]))
  expect(firstInput).toBeVisible()
  expect(firstInput).toHaveValue("draft")
  firstInput.focus()
  view.rerender(chat([one, parent]))
  expect(firstInput).toHaveFocus()
  fireEvent.click(within(card(one)).getByText("Accept"))
  await screen.findByText("Answered")
  expect(JSON.parse(fetch.mock.calls[1][1].body)).toMatchObject({ agentToken: first.agentToken, decision: { values: { "Value 1": "draft" } } })
  view.rerender(chat([parent]))
  expect(screen.getByLabelText("Value 4")).toBeVisible()
})

it("confirms one current worker stop and invalidates stale confirmations", async () => {
  HTMLDialogElement.prototype.showModal = function () { this.open = true }
  HTMLDialogElement.prototype.close = function () { this.open = false }
  const fetch = vi.fn().mockRejectedValue(new Error())
  vi.stubGlobal("fetch", fetch)
  const view = render(chat([one]))
  const clickStop = () => fireEvent.click(screen.getByRole("button", { name: "Stop Atlas 1" }))
  fireEvent.click(screen.getByText(/2 agents still active/))
  clickStop()
  expect(screen.getByRole("dialog")).toHaveTextContent(/Changes.*remain.*Other agents may continue/)
  fireEvent.keyDown(screen.getByText("Cancel", { selector: "dialog button" }), { key: "Escape" })
  expect(screen.queryByRole("dialog")).toBeNull()
  clickStop()
  view.rerender(chat([one], activity, true))
  expect(screen.queryByRole("dialog")).toBeNull()
  view.rerender(chat([one]))
  clickStop()
  const next = { ...first, turnToken: crypto.randomUUID() }
  const changed = { ...activity, agents: [next, second] }
  view.rerender(chat([one], changed))
  expect(screen.queryByRole("dialog")).toBeNull()
  expect(fetch).not.toHaveBeenCalled()
  clickStop()
  fireEvent.click(screen.getByRole("button", { name: "Stop agent" }))
  expect(await screen.findByText(/Stop delivery uncertain/)).toBeVisible()
  view.rerender(chat([one], changed, true))
  view.rerender(chat([one], changed))
  expect(screen.getByText(/Stop delivery uncertain/)).toBeVisible()
  expect(screen.getByRole("button", { name: "Stop Atlas 1" })).toBeDisabled()
  view.rerender(chat([one], { ...activity, agents: [{ ...next }, second] }))
  expect(screen.getByRole("button", { name: "Stop Atlas 1" })).toBeEnabled()
  expect(refresh).toHaveBeenCalledOnce()
  expect(fetch).toHaveBeenCalledOnce()
  expect(fetch.mock.calls[0][0]).toBe("/api/agents/stop")
  expect(JSON.parse(fetch.mock.calls[0][1].body)).toEqual({ ...target, generation: "g", turnToken: next.turnToken, agentToken: next.agentToken })
  view.rerender(chat([], { ...activity, parent: "unknown", agents: [{ ...next, state: "unknown" }] }))
  expect(screen.getByText("Main task status unknown")).toBeVisible()
  expect(screen.getByRole("button", { name: "Stop Atlas" })).toBeDisabled()
  view.rerender(chat([], { ...activity, agents: [] }))
  expect(screen.queryByText(/still active/)).toBeNull()
})

it("expands the exact Settings selection and clears a collapsed worker rule review", () => {
  const cmd: Pending = { ...target, token: crypto.randomUUID(), generation: "g", turnId: "old", requestId: 5,
    source: one.source, text: "", kind: "command", scope: { kind: "command", itemId: "x", startedAtMs: 1 },
    options: [{ kind: "exec", prefix: ["pwd"] }, { kind: "cancel" }] }
  const view = render(chat([parent, cmd], activity, true))
  view.rerender(<Conversation {...chat([parent, cmd]).props} focusToken={cmd.token} />)
  expect(card(cmd)).toHaveFocus()
  const review = () => fireEvent.click(screen.getByRole("button", { name: /Allow and save a rule/ }))
  review()
  expect(screen.getByText(/Save this command prefix/).parentElement).toHaveTextContent("Atlas 1")
  fireEvent.click(screen.getByRole("button", { name: "Back" }))
  review()
  toggle(cmd)
  toggle(cmd)
  expect(screen.queryByRole("button", { name: "Back" })).toBeNull()
})

it("routes off-page phone attention and the Settings chooser to individual worker cards", async () => {
  const { App } = await import("../../src/web/App")
  const session = await import("../../src/web/session")
  const workspace = await import("../../src/web/workspace")
  vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener() {}, removeEventListener() {} }))
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(null, { status: 204 })))
  vi.spyOn(session, "useSession").mockReturnValue({ session: { id: "owner", expiresAt: Date.now() + 60000, csrfToken: "test" },
    error: "", pending: false, authenticate: vi.fn(), logout: vi.fn() })
  const ws = chat([one, two]).props.workspace
  ws.snapshot.projects = [{ id: "p", name: "Example", path: "/tmp/example", available: true }]
  vi.spyOn(workspace, "useWorkspace").mockReturnValue(ws)
  render(<App />)
  const click = async (name: string | RegExp) => fireEvent.click(await screen.findByRole("button", { name }))
  expect(screen.getByRole("button", { name: "Projects and chats" })).toHaveAccessibleDescription("Waiting for input")
  await click("Projects and chats")
  await click(/Conversation.*Waiting for input/)
  expect(card(one)).toHaveFocus()
  await click("Projects and chats")
  await click("Settings")
  await click("Review")
  await click(/2\. Example/)
  await screen.findByRole("textbox", { name: "Value 2" })
  expect(card(two)).toHaveFocus()
})

it("warns before a follow-up when agents remain after interruption", async () => {
  const { Composer } = await import("../../src/web/Composer")
  const workspace = chat([one]).props.workspace
  workspace.snapshot.projects = [{ id: "p", name: "Example", path: "/tmp/example", available: true }]
  render(<Composer {...target} workspace={workspace} onDraft={vi.fn()} onCreated={vi.fn()} />)
  fireEvent.change(screen.getByLabelText("Message Codex"), { target: { value: "continue" } })
  expect(screen.getByText(/Agents.*still working.*directory/)).toBeVisible()
  expect(screen.getByRole("button", { name: "Send message" })).toBeEnabled()
})

it.each([false, true])("keeps CLI handoff guidance for image-only follow-ups after interruption (sibling %s)", async sibling => {
  const { Composer } = await import("../../src/web/Composer")
  vi.stubGlobal("URL", class extends URL {
    static override createObjectURL() { return "blob:test" }
    static override revokeObjectURL() {}
  })
  const workspace = chat([one]).props.workspace
  workspace.snapshot.projects = [{ id: "p", name: "Example", path: "/tmp/example", available: true }]
  if (sibling) workspace.snapshot.summaries = [{ ...target, threadId: "other", state: "active", title: "Other", updatedAt: 1, unread: false }]
  render(<Composer {...target} workspace={workspace} onDraft={vi.fn()} onCreated={vi.fn()} />)
  fireEvent.change(screen.getByLabelText("Choose images"), {
    target: { files: [new File(["local"], "image.png", { type: "image/png" })] },
  })
  expect(screen.getByLabelText("Message Codex")).toHaveValue("")
  expect(screen.getByRole("button", { name: "Send message" })).toBeEnabled()
  if (sibling) expect(screen.getByText(/Another chat is working/)).toBeVisible()
  expect(screen.getByText(/Wait before switching to the CLI/)).toBeVisible()
})
