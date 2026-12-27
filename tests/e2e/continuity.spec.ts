import { execFileSync } from "node:child_process"
import { mkdirSync } from "node:fs"
import { join } from "node:path"
import { expect, type Browser, type Page, type Route } from "@playwright/test"
import { openStore } from "../../src/server/store"
import { receiptSchema } from "../../src/shared/api"
import { answerSchema, requestKeySchema, snapshotSchema } from "../../src/shared/events"
import { pwdScope } from "../fixtures/approval"
import { signIn, test, type Fixture } from "./fixture"

async function device(browser: Browser, fixture: Fixture, width: number) {
  // Let Playwright intercept acknowledgements and delayed replies in both engines.
  const page = await browser.newPage({ serviceWorkers: "block", viewport: { width, height: 814 }, hasTouch: width < 720 })
  await signIn(page, fixture)
  return page
}

async function select(page: Page, name: RegExp) {
  if (page.viewportSize()!.width < 720) await page.getByRole("button", { name: "Projects and chats" }).click()
  await page.getByRole("complementary").getByRole("button", { name }).click()
}

async function start(page: Page, project: string, text: string) {
  await select(page, new RegExp("^New chat in " + project))
  await page.getByLabel("Message Codex").fill(text)
  await page.getByRole("button", { name: "Send message" }).click()
  await expect(page.getByRole("article").getByText(text, { exact: true })).toBeVisible()
  await expect(page.getByRole("button", { name: "Steer" })).toBeVisible()
}

async function visibleTurnIdsAfterReopen(page: Page, threadId: string) {
  const snapshot = page.waitForResponse(response => {
    const url = new URL(response.url())
    return url.pathname === "/api/snapshot" && url.searchParams.get("threadId") === threadId
  })
  await select(page, /^Review backup/)
  const { turns } = snapshotSchema.parse(await (await snapshot).json())
  const article = page.getByRole("article")
  await expect(article.locator("section")).toHaveCount(1)
  await expect(article.getByText("Review backup", { exact: true })).toBeVisible()
  await expect(article.getByText("Checking files", { exact: true })).toBeVisible()
  const consent = article.getByRole("checkbox", { name: /Consent/ })
  await expect(consent).toBeVisible()
  await expect(consent).not.toBeChecked()
  return turns.items.map(t => t.id)
}

// Hold both genuine form submissions until neither browser can withdraw its
// request in response to the winner's WebSocket update.
async function answerFromTwoDevices(pages: Page[], name = "Accept"): Promise<number[]> {
  const ready = Promise.withResolvers<void>()
  let submitted = 0
  return Promise.all(pages.map(async page => {
    await page.route("**/api/answers", async route => {
      if (++submitted === pages.length) ready.resolve()
      await ready.promise
      await route.continue()
    }, { times: 1 })
    const response = page.waitForResponse("**/api/answers")
    const group = page.getByRole("group", { name: name === "Accept" ? "MCP request" : "Command approval" })
    await group.getByRole("button", { name, exact: true }).click()
    return (await response).status()
  }))
}

