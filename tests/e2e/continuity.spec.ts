import { execFileSync } from "node:child_process"
import { mkdirSync } from "node:fs"
import { join } from "node:path"
import { expect, type Browser, type Page, type Route } from "@playwright/test"
import { receiptSchema } from "../../src/shared/api"
import { snapshotSchema } from "../../src/shared/events"
import { signIn, test, type Fixture } from "./fixture"

async function device(browser: Browser, fixture: Fixture, width: number) {
  // Let Playwright intercept acknowledgements and delayed replies in both engines.
  const page = await browser.newPage({ serviceWorkers: "block", viewport: { width, height: 814 } })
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
async function answerFromTwoDevices(pages: Page[]) {
  const ready = Promise.withResolvers<void>()
  let submitted = 0
  return Promise.all(pages.map(async page => {
    await page.route("**/api/answers", async route => {
      if (++submitted === pages.length) ready.resolve()
      await ready.promise
      await route.continue()
    }, { times: 1 })
    const response = page.waitForResponse("**/api/answers")
    await page.getByRole("button", { name: "Accept", exact: true }).click()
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
