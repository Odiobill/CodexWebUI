import { pwdScope } from "../fixtures/approval"
import { expect, type Page } from "@playwright/test"
import { signIn, test, type Fixture } from "./fixture"

async function manifestDisplay(page: Page) {
  const manifest = await page.evaluate(async () => {
    const link = document.querySelector<HTMLLinkElement>('link[rel="manifest"]')
    if (!link) return null
    return (await fetch(link.href)).json()
  })
  if (!manifest) return null
  expect(manifest.start_url).toBe("/")
  await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute("content", manifest.theme_color)
  expect(manifest.icons).toEqual(expect.arrayContaining([
    expect.objectContaining({ sizes: "192x192" }),
    expect.objectContaining({ sizes: "512x512", src: expect.any(String) }),
    expect.objectContaining({ sizes: "512x512", purpose: "maskable" }),
  ]))
  const large = manifest.icons.filter((icon: { sizes: string }) => icon.sizes === "512x512")
  const standard = large.find((icon: { purpose?: string }) => (icon.purpose ?? "any") === "any")
  const maskable = large.find((icon: { purpose?: string }) => icon.purpose === "maskable")
  expect(standard?.src).toEqual(expect.any(String))
  expect(standard.src).not.toBe(maskable.src)
  for (const { src, sizes } of manifest.icons) {
    expect(await page.evaluate(async url => {
      const icon = new Image()
      icon.src = url
      await icon.decode()
      return icon.naturalWidth + "x" + icon.naturalHeight
    }, src)).toBe(sizes)
  }
  return manifest.display
}

async function cachedPrivateUrls(page: Page) {
  return page.evaluate(async () => {
    const requests = await Promise.all((await caches.keys()).map(async key => (await caches.open(key)).keys()))
    const assets = [...document.querySelectorAll<HTMLScriptElement | HTMLLinkElement>('script[src], link[rel="stylesheet"]')]
      .map(node => node instanceof HTMLScriptElement ? node.src : node.href)
    const urls = requests.flat().map(request => request.url)
    if (!urls.length || assets.some(url => !urls.includes(url))) throw new Error("Missing precached assets")
    return urls.filter(url => (assets.length && !assets.includes(url)) || !/\/assets\/[^/]+-[\w-]{8}\.(css|js)$/.test(url))
  })
}

async function drawer(page: Page, mobile: boolean) {
  if (mobile) await page.getByRole("button", { name: "Projects and chats" }).tap()
}

async function openThread(page: Page, fixture: Fixture, isMobile: boolean) {
  await signIn(page, fixture)
  await drawer(page, isMobile)
  const thread = page.getByRole("button", { name: /^Backup dry run/ })
  await expect(thread).toBeEnabled()
  await thread.press("Enter")
  await expect(page.getByText(/Added a private preview/)).toBeVisible()
}

test("keeps authenticated content out of offline caches", async ({ page, fixture, isMobile }) => {
  await page.goto(fixture.origin + "/ready")
  await page.evaluate(async () => {
    await caches.open("codex-public-obsolete")
    await caches.open("unrelated")
  })
  await openThread(page, fixture, isMobile)
  expect(await manifestDisplay(page)).toBe("standalone")
  await page.waitForFunction(() => !!navigator.serviceWorker.controller, undefined, { timeout: 5000 })
  await drawer(page, isMobile)
  await page.getByRole("button", { name: "Settings", exact: true }).click()
  await page.getByRole("button", { name: "Subscription", exact: true }).click()
  await expect(page.getByRole("region", { name: "Settings" }).getByRole("progressbar")).toBeVisible()
  if (isMobile) await page.getByRole("button", { name: "Back to Settings" }).click()
  await page.getByRole("button", { name: "Installed plugins" }).click()
  await expect(page.getByText("No installed plugins")).toBeVisible()
  const keys = await page.evaluate(() => caches.keys())
  expect(keys).toContain("unrelated")
  expect(keys).not.toContain("codex-public-obsolete")
  expect(await cachedPrivateUrls(page)).toEqual([])
  fixture.offline(true)
  await page.reload()
  await expect(page.getByText("Connection required")).toBeVisible()
  await expect(page.getByText(/private preview|dry-run|Gateway/)).toHaveCount(0)
  expect(await cachedPrivateUrls(page)).toEqual([])
  fixture.offline(false)
  await page.getByText("Try again").click()
  await expect(page.getByText(/Added a private preview/)).toBeVisible()
  expect(await cachedPrivateUrls(page)).toEqual([])
})