test("continues after every client closes", async ({ browser, fixture }) => {
  const { app, origin, root } = fixture
  const path = join(root, "docs")
  mkdirSync(path)
  const projects = app.projects.forSession("fixture")
  await projects.register("Docs", await projects.preview(path, false))
  const desktop = await device(browser, fixture, 1190)
  const mobile = await device(browser, fixture, 389)
  const accepted = Promise.withResolvers<unknown>()
  await desktop.route("**/api/turns", async route => {
    const response = await route.fetch()
    accepted.resolve(await response.json())
    await route.abort()
  }, { times: 1 })
  await start(desktop, "Gateway", "Review backup")
  const receipt = receiptSchema.parse(await accepted.promise)
  expect(receipt).toMatchObject({ state: "accepted", threadId: expect.any(String), turnId: expect.any(String) })
  const { threadId, turnId: startedId } = receipt
  await expect(desktop).toHaveURL(origin + "/#/p/" + fixture.projectId + "/t/" + threadId)

  await start(desktop, "Gateway", "Check storage")
  await expect(desktop.getByText("Another chat is working in this directory.")).toBeVisible()
  await start(mobile, "Docs", "Check guide")
  await Promise.all([desktop.context().close(), mobile.context().close()])

  const child = app.runtime.current!
  await child.call("fixture/question", { threadId })
  const phone = await device(browser, fixture, 389)
  const laptop = await device(browser, fixture, 1190)
  for (const page of [phone, laptop]) {
    expect(await visibleTurnIdsAfterReopen(page, threadId!)).toEqual([startedId])
  }
  expect((await answerFromTwoDevices([phone, laptop])).sort()).toEqual([200, 409])
  for (const page of [phone, laptop]) {
    await expect(page.getByRole("article").getByText("Completed")).toBeVisible()
    await expect(page.getByRole("checkbox")).toHaveCount(0)
    await expect(page.getByRole("article").getByText("Checking files", { exact: true })).toBeVisible()
  }

  const session = await (await laptop.request.get(origin + "/api/session")).json()
  execFileSync(process.execPath, ["dist/server/owner.js", "revoke", session.id], {
    env: { ...process.env, ORIGIN: origin, STATE_DIR: join(root, "state") },
  })
  await expect(laptop.getByLabel("Owner password")).toBeVisible()
  const fake = await child.call("fixture/status", {}) as {
    receivedDecisions: unknown[]; active: string[]; starts: number; threads: number
  }
  expect(fake.receivedDecisions).toEqual([{ action: "accept", content: { consent: false } }])
  expect(fake.starts).toBe(3)
  expect(fake.threads).toBe(3)
  expect(fake.active.sort()).toEqual(["Check guide", "Check storage"])

  await select(phone, /^Check storage/)
  await expect(phone.getByRole("button", { name: "Steer" })).toBeVisible()
  await child.call("fixture/question", { threadId: phone.url().split("/").at(-1) })
  const delayed = Promise.withResolvers<Route>()
  await phone.route("**/api/answers", route => delayed.resolve(route), { times: 1 })
  const stale = phone.waitForResponse("**/api/answers")
  await phone.getByRole("button", { name: "Accept", exact: true }).click()
  const reply = await delayed.promise
  await expect(child.call("exit", {})).rejects.toThrow()
  await expect.poll(() => !!app.runtime.current && app.runtime.current !== child).toBe(true)
  await reply.continue()
  expect((await stale).status()).toBe(409)
  await expect(phone.getByRole("checkbox")).toHaveCount(0)
  expect(app.requests.pending()).toEqual([])
  await Promise.all([phone.context().close(), laptop.context().close()])
})

test("reviews a crashed submission from a fresh device before retrying", async ({ browser, fixture }) => {
  const desktop = await device(browser, fixture, 1190)
  await start(desktop, "Gateway", "Check storage")
  await desktop.context().close()
  await fixture.restartAfterLostReceipt()
  const phone = await device(browser, fixture, 389)
  expect(await phone.evaluate(() => sessionStorage.length)).toBe(0)
  const review = phone.getByRole("button", { name: "Review delivery" })
  await expect(review).toBeVisible()
  await review.click()
  await expect(phone.getByText(/could duplicate/i)).toBeVisible()
  await expect(phone.getByLabel("Message Codex")).toHaveValue("")
  await phone.getByLabel("Message Codex").fill("Check storage")
  await phone.getByRole("button", { name: "Use new chat" }).click()
  expect(await fixture.app.runtime.current!.call("fixture/status", {})).toMatchObject({ starts: 0 })
  await phone.getByRole("button", { name: "Send message" }).click()
  await expect(phone.getByRole("button", { name: "Steer" })).toBeVisible()
  expect(await fixture.app.runtime.current!.call("fixture/status", {})).toMatchObject({ starts: 1 })
  await phone.context().close()
})

test("allows a manual answer after a dropped POST and confirmation of the same pending question", async ({ browser, fixture }) => {
  const phone = await device(browser, fixture, 389)
  await start(phone, "Gateway", "Check consent")
  const child = fixture.app.runtime.current!
  await child.call("fixture/question", { threadId: phone.url().split("/").at(-1) })
  const accept = phone.getByRole("button", { name: "Accept", exact: true })
  await expect(accept).toBeVisible()
  const snapshot = phone.waitForResponse(response => response.url().includes("/api/snapshot?"))
  await phone.route("**/api/answers", route => route.abort(), { times: 1 })
  await accept.click()
  expect((await snapshot).ok()).toBe(true)
  await expect(accept).toBeEnabled()
  expect(await child.call("fixture/status", {})).toMatchObject({ receivedDecisions: [] })
  await accept.click()
  await expect(phone.getByRole("article").getByText("Completed")).toBeVisible()
  expect(await child.call("fixture/status", {})).toMatchObject({
    receivedDecisions: [{ action: "accept", content: { consent: false } }],
  })
  await phone.context().close()
})

