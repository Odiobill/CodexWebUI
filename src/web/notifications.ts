import { audioReady, closeSounds, playAlert, readSounds, soundKey, stopSounds } from "./sounds"
import type { Target } from "../shared/api"
import { sameTarget, type Cue } from "../shared/events"

type Filters = Record<Cue["kind"] | "awayOnly", boolean>
type Vote = { id: string; alias: string | null; viewed: boolean; ready: boolean }
type Claim = { id: string; claimed: true }

const windowMs = 250
const lifetime = 10_000

export function createNotifier(play: () => Promise<void>, preferences: () => Filters,
  ready = () => navigator.userActivation?.hasBeenActive ?? true) {
  let channel: BroadcastChannel | undefined
  let viewing: Target | null = null
  let alias: string | null = null
  let timer: ReturnType<typeof setTimeout> | undefined
  let started = 0
  let pending: Cue[] = []
  const seen = new Map<string, number>()
  const claimed = new Map<string, number>()
  const viewed = new Map<string, number>()
  const readyPeers = new Map<string, number>()

  function remember(map: Map<string, number>, id: string) {
    if (map.size >= 512) map.delete(map.keys().next().value!)
    map.set(id, Date.now() + lifetime)
  }
  function recent(map: Map<string, number>, id: string) {
    return (map.get(id) ?? 0) > Date.now()
  }
  function close() {
    clearTimeout(timer)
    pending = []
    channel?.close()
    channel = undefined
  }
  function retire(id: string) {
    // The batch may already be awaiting a peer vote or a lock.
    remember(claimed, id)
    pending = pending.filter(event => event.id !== id)
    if (!pending.length) {
      clearTimeout(timer)
      timer = undefined
    }
  }
  function send(message: Vote | Claim) {
    try { channel?.postMessage(message) } catch { close() }
  }
  function focused() {
    return !document.hidden && document.hasFocus()
  }
  function watching(event: Cue) {
    return !!event.target && sameTarget(viewing, event.target) && focused()
  }

  try {
    if (typeof navigator.locks?.request === "function") {
      channel = new BroadcastChannel("codex-live-cues")
      channel.onmessageerror = close
      channel.onmessage = ({ data }: MessageEvent<Vote | Claim>) => {
        if (!data || typeof data.id !== "string") return
        if ("claimed" in data) {
          retire(data.id)
        } else if (recent(claimed, data.id)) {
          // A newly opened tab may have missed the original claim.
          send({ id: data.id, claimed: true })
        } else {
          if (data.ready) remember(readyPeers, data.id)
          if (data.viewed) remember(viewed, data.id)
          else if (alias && alias === data.alias && focused()) {
            send({ id: data.id, alias, viewed: true, ready: false })
          }
        }
      }
    }
  } catch { close() }

  async function flush() {
    timer = undefined
    const batch = pending
    pending = []
    const deadline = started + 1500
    if (!channel || Date.now() > deadline) return
    if (!ready() && batch.some(event => recent(readyPeers, event.id))) {
      // A peer may have just started its own coalescing window.
      await new Promise(resolve => setTimeout(resolve, windowMs))
    }
    await navigator.locks.request("codex-live-player", { ifAvailable: true }, async lock => {
      if (!channel || !lock || Date.now() > deadline) return
      const filters = preferences()
      const eligible = batch.filter(event => !recent(claimed, event.id) && filters[event.kind] &&
        (!filters.awayOnly || !(watching(event) || recent(viewed, event.id))))
      const chosen = eligible.find(event => event.kind === "attention") ?? eligible[0]
      if (!chosen) return
      for (const event of batch) {
        remember(claimed, event.id)
        send({ id: event.id, claimed: true })
      }
      if (!channel) return
      // Even instantaneous playback must keep the lease through competing votes.
      void play().catch(() => {})
      await new Promise(resolve => setTimeout(resolve, windowMs))
    })
  }

  return {
    viewing(target: Target | null, selectedAlias: string | null = null) {
      viewing = target
      alias = target && selectedAlias
    },
    cancel(id: string) {
      retire(id)
      send({ id, claimed: true })
    },
    live(event: Cue) {
      if (!channel || recent(seen, event.id) || recent(claimed, event.id)) return
      remember(seen, event.id)
      const viewedHere = watching(event)
      if (viewedHere) remember(viewed, event.id)
      const available = ready()
      send({ id: event.id, alias: event.alias, viewed: viewedHere, ready: available })
      if (!channel || !preferences()[event.kind] || pending.length >= 512) return
      pending.push(event)
      if (timer === undefined) {
        started = Date.now()
        timer = setTimeout(() => { void flush().catch(() => {}) }, windowMs)
      }
    },
    close,
  }
}

export function createSoundNotifier() {
  function filters() {
    const prefs = readSounds()
    return prefs.sound === "none" || !prefs.volume
      ? { done: false, worker: false, attention: false, awayOnly: false }
      : prefs
  }
  const notifier = createNotifier(() => playAlert(readSounds()), filters, () => {
    const prefs = readSounds()
    return prefs.sound !== "none" && prefs.volume > 0 && audioReady()
  })
  function sync(event: StorageEvent) {
    if (!event.key || event.key === soundKey) stopSounds()
  }
  globalThis.addEventListener?.("storage", sync)
  return {
    ...notifier,
    close() {
      globalThis.removeEventListener?.("storage", sync)
      notifier.close()
      closeSounds()
    },
  }
}