test("keeps long labels in bounds and a local draft through reconnect, then clears private UI", async ({
  page, fixture, isMobile,
}, testInfo) => {
  await openThread(page, fixture, isMobile)
  const editor = page.getByLabel("Message Codex")
  const send = page.getByRole("button", { name: "Send message" })
  await expect(editor).toBeInViewport()
  await expect(page.getByRole("heading", { name: /^Backup dry run/ })).toBeVisible()
  await expect(page.locator("header")).toContainText("Gateway extended-")
  await expect(page.getByRole("button", { name: "Rename conversation", exact: true })).toBeInViewport()
  expect(await page.locator("header").evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true)
  await page.screenshot({ path: testInfo.outputPath("workspace.png"), scale: "css" })

  const sends: string[] = []
  page.on("request", request => { if (request.url().endsWith("/api/turns")) sends.push(request.url()) })
  await editor.fill("Draft for later")
  await expect(send).toBeEnabled()
  fixture.offline(true)
  await expect(page.getByText(/Disconnected. Your view is stale/)).toBeVisible()
  await expect(send).toBeDisabled()
  await editor.press("Enter")
  fixture.offline(false)
  await expect(send).toBeEnabled()
  await expect(editor).toHaveValue(/Draft for later/)
  expect(sends).toEqual([])

  await drawer(page, isMobile)
  await page.getByRole("button", { name: "Sign out" }).click()
  await expect(page.getByLabel("Owner password")).toBeVisible()
  await expect(page.getByText(/private preview|dry-run|Gateway/)).toHaveCount(0)
  await expect(editor).toHaveCount(0)
  await expect(page).toHaveURL(fixture.origin + "/")
  expect(await page.evaluate(() => localStorage.getItem("selection"))).toBeNull()
})

test("long project labels leave the search result title visible", async ({ page, fixture, isMobile }) => {
  await signIn(page, fixture)
  await drawer(page, isMobile)
  await page.getByRole("button", { name: "Search chats" }).click()
  await page.getByRole("searchbox").fill("Backup")
  await expect(page.getByRole("dialog").getByText(/^Backup dry run/)).toBeVisible()
})

test("keeps private names, messages and worker details out of URLs, logs, storage and caches", async ({ page, fixture, isMobile }) => {
  const observed: string[] = []
  page.on("console", event => observed.push(event.text()))
  page.on("pageerror", error => observed.push(error.message))
  page.on("request", request => observed.push(request.url()))
  page.on("websocket", socket => observed.push(socket.url()))
  await openThread(page, fixture, isMobile)
  await page.waitForFunction(() => !!navigator.serviceWorker.controller)
  await page.getByRole("button", { name: "Rename conversation" }).click()
  await expect(page.getByRole("button", { name: "Generate title" })).toBeDisabled()
  await page.getByLabel("Title", { exact: true }).fill("ConfidentialName")
  await page.getByRole("button", { name: "Save", exact: true }).click()
  await expect(page.getByRole("heading", { name: "ConfidentialName" })).toBeVisible()
  // The live name can arrive before the save response closes the modal.
  await expect(page.getByRole("dialog")).toHaveCount(0)
  await page.getByLabel("Message Codex").fill("ConfidentialMessage")
  await expect(page.getByLabel("Message Codex")).toHaveValue("ConfidentialMessage")
  await page.getByRole("button", { name: "Send message" }).click()
  await expect(page.getByRole("button", { name: "Steer" })).toBeVisible()
  const child = fixture.app.runtime.current!
  await child.call("fixture/spawn", { threadId: "backup", childId: "ConfidentialWorker" })
  await child.call("fixture/approval", {
    threadId: "ConfidentialWorker", scope: { ...pwdScope, reason: "ConfidentialReason" },
  })
  await expect(page.getByText("ConfidentialReason")).toBeVisible()
  await page.getByLabel("Message Codex").fill("ConfidentialDraft")
  await drawer(page, isMobile)
  await page.getByRole("button", { name: "Settings", exact: true }).click()
  await page.getByRole("button", { name: "Notifications" }).click()
  await page.getByRole("combobox", { name: "Sound" }).selectOption("default")
  const storage = await page.evaluate(() => JSON.stringify([localStorage, sessionStorage, location.href]))
  expect(storage).toContain("codex-sounds")
  expect([storage, ...observed].join("\n")).not.toMatch(/Confidential|Gateway extended|dry-run flag|private preview/i)
  expect(await cachedPrivateUrls(page)).toEqual([])
})