test("keeps a local draft and image in New chat when another device's first send is confirmed", async ({ browser, fixture }) => {
  const desktop = await device(browser, fixture, 1190)
  await start(desktop, "Gateway", "Remote request")
  await desktop.context().close()
  // Keep the native history and its client ID while simulating a lost receipt.
  const store = openStore(join(fixture.root, "state"))
  try { store.exec("UPDATE operations SET state='uncertain', turnId=NULL, settledAt=NULL") }
  finally { store.close() }
  const phone = await device(browser, fixture, 389)
  const draft = phone.getByLabel("Message Codex")
  await select(phone, /^New chat in Gateway/)
  await draft.fill("Unrelated request")
  await phone.getByLabel("Choose images").setInputFiles("public/icon-192.png")
  const preview = phone.getByRole("img", { name: "icon-192.png" })
  await expect(preview).toBeVisible()
  await phone.getByRole("button", { name: "Review delivery" }).click()
  await expect(phone.getByRole("article").getByText("Remote request")).toBeVisible()
  await expect(draft).toHaveValue("")
  await expect(preview).toHaveCount(0)
  await select(phone, /^New chat in Gateway/)
  await expect(draft).toHaveValue("Unrelated request")
  await expect(preview).toBeVisible()
  expect(await fixture.app.runtime.current!.call("fixture/status", {})).toMatchObject({ starts: 1 })
  await phone.context().close()
})

const commandGroup = (page: Page) => page.getByRole("group", { name: "Command approval" })
const ruleLabel = "Allow and save a rule for commands starting with “pwd”"
const savedRule = { decision: { acceptWithExecpolicyAmendment: { execpolicy_amendment: ["pwd"] } } }
const missingChoices = { ...pwdScope, availableDecisions: undefined }

async function emitApproval(fixture: Fixture, threadId: string, scope: Record<string, unknown> = pwdScope) {
  const child = fixture.app.runtime.current!
  const timeout = Promise.withResolvers<never>()
  const timer = setTimeout(() => timeout.reject(new Error("No fixture/approval acknowledgement")), 2000)
  try {
    expect(await Promise.race([child.call("fixture/approval", { threadId, scope }), timeout.promise])).toBe(true)
  } finally { clearTimeout(timer) }
  return child
}

async function disconnectedApproval(browser: Browser, fixture: Fixture, scope: Record<string, unknown> = pwdScope) {
  const desktop = await device(browser, fixture, 1190)
  await start(desktop, "Gateway", "Review backup")
  const threadId = desktop.url().split("/").at(-1)!
  await desktop.context().close()
  const child = await emitApproval(fixture, threadId, scope)
  return { child, threadId }
}

async function reopenReview(browser: Browser, fixture: Fixture, width: number, threadId: string) {
  const page = await device(browser, fixture, width)
  await page.emulateMedia({ colorScheme: width === 389 ? "dark" : "light" })
  await select(page, /^Review backup/)
  await expect(page).toHaveURL(fixture.origin + "/#/p/" + fixture.projectId + "/t/" + threadId)
  return page
}

