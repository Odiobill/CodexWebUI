import { closeSounds, playAlert, playSound, readSounds, saveSounds, soundStatus } from "../../src/web/sounds"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { createNotifier, createSoundNotifier } from "../../src/web/notifications"
import { subscribe } from "../../src/web/workspace"
import type { Cue } from "../../src/shared/events"

const target = { projectId: "private-project", threadId: "private-thread" }
const cue = (kind: Cue["kind"] = "done"): Cue => ({ kind, target, alias: "opaque", id: crypto.randomUUID() })
const prefs = () => ({ done: true, worker: true, attention: true, awayOnly: true })
const player = () => vi.fn(async () => {})
const messages: unknown[] = []
const tabs = new Set<Channel>()
class Channel {
  constructor() { tabs.add(this) }
  onmessage?: (event: { data: unknown }) => void
  postMessage(data: unknown) {
    messages.push(data)
    for (const other of tabs) if (other !== this) queueMicrotask(() => other.onmessage?.({ data }))
  }
  close() { tabs.delete(this) }
}

beforeEach(() => {
  vi.useFakeTimers()
  let locked = false
  vi.stubGlobal("BroadcastChannel", Channel)
  vi.stubGlobal("document", Object.assign(new EventTarget(), { hidden: false, hasFocus: () => true }))
  vi.stubGlobal("navigator", { locks: {
    async request(name: string, options: LockOptions, run: (lock: object | null) => Promise<void>) {
      if (locked) return run(null)
      locked = true
      try { await run({ name }) } finally { locked = false }
    },
  } })
})
afterEach(() => {
  messages.length = 0
  tabs.clear()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

it("plays once across two tabs and stays silent for catch-up", async () => {
  const tabA = player(), tabB = player()
  const a = createNotifier(tabA, prefs), b = createNotifier(tabB, prefs)
  const event = cue()
  a.live(event)
  b.live(event)
  await vi.advanceTimersByTimeAsync(1000)
  a.live(event)
  b.live(event)
  await vi.advanceTimersByTimeAsync(1000)
  expect(tabA.mock.calls.length + tabB.mock.calls.length).toBe(1)
  expect(JSON.stringify(messages)).not.toContain("private")

  const replayed = vi.fn()
  const socket = { readyState: 1, onopen() {}, onmessage(_event: { data: string }) {}, close() {} }
  vi.stubGlobal("WebSocket", class { constructor() { return socket } })
  vi.stubGlobal("window", Object.assign(new EventTarget(), { clearTimeout }))
  vi.stubGlobal("location", { href: "https://example.test/" })
  const fetch = vi.fn(async (_url: string) => Response.json({
    generation: "g", seq: 0, target: null, projects: [], summaries: [], unread: [], next: {},
    turns: { items: [], next: null }, partials: [], pending: [], notices: [], runtime: { generation: "g", message: "" }, warning: null,
  }))
  vi.stubGlobal("fetch", fetch)
  const render = vi.fn()
  const cancel = vi.fn()
  const stream = subscribe(render, replayed, cancel)
  stream.select()
  const frame = (seq: number) => socket.onmessage({ data: JSON.stringify({ generation: "g", seq, change: { type: "cue", value: event } }) })
  socket.onopen()
  frame(1)
  await vi.advanceTimersByTimeAsync(1)
  expect(render.mock.calls.at(-1)?.[0]).toMatchObject({ connection: "connected", snapshot: { seq: 1 } })
  frame(1)
  expect(replayed).not.toHaveBeenCalled()
  frame(2)
  frame(2)
  socket.onmessage({ data: JSON.stringify({ generation: "g", seq: 3, change: {
    type: "resolved", cueId: event.id, key: { ...target, token: crypto.randomUUID(), generation: "g", requestId: 1 },
  } }) })
  expect(cancel).toHaveBeenCalledExactlyOnceWith(event.id)
  frame(5)
  expect(replayed).toHaveBeenCalledExactlyOnceWith(event)
  expect(fetch.mock.calls.map(args => args[0])).toEqual(["/api/snapshot", "/api/snapshot"])
  stream.close()
})

it.each([false, true])("keeps an attention cue during brief suspension unless resolved=%s", async resolved => {
  const play = player()
  const notifier = createNotifier(play, prefs)
  const socket = { readyState: 1, onopen() {}, onmessage(_event: { data: string }) {}, close() {} }
  vi.stubGlobal("WebSocket", class { constructor() { return socket } })
  vi.stubGlobal("window", Object.assign(new EventTarget(), { clearTimeout }))
  vi.stubGlobal("location", { href: "https://example.test/" })
  vi.stubGlobal("fetch", async () => Response.json({
    generation: "g", seq: 0, target: null, projects: [], summaries: [], unread: [], next: {},
    turns: { items: [], next: null }, partials: [], pending: [], notices: [], runtime: { generation: "g", message: "" }, warning: null,
  }))
  const render = vi.fn()
  const stream = subscribe(render, notifier.live, notifier.cancel)
  stream.select()
  socket.onopen()
  await vi.advanceTimersByTimeAsync(1)
  const event = cue("attention")
  const key = { ...target, token: crypto.randomUUID(), generation: "g", requestId: 1 }
  const frame = (seq: number, change: object) => socket.onmessage({ data: JSON.stringify({ generation: "g", seq, change }) })
  frame(1, { type: "cue", value: event })
  await vi.advanceTimersByTimeAsync(100)
  frame(2, { type: "suspended", key })
  expect(render.mock.calls.at(-1)?.[0].snapshot.seq).toBe(2)
  if (resolved) frame(3, { type: "resolved", key, cueId: event.id })
  await vi.advanceTimersByTimeAsync(500)
  expect(play).toHaveBeenCalledTimes(resolved ? 0 : 1)
  stream.close()
  notifier.close()
})

it("suppresses a viewed parent across tabs, but Settings, hidden pages and global warnings count as away", async () => {
  const play = player()
  const a = createNotifier(play, prefs), b = createNotifier(play, prefs)
  b.viewing(target)
  async function send(event: Cue) {
    a.live(event)
    b.live(event)
    await vi.advanceTimersByTimeAsync(1000)
  }
  await send(cue("worker"))
  expect(play).not.toHaveBeenCalled()
  await send({ ...cue("attention"), alias: null, target: null })
  expect(play).toHaveBeenCalledTimes(1)
  b.viewing(null)
  await send(cue())
  expect(play).toHaveBeenCalledTimes(2)
  b.viewing(target)
  Object.assign(document, { hidden: true })
  await send(cue())
  expect(play).toHaveBeenCalledTimes(3)
})

it("coalesces failure and warning with attention priority and keeps a late tab silent", async () => {
  const play = player()
  const filters = prefs()
  const a = createNotifier(play, () => filters)
  const warning = cue("attention")
  a.live(cue())
  a.live(cue("attention"))
  a.live(warning)
  filters.done = false
  await vi.advanceTimersByTimeAsync(249)
  expect(play).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(20)
  expect(play).toHaveBeenCalledTimes(1)
  const b = createNotifier(play, prefs)
  b.live(warning)
  await vi.advanceTimersByTimeAsync(1000)
  expect(play).toHaveBeenCalledTimes(1)
})

it("prefers a ready player, hands over after close and fails silent without coordination", async () => {
  const cold = player(), ready = player()
  const a = createNotifier(cold, prefs, () => false), b = createNotifier(ready, prefs, () => true)
  const first = cue()
  a.live(first)
  b.live(first)
  await vi.advanceTimersByTimeAsync(1000)
  expect(ready).toHaveBeenCalledTimes(1)
  expect(cold).not.toHaveBeenCalled()
  const second = cue()
  b.live(second)
  a.live(second)
  b.close()
  await vi.advanceTimersByTimeAsync(1000)
  expect(cold).toHaveBeenCalledTimes(1)
  a.close()
  expect(tabs.size).toBe(0)
  vi.stubGlobal("BroadcastChannel", undefined)
  createNotifier(ready, prefs).live(cue())
  await vi.advanceTimersByTimeAsync(1000)
  expect(ready).toHaveBeenCalledTimes(1)
})

it("counts a focused tab reconciling its snapshot and ignores different conversations", async () => {
  const play = player()
  const a = createNotifier(play, prefs), b = createNotifier(play, prefs)
  b.viewing(target, "opaque")
  a.live(cue())
  await vi.advanceTimersByTimeAsync(1000)
  expect(play).not.toHaveBeenCalled()
  b.viewing({ ...target, threadId: "other" }, "other-alias")
  a.live(cue())
  await vi.advanceTimersByTimeAsync(1000)
  expect(play).toHaveBeenCalledTimes(1)
})

it("drops a suspended batch and stays silent when the browser refuses a lock", async () => {
  const play = player()
  const a = createNotifier(play, prefs)
  a.live(cue())
  vi.setSystemTime(Date.now() + 60_000)
  await vi.advanceTimersByTimeAsync(1000)
  expect(play).not.toHaveBeenCalled()
  vi.stubGlobal("navigator", { locks: { request() { throw new Error("blocked") } } })
  a.live(cue())
  await vi.advanceTimersByTimeAsync(1000)
  expect(play).not.toHaveBeenCalled()
})

it("waits for a ready tab receiving the same cue 100 ms later", async () => {
  const cold = vi.fn(async () => { throw new Error("blocked playback") })
  const ready = player()
  const a = createNotifier(cold, prefs, () => false), b = createNotifier(ready, prefs, () => true)
  const event = cue()
  a.live(event)
  await vi.advanceTimersByTimeAsync(100)
  b.live(event)
  await vi.advanceTimersByTimeAsync(1000)
  expect(ready).toHaveBeenCalledTimes(1)
  expect(cold).not.toHaveBeenCalled()
})

it("cancels a rapidly answered request across tabs while retaining an unrelated eligible cue", async () => {
  const play = player()
  const a = createNotifier(play, prefs), b = createNotifier(play, prefs)
  const answered = cue("attention")
  a.live(answered)
  b.live(answered)
  await vi.advanceTimersByTimeAsync(100)
  a.cancel(answered.id)
  await vi.advanceTimersByTimeAsync(1000)
  expect(play).not.toHaveBeenCalled()

  const another = cue("attention")
  a.live(another)
  a.live(cue("worker"))
  await vi.advanceTimersByTimeAsync(100)
  a.cancel(another.id)
  await vi.advanceTimersByTimeAsync(1000)
  expect(play).toHaveBeenCalledTimes(1)
})

function audio() {
  const sources: { buffer?: AudioBuffer; start: ReturnType<typeof vi.fn>; stop: ReturnType<typeof vi.fn> }[] = []
  const gains: number[] = []
  const context = {
    state: "running", onstatechange: null as (() => void) | null, destination: {}, close: vi.fn(async () => {}), resume: vi.fn(async () => {}),
    decodeAudioData: vi.fn(async (bytes: ArrayBuffer) => {
      expect(new TextDecoder().decode(bytes.slice(0, 4))).toBe("RIFF")
      return {}
    }),
    createBufferSource() {
      const source = { start: vi.fn(), stop: vi.fn(), connect: vi.fn() }
      sources.push(source)
      return source
    },
    createGain: () => ({ gain: { set value(volume: number) { gains.push(volume) } }, connect: vi.fn() }),
  }
  vi.stubGlobal("AudioContext", class { constructor() { return context } })
  return { sources, gains, context }
}

it("starts silent and replaces an explicit preview at the selected volume", async () => {
  const { sources, gains, context } = audio()
  expect(readSounds()).toEqual({ sound: "none", volume: 40, done: true, attention: true, worker: false, awayOnly: false })
  const value = { ...readSounds(), sound: "default" as const, attention: false, done: false, awayOnly: true }
  await playSound(readSounds())
  await playSound({ ...value, volume: 0 })
  expect(sources).toHaveLength(0)
  await playSound(value)
  const previous = sources[0]
  expect(previous.start).toHaveBeenCalledOnce()
  await playSound({ ...value, volume: 100 })
  expect(previous.stop).toHaveBeenCalledTimes(1)
  expect(gains).toEqual([0.4, 1])
  expect(context.decodeAudioData).toHaveBeenCalledOnce()
  closeSounds()
  expect(sources[1].stop).toHaveBeenCalledOnce()
  expect(context.close).toHaveBeenCalledOnce()
})

it("plays the selected recording and reuses each decoded sound across alerts and previews", async () => {
  const { sources, context } = audio()
  const chime = { ...readSounds(), sound: "default" as const }
  const boop = { ...chime, sound: "boop" as const }
  await playSound(chime)
  await playSound(boop)
  await playAlert(boop)
  await playSound(chime)
  expect(context.decodeAudioData).toHaveBeenCalledTimes(2)
  const [first, second] = context.decodeAudioData.mock.calls
  expect(new Uint8Array(first[0])).not.toEqual(new Uint8Array(second[0]))
  expect(sources).toHaveLength(4)
  expect(sources[0]).toHaveProperty("buffer", expect.any(Object))
  expect(sources[0].buffer).not.toBe(sources[1].buffer)
  expect(sources[2].buffer).toBe(sources[1].buffer)
  expect(sources[3].buffer).toBe(sources[0].buffer)
  closeSounds()
})

it("drops suspended alerts and retries only a deliberate preview after rejection", async () => {
  const { context, sources } = audio()
  context.state = "suspended"
  const prefs = { ...readSounds(), sound: "default" as const }
  await playAlert(prefs)
  expect(context.resume).not.toHaveBeenCalled()
  expect(soundStatus()).toMatch(/Preview/)
  context.resume.mockRejectedValueOnce(new Error())
  await playSound(prefs)
  expect(sources).toHaveLength(0)
  expect(soundStatus()).toMatch(/Preview/)
  context.resume.mockImplementationOnce(async () => { context.state = "running" })
  await playSound(prefs)
  expect(sources).toHaveLength(1)
  expect(soundStatus()).toBe("")
  closeSounds()
})

it("routes live events through device preferences and cancels pending decoding on logout", async () => {
  const { context, sources } = audio()
  const notifier = createSoundNotifier()
  notifier.live(cue())
  await vi.advanceTimersByTimeAsync(1000)
  expect(context.decodeAudioData).not.toHaveBeenCalled()
  saveSounds({ ...readSounds(), sound: "default" })
  notifier.live(cue("worker"))
  await vi.advanceTimersByTimeAsync(1000)
  expect(sources).toHaveLength(0)
  notifier.live(cue())
  await vi.advanceTimersByTimeAsync(1000)
  expect(sources).toHaveLength(1)
  notifier.close()
  expect(context.close).toHaveBeenCalledOnce()
  const pending = Promise.withResolvers<object>()
  context.decodeAudioData.mockReturnValueOnce(pending.promise)
  const preview = playSound({ ...readSounds(), sound: "default" })
  closeSounds()
  pending.resolve({})
  await preview
  expect(sources).toHaveLength(1)
})

it("retires interrupted playback and recovers a closed device on Preview", async () => {
  const { context, sources } = audio()
  const value = { ...readSounds(), sound: "default" as const }
  await playAlert(value)
  context.state = "suspended"
  context.onstatechange?.()
  expect(sources[0].stop).toHaveBeenCalledOnce()
  expect(soundStatus()).toMatch(/Preview/)
  context.state = "closed"
  const replacement = audio()
  await playSound(value)
  expect(replacement.sources).toHaveLength(1)
  closeSounds()
})

it("drops an alert if the device suspends and resumes during decoding", async () => {
  const { context, sources } = audio()
  const pending = Promise.withResolvers<object>()
  context.decodeAudioData.mockReturnValueOnce(pending.promise)
  const value = { ...readSounds(), sound: "default" as const }
  const alert = playAlert(value)
  expect(context.decodeAudioData).toHaveBeenCalledOnce()
  context.state = "suspended"
  context.onstatechange?.()
  context.state = "running"
  context.onstatechange?.()
  pending.resolve({})
  await alert
  expect(sources).toHaveLength(0)
  expect(soundStatus()).toMatch(/Preview/)
  await playSound(value)
  expect(sources[0].start).toHaveBeenCalledOnce()
  closeSounds()
})
