// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest"
import { createHash, webcrypto } from "node:crypto"
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { AssistantMarkdown } from "../../src/web/AssistantMarkdown"

const coordinates = { projectId: "p", threadId: "t", turnId: "turn", itemId: "item" }
const message = { ...coordinates, final: true }
const id = "a".repeat(32)
const loading = location.origin + "/artifacts/loading"
function placeholder() {
  const tab = { closed: false, opener: window as Window | null, close: vi.fn(), document: {},
    location: { href: "about:blank", replace: vi.fn() } }
  vi.stubGlobal("open", vi.fn(() => tab))
  return tab
}
function click() {
  render(<AssistantMarkdown message={message} text="[Plan](docs/plan.md)" />)
  fireEvent.click(screen.getByRole("button", { name: "Plan" }))
}
beforeEach(() => {
  vi.stubGlobal("crypto", webcrypto)
  vi.stubGlobal("fetch", vi.fn(async () => Response.json({ id })))
})
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

it("opens synchronously once, detaches the opener and replaces the loading route", async () => {
  const tab = placeholder()
  click()
  expect(window.open).toHaveBeenCalledWith("/artifacts/loading", "_blank")
  expect(tab.opener).toBeNull()
  expect(fetch).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole("button"))
  tab.location.href = loading
  await waitFor(() => expect(tab.location.replace).toHaveBeenCalledWith("/artifacts/" + id))
  expect(window.open).toHaveBeenCalledOnce()
  expect(fetch).toHaveBeenCalledOnce()
})

it("resolves identical labels by source occurrence via keyboard with a blocked-tab fallback", async () => {
  const user = userEvent.setup()
  vi.stubGlobal("open", vi.fn(() => null))
  const text = "[Plan](a.md) [**Plan**][b]\n\n[b]: ./b.md#heading"
  const view = render(<AssistantMarkdown message={message} text={text} />)
  const buttons = screen.getAllByRole("button", { name: "Plan" })
  expect(buttons).toHaveLength(2)
  expect(view.container.innerHTML).not.toContain("b.md")
  buttons[1].focus()
  await user.keyboard("{Enter}")
  const link = await screen.findByRole("link", { name: /Open artifact/ })
  expect(link).toHaveAttribute("href", "/artifacts/" + id)
  expect(link).toHaveAttribute("target", "_blank")
  expect(link).toHaveAttribute("rel", "noopener noreferrer")
  const [url, init] = vi.mocked(fetch).mock.calls[0]
  expect(url).toBe("/api/artifacts/resolve")
  expect(init?.method).toBe("POST")
  expect(JSON.parse(String(init?.body))).toEqual({ ...coordinates, kind: "file", occurrence: 1,
    expectedDigest: createHash("sha256").update('["file","b.md"]').digest("hex") })
  view.rerender(<AssistantMarkdown message={message} text={text.replace("b.md", "c.md")} />)
  expect(screen.queryByRole("link")).toBeNull()
})

it.each(["closed", "other route", "cross origin", "new blank", "fragment"])("leaves a %s tab alone", async reason => {
  const tab = placeholder()
  click()
  if (reason === "closed") tab.closed = true
  if (reason === "other route") tab.location.href = location.origin + "/"
  if (reason === "fragment") tab.location.href = loading + "#changed"
  if (reason === "new blank") tab.document = {}
  if (reason === "cross origin") Object.defineProperty(tab.location, "href", { get() { throw new Error() } })
  expect(await screen.findByRole("link", { name: /Open artifact/ })).toBeVisible()
  expect(tab.location.replace).not.toHaveBeenCalled()
  expect(tab.close).not.toHaveBeenCalled()
})

it.each(["bad id", "failure", "navigated"])("reports %s in chat and closes only untouched tabs", async reason => {
  const tab = placeholder()
  vi.mocked(fetch).mockResolvedValueOnce(reason === "bad id" ? Response.json({ id: "../bad" }) :
    Response.json({ message: "/sensitive" }, { status: 503 }))
  click()
  if (reason === "navigated") tab.location.href = location.origin + "/other"
  expect(await screen.findByRole("alert")).not.toHaveTextContent("/sensitive")
  expect(tab.close).toHaveBeenCalledTimes(reason === "navigated" ? 0 : 1)
  expect(tab.location.replace).not.toHaveBeenCalled()
  expect(screen.getByRole("button")).toBeEnabled()
})

it("ignores reentrant activation while opening the placeholder", async () => {
  const tab = placeholder()
  vi.mocked(window.open).mockImplementationOnce(() => {
    fireEvent.click(screen.getByRole("button"))
    return null
  })
  click()
  await screen.findByRole("link")
  expect(window.open).toHaveBeenCalledOnce()
  expect(fetch).toHaveBeenCalledOnce()
  expect(tab.location.replace).not.toHaveBeenCalled()
})

it.each([[413, "Artifact is too large."], [415, "Unsupported artifact."]] as const)("explains a %s rejection", async (status, text) => {
  placeholder()
  vi.mocked(fetch).mockResolvedValueOnce(Response.json({ message: "/sensitive" }, { status }))
  click()
  expect(await screen.findByRole("alert")).toHaveTextContent(text)
})