test.describe("command approval survives every browser closing", () => {
  for (const [action, expected] of [
    ["allow once", { decision: "accept" }],
    ["save prefix rule", savedRule],
    ["cancel", { decision: "cancel" }],
  ] as const) {
    test(action, async ({ browser, fixture }) => {
      const { child, threadId } = await disconnectedApproval(browser, fixture)
      const phone = await reopenReview(browser, fixture, 389, threadId)
      const laptop = await reopenReview(browser, fixture, 1190, threadId)
      for (const page of [phone, laptop]) {
        const group = commandGroup(page)
        await expect(group.getByRole("button")).toHaveCount(3)
        await expect(group.getByRole("button")).toHaveText(["Allow once", ruleLabel, "Cancel and stop this turn"])
        await expect(group.getByText("pwd", { exact: true })).toBeVisible()
      }
      const group = commandGroup(phone)
      if (action === "allow once") {
        await commandGroup(laptop).getByRole("button", { name: ruleLabel }).click()
        await expect(commandGroup(laptop).getByRole("button", { name: "Back" })).toBeFocused()
        await group.getByRole("button", { name: "Allow once" }).tap()
      } else if (action === "save prefix rule") {
        await group.getByRole("button", { name: /save a rule/ }).tap()
        await expect(group.getByRole("button", { name: "Back" })).toBeFocused()
        await expect(group.getByText('["pwd"]', { exact: true })).toBeVisible()
        expect(await child.call("fixture/status", {})).toMatchObject({ receivedDecisions: [] })
        await group.getByRole("button", { name: "Allow and save", exact: true }).tap()
      } else {
        await group.getByRole("button", { name: "Cancel and stop this turn" }).tap()
      }
      for (const page of [phone, laptop]) {
        await expect(commandGroup(page)).toHaveCount(0)
        await expect(page.getByRole("article").getByText(action === "cancel" ? "Interrupted" : "Completed")).toBeVisible()
        await page.context().close()
      }
      const status = await child.call("fixture/status", {}) as { receivedDecisions: unknown[] }
      expect(status.receivedDecisions).toEqual([expected])
    })
  }
})

test.describe("command approval races and lost acknowledgements", () => {
  test("accepts only one simultaneous answer", async ({ browser, fixture }) => {
    const { child, threadId } = await disconnectedApproval(browser, fixture)
    const phone = await reopenReview(browser, fixture, 389, threadId)
    const laptop = await reopenReview(browser, fixture, 1190, threadId)
    const statuses = await answerFromTwoDevices([phone, laptop], "Allow once")
    expect(statuses.sort()).toEqual([200, 409])
    for (const page of [phone, laptop]) {
      await expect(commandGroup(page)).toHaveCount(0)
      await page.context().close()
    }
    expect(await child.call("fixture/status", {})).toMatchObject({ receivedDecisions: [{ decision: "accept" }] })
  })

  for (const forwarded of [false, true]) {
    test("drops " + (forwarded ? "the acknowledgement" : "the submission"), async ({ browser, fixture }) => {
      const page = await device(browser, fixture, 389)
      await start(page, "Gateway", "Review backup")
      const child = await emitApproval(fixture, page.url().split("/").at(-1)!)
      const group = commandGroup(page)
      const rule = group.getByRole("button", { name: ruleLabel })
      const confirm = group.getByRole("button", { name: "Allow and save", exact: true })
      await rule.tap()
      const attempts: string[] = []
      await page.route("**/api/answers", async route => {
        attempts.push(answerSchema.parse(route.request().postDataJSON()).key.token)
        if (attempts.length > 1) return route.continue()
        if (forwarded) expect((await route.fetch()).status()).toBe(200)
        await route.abort()
      })
      const refresh = Promise.withResolvers<Route>()
      await page.route("**/api/snapshot?*", route => refresh.resolve(route), { times: 1 })
      await confirm.tap()
      const snapshot = await refresh.promise
      if (!forwarded) {
        await expect(rule).toBeDisabled()
        await expect(group.getByText(/Delivery uncertain/)).toBeVisible()
      }
      const response = await snapshot.fetch()
      const { pending } = snapshotSchema.parse(await response.json())
      await snapshot.fulfill({ response })
      if (forwarded) {
        expect(pending).toEqual([])
        await expect(page.getByText(/Delivery uncertain/)).toBeVisible()
        await expect(group).toHaveCount(0)
        expect(attempts).toHaveLength(1)
      } else {
        expect(pending.map(p => p.token)).toEqual(attempts)
        await expect(group.getByText(/This request is still open/)).toBeVisible()
        await expect(rule).toBeEnabled()
        await expect(confirm).toHaveCount(0)
        expect(await child.call("fixture/status", {})).toMatchObject({ receivedDecisions: [] })
        await rule.tap()
        await confirm.tap()
        await expect(group).toHaveCount(0)
        expect(attempts).toEqual([pending[0].token, pending[0].token])
      }
      await expect(page.getByRole("article").getByText("Completed")).toBeVisible()
      expect(await child.call("fixture/status", {})).toMatchObject({ receivedDecisions: [savedRule] })
      await page.context().close()
    })
  }

  test("requires fresh review after disconnect", async ({ browser, fixture }) => {
    const cwd = "/work/" + "subdirectory".repeat(18)
    const { child, threadId } = await disconnectedApproval(browser, fixture, { ...pwdScope, cwd })
    const page = await reopenReview(browser, fixture, 389, threadId)
    const group = commandGroup(page)
    const rule = group.getByRole("button", { name: ruleLabel })
    const back = group.getByRole("button", { name: "Back" })
    await expect(group.getByText(cwd)).toBeVisible()
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
    expect(await group.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true)
    await page.getByLabel("Message Codex").press("Enter")
    await rule.press("Enter")
    await expect(back).toBeFocused()
    await page.keyboard.press("Escape")
    await rule.tap()
    await back.tap()
    await rule.tap()
    await expect(back).toBeFocused()
    fixture.offline(true)
    await expect(page.getByText(/Disconnected. Your view is stale/)).toBeVisible()
    await expect(back).toHaveCount(0)
    await expect(rule).toBeDisabled()
    fixture.offline(false)
    await expect(rule).toBeEnabled()
    await expect(back).toHaveCount(0)
    expect(await child.call("fixture/status", {})).toMatchObject({ receivedDecisions: [] })
    await page.context().close()
  })
})

