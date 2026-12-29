// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest"
import { createHash, webcrypto } from "node:crypto"
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { Conversation } from "../../src/web/Conversation"
import type { Workspace } from "../../src/web/workspace"

const target = { threadId: "t", projectId: "p" }
const html = "<h1>Test</h1>"
const marker = "[[codex-web-ui-preview:" + JSON.stringify({ v: 1, file: "a.html",
  sha256: createHash("sha256").update(html).digest("hex"), title: "Test" }) + "]]"
const legacy = '\uE200visualize\uE202{"path":"/private/here.html","mode":"wide"}\uE201'
function chat(text = marker, state = "completed", connection = "connected", covered = false, unread = false) {
  const workspace = { connection, snapshot: { target, runtime: { generation: "g" },
    turns: { items: [{ id: "turn", state, items: [{ id: "item", type: "agentMessage", text }] }], next: null },
    projects: [{ id: "p", available: true }], pending: [], notices: [], unread: unread ? [{ ...target, turnId: "turn" }] : [], summaries: [] } } as unknown as Workspace
  return <Conversation target={target} workspace={workspace} covered={covered} />
}
beforeEach(() => {
  vi.stubGlobal("crypto", webcrypto)
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ html })))
  HTMLDialogElement.prototype.show = function () { this.open = true }
  HTMLDialogElement.prototype.showModal = function () { this.open = true }
  HTMLDialogElement.prototype.close = function () { this.open = false }
})
afterEach(() => { cleanup(); vi.unstubAllGlobals() })
const open = () => fireEvent.click(screen.getByRole("button", { name: "Open preview" }))
it("redacts legacy references, leaves examples literal and requires finality", () => {
  const view = render(chat(legacy + "\n\n~~~\n" + marker + "\n~~~"))
  expect(screen.getByText("Preview unavailable in this client")).toBeVisible()
  expect(document.body.textContent).not.toContain("/private")
  expect(screen.getByText(marker)).toBeVisible()
  view.rerender(chat(marker, "inProgress"))
  expect(screen.queryByRole("button", { name: "Open preview" })).toBeNull()
  expect(fetch).not.toHaveBeenCalled()
})

it("requests only identities on activation, rejects spoofed handshakes and discards a replaced item", async () => {
  const view = render(chat())
  expect(fetch).not.toHaveBeenCalled()
  open()
  const frame = await screen.findByTitle("Isolated preview")
  expect(frame.getAttribute("sandbox")).toBe("allow-scripts")
  const init = vi.mocked(fetch).mock.calls[0][1]!
  expect(JSON.parse(String(init.body))).toEqual({ ...target, turnId: "turn", itemId: "item", occurrence: 0 })
  const port = { postMessage: vi.fn(), close: vi.fn() }
  window.dispatchEvent(new MessageEvent("message", { data: "preview-ready", source: window, origin: "null", ports: [port as never] }))
  expect(port.postMessage).not.toHaveBeenCalled()
  view.rerender(chat("replacement"))
  expect(frame.isConnected).toBe(false)
  view.rerender(chat())
  expect(screen.queryByTitle("Isolated preview")).toBeNull()
})
it.each(["close", "offline", "settings"])("drops a late preview response on %s", async reason => {
  const gate = Promise.withResolvers<Response>()
  vi.mocked(fetch).mockReturnValueOnce(gate.promise)
  const view = render(chat())
  open()
  if (reason === "close") fireEvent.click(screen.getByRole("button", { name: "Close preview" }))
  else view.rerender(chat(marker, "completed", reason === "offline" ? "offline" : "connected", reason === "settings"))
  await act(async () => gate.resolve(Response.json({ html })))
  view.rerender(chat())
  await waitFor(() => expect(screen.queryByTitle("Isolated preview")).toBeNull())
  expect(fetch).toHaveBeenCalledTimes(1)
})

it("will not run a changed revision returned for the same occurrence", async () => {
  vi.mocked(fetch).mockResolvedValueOnce(Response.json({ html: "different" }))
  render(chat())
  open()
  expect(await screen.findByText(/Preview changed/)).toBeVisible()
  expect(document.querySelector("iframe")).toBeNull()
})

it("binds the private port to one challenge, opaque origin and exact frame", async () => {
  render(chat())
  open()
  const frame = await screen.findByTitle("Isolated preview") as HTMLIFrameElement
  const send = vi.spyOn(frame.contentWindow!, "postMessage").mockImplementation(() => {})
  fireEvent.load(frame)
  const { challenge } = send.mock.calls[0][0]
  const port = { postMessage: vi.fn(), close: vi.fn() }
  function handshake(source: Window, origin = "null", key = challenge) {
    window.dispatchEvent(new MessageEvent("message", { data: { type: "preview-ready", challenge: key },
      source, origin, ports: [port as never] }))
  }
  handshake(window)
  handshake(frame.contentWindow!, location.origin)
  handshake(frame.contentWindow!, "null", "wrong")
  expect(port.postMessage).not.toHaveBeenCalled()
  handshake(frame.contentWindow!)
  handshake(frame.contentWindow!)
  expect(port.postMessage).toHaveBeenCalledExactlyOnceWith(html)
  expect(port.close).toHaveBeenCalledOnce()
})

it("defers read receipts through expansion and restores focus to the actual launcher", async () => {
  let intersect: ((entries: { isIntersecting: boolean }[]) => void) | undefined
  vi.stubGlobal("IntersectionObserver", class {
    constructor(callback: typeof intersect) { intersect = callback }
    observe() {}
    disconnect() {}
  })
  const view = render(chat())
  fireEvent.click(screen.getByRole("button", { name: "Expand preview" }))
  await screen.findByTitle("Isolated preview")
  view.rerender(chat(marker, "completed", "connected", false, true))
  const reads = () => vi.mocked(fetch).mock.calls.filter(([url]) => url === "/api/read")
  intersect?.([{ isIntersecting: true }])
  expect(reads()).toHaveLength(0)
  fireEvent.click(screen.getByRole("button", { name: "Restore preview" }))
  expect(reads()).toHaveLength(0)
  intersect!([{ isIntersecting: true }])
  expect(reads()).toHaveLength(1)
  fireEvent.click(screen.getByRole("button", { name: "Close preview" }))
  expect(screen.getByRole("button", { name: "Expand preview" })).toHaveFocus()
})

it("destroys the frame when the containing assistant message changes around the same marker", async () => {
  const view = render(chat())
  open()
  const frame = await screen.findByTitle("Isolated preview")
  view.rerender(chat(marker + "\n\nRevised"))
  expect(frame.isConnected).toBe(false)
})

it("opens a standalone preview by canonical marker without activating the inline frame", async () => {
  vi.stubGlobal("open", vi.fn(() => null))
  vi.mocked(fetch).mockResolvedValueOnce(Response.json({ id: "p".repeat(32) }))
  render(chat(marker.replace('{"v"', '{ "v"')))
  fireEvent.click(screen.getByRole("button", { name: "Open in new tab" }))
  expect(await screen.findByRole("link", { name: /Open artifact/ })).toBeVisible()
  const canonical = marker.slice("[[codex-web-ui-preview:".length, -2)
  expect(JSON.parse(String(vi.mocked(fetch).mock.calls[0][1]?.body))).toEqual({
    ...target, turnId: "turn", itemId: "item", kind: "preview", occurrence: 0,
    expectedDigest: createHash("sha256").update(JSON.stringify(["preview", canonical])).digest("hex"),
  })
  expect(document.querySelector("iframe")).toBeNull()
  expect(screen.getByRole("button", { name: "Open preview" })).toBeEnabled()
})
