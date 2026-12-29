import { execFileSync } from "node:child_process"
import { once } from "node:events"
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { connect, type AddressInfo, type Socket } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createServer } from "node:tls"
import { test as base, expect, type Browser, type Page } from "@playwright/test"
import { hash } from "argon2"
import { buildApp } from "../../src/server/app.js"
import { readConfig } from "../../src/server/config.js"
import { openStore } from "../../src/server/store.js"

export interface Fixture {
  origin: string
  root: string
  app: ReturnType<typeof buildApp>
  password: string
  projectId: string
  collected: string[]
  offline(value: boolean): void
  restartAfterLostReceipt(): Promise<void>
  close(): Promise<void>
}

export async function startFixture(): Promise<Fixture> {
  const root = mkdtempSync(join(tmpdir(), "codex-browser-"))
  const host = "127.0.0.1"
  const sockets = new Set<Socket>()
  let disconnected = false
  let port: number
  let app: Fixture["app"] | undefined
  let db: ReturnType<typeof openStore> | undefined
  const proxy = createServer(socket => {
    if (disconnected) return socket.destroy()
    const upstream = connect(port, host)
    socket.on("error", () => socket.destroy()).on("close", () => upstream.destroy())
    upstream.on("error", () => upstream.destroy()).on("close", () => socket.destroy())
    socket.pipe(upstream).pipe(socket)
  })
  proxy.on("connection", socket => {
    sockets.add(socket)
    socket.on("close", () => sockets.delete(socket))
  })

  function offline(value: boolean) {
    disconnected = value
    if (value) for (const socket of sockets) socket.destroy()
  }

  async function close() {
    offline(true)
    if (proxy.listening) await new Promise<void>(resolve => proxy.close(() => resolve()))
    await app?.close()
    db?.close()
    rmSync(root, { force: true, recursive: true })
  }

  try {
    execFileSync("openssl", ["req", "-x509", "-newkey", "ec", "-pkeyopt", "ec_paramgen_curve:prime256v1",
      "-nodes", "-days", "1", "-subj", "/CN=localhost", "-addext", "subjectAltName=IP:" + host,
      "-keyout", "key.pem", "-out", "cert.pem"], { cwd: root, stdio: "pipe" })
    proxy.setSecureContext({ key: readFileSync(join(root, "key.pem")), cert: readFileSync(join(root, "cert.pem")) })
    proxy.listen(0, host)
    await once(proxy, "listening")
    const origin = "https://" + host + ":" + (proxy.address() as AddressInfo).port
    const cwd = join(root, "gateway")
    mkdirSync(cwd)
    const codex = join(root, "fake-codex.mjs")
    copyFileSync("tests/fixtures/fake-codex.mjs", codex)
    writeFileSync(codex + ".e2e", cwd)
    const config = readConfig({ ORIGIN: origin, STATE_DIR: join(root, "state"), CODEX_PATH: codex })
    db = openStore(config.stateDir)
    const password = "browser-fixture"
    db.prepare("INSERT INTO owner VALUES (1, ?)").run(await hash(password))
    app = buildApp(config, db, { runtime: true })
    const collected: string[] = []
    app.all("/collector", async request => { collected.push(request.method); return "collected" })
    const session = app.projects.forSession("fixture")
    const project = await session.register("Gateway " + "extended-".repeat(10), await session.preview(cwd, false))
    await app.listen({ host, port: 0 })
    port = (app.server.address() as AddressInfo).port
    async function restartAfterLostReceipt() {
      await app!.close()
      // Model a service crash before it saved the native acknowledgement.
      db!.exec("UPDATE operations SET state='pending', turnId=NULL, settledAt=NULL")
      db!.close()
      db = openStore(config.stateDir)
      app = buildApp(config, db, { runtime: true })
      await app.listen({ host, port: 0 })
      port = (app.server.address() as AddressInfo).port
    }
    return { origin, root, collected, get app() { return app! }, password, projectId: project.id, offline, restartAfterLostReceipt, close }
  } catch (error) {
    await close()
    throw error
  }
}

export const test = base.extend<{ fixture: Fixture }>({
  fixture: async ({}, use) => {
    const fixture = await startFixture()
    try { await use(fixture) } finally { await fixture.close() }
  },
})

export async function signIn(page: Page, fixture: Fixture) {
  await page.goto(fixture.origin)
  const password = page.getByLabel("Owner password")
  await password.fill(fixture.password)
  await password.press("Enter")
  await page.getByRole("heading", { name: "Choose a project" }).waitFor()
}

export async function device(browser: Browser, fixture: Fixture, width: number) {
  // Let Playwright intercept acknowledgements and delayed replies in both engines.
  const page = await browser.newPage({ serviceWorkers: "block", viewport: { width, height: 814 }, hasTouch: width < 720 })
  await signIn(page, fixture)
  return page
}

export async function select(page: Page, name: RegExp) {
  if (page.viewportSize()!.width < 720) await page.getByRole("button", { name: "Projects and chats" }).click()
  await page.getByRole("complementary").getByRole("button", { name }).click()
}

export async function start(page: Page, project: string, text: string) {
  await select(page, new RegExp("^New chat in " + project))
  await page.getByLabel("Message Codex").fill(text)
  await page.getByRole("button", { name: "Send message" }).click()
  await expect(page.getByRole("article").getByText(text, { exact: true })).toBeVisible()
  await expect(page.getByRole("button", { name: "Steer" })).toBeVisible()
}

// Simulate subscription eligibility and sampling only on this fixture's synthetic connection.
// Keep normal initialization and every conversation operation on stdio.
export function syntheticTitles(fixture: Fixture) {
  const samples: Array<{ turn: string; resolve(title: string | null): void }> = []
  fixture.app.runtime.current!.checkSubscription = async () => true
  fixture.app.runtime.current!.sample = ({ expectedTurnId: turn, prompt }) => {
    const { promise, resolve } = Promise.withResolvers<string | null>()
    const id = samples.push({ turn, resolve })
    return { id, result: promise.then(title => ({
      responseId: String(id), sourceTurnId: turn, text: JSON.stringify(prompt.includes('{"prompt":') ? { prompt: title } : { title }),
      inputTokens: null, cachedInputTokens: null, outputTokens: null,
    })) }
  }
  return samples
}