test("command approval warning survives completion and dismissal reaches another device", async ({ browser, fixture }) => {
  const { child, threadId } = await disconnectedApproval(browser, fixture, missingChoices)
  await expect.poll(() => child.call("fixture/status", {})).toMatchObject({ receivedDecisions: [{ code: -32601 }], active: [] })
  const page = await reopenReview(browser, fixture, 389, threadId)
  await expect(page.getByRole("button", { name: "See details" })).toBeVisible()
  await expect(commandGroup(page)).toHaveCount(0)
  await expect(page.getByRole("button", { name: /^(Allow|Cancel|Decline)/ })).toHaveCount(0)
  await expect(page.getByRole("article").getByText("Completed")).toBeVisible()
  await page.getByRole("button", { name: "See details" }).click()
  const explanation = page.getByRole("article").getByText(/Codex didn’t specify which decisions are available/)
  await expect(explanation).toBeInViewport()
  const laptop = await reopenReview(browser, fixture, 1190, threadId)
  await expect(laptop.getByRole("button", { name: "Dismiss warning" })).toBeVisible()
  await laptop.getByRole("button", { name: "Dismiss warning" }).click()
  for (const device of [page, laptop]) {
    await expect(device.getByRole("button", { name: "See details" })).toHaveCount(0)
    await expect(device.getByRole("button", { name: "Dismiss warning" })).toHaveCount(0)
  }
  await page.reload()
  await expect(explanation).toBeVisible()
  await expect(page.getByRole("button", { name: "See details" })).toHaveCount(0)
  expect(await child.call("fixture/status", {})).toMatchObject({ receivedDecisions: [{ code: -32601 }] })
  await Promise.all([page.context().close(), laptop.context().close()])
})

test("command approval controls and warnings expire on fixture restart", async ({ browser, fixture }) => {
  const page = await device(browser, fixture, 1190)
  await start(page, "Gateway", "Missing choices")
  await emitApproval(fixture, page.url().split("/").at(-1)!, missingChoices)
  await expect(page.getByRole("button", { name: "See details" })).toBeVisible()
  await start(page, "Gateway", "Review backup")
  await emitApproval(fixture, page.url().split("/").at(-1)!)
  await expect(commandGroup(page)).toBeVisible()
  const snapshot = async () => snapshotSchema.parse(await (await page.request.get(fixture.origin + "/api/snapshot")).json())
  const before = await snapshot()
  expect(before.notices).toHaveLength(1)
  const key = requestKeySchema.strip().parse(before.pending[0])
  await fixture.restartAfterLostReceipt()
  expect(await snapshot()).toMatchObject({ target: null, pending: [], notices: [] })
  const { csrfToken } = await (await page.request.get(fixture.origin + "/api/session")).json()
  const stale = await page.request.post(fixture.origin + "/api/answers", {
    headers: { origin: fixture.origin, "x-csrf-token": csrfToken },
    data: { key, decision: { action: "command", index: 0 } },
  })
  expect(stale.status()).toBe(409)
  await page.context().close()
})
