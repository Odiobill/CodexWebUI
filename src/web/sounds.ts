import boop from "./sounds/boop.wav?inline"
import chime from "./sounds/default.wav?inline"
import { z } from "zod"

const recordings = { default: chime, boop }
const schema = z.object({
  sound: z.enum(["none", "default", "boop"]),
  volume: z.number().int().min(0).max(100),
  done: z.boolean(), attention: z.boolean(), worker: z.boolean(), awayOnly: z.boolean(),
})
export type SoundPrefs = z.infer<typeof schema>
const silent: SoundPrefs = { sound: "none", volume: 40, done: true, attention: true, worker: false, awayOnly: false }
export const soundKey = "codex-sounds"
let temporary: SoundPrefs | undefined

function validated(value: unknown): SoundPrefs {
  const result = schema.safeParse(value)
  if (!result.success) return { ...silent }
  return result.data
}

export function readSounds(): SoundPrefs {
  if (temporary) return { ...temporary }
  try { return validated(JSON.parse(localStorage.getItem(soundKey) ?? "null")) }
  catch { return { ...silent } }
}

export function saveSounds(value: SoundPrefs) {
  const prefs = validated(value)
  stopSounds()
  try {
    localStorage.setItem(soundKey, JSON.stringify(prefs))
    temporary = undefined
  } catch { temporary = prefs }
}

let context: AudioContext | undefined
const decoded = new Map<keyof typeof recordings, Promise<AudioBuffer>>()
let active: AudioBufferSourceNode | undefined
let sequence = 0
let pendingAlert: number | undefined
const unavailable = "Sound couldn’t play. Use Preview to try again."
let failure = ""
const listeners = new Set<() => void>()

export function soundStatus() { return failure }
export function subscribeStatus(listener: () => void) {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}
function status(message: string) {
  failure = message
  listeners.forEach(listener => listener())
}

export function stopSounds() {
  sequence++
  active?.stop()
  active = undefined
}

export function closeSounds() {
  stopSounds()
  void context?.close().catch(() => {})
  decoded.clear()
  context = temporary = undefined
  status("")
}

export function audioReady() {
  return context ? context.state === "running" && !failure : !!navigator.userActivation?.hasBeenActive
}

export function playAlert(value: SoundPrefs) { return play(value, false) }
export function playSound(value: SoundPrefs) { return play(value, true) }

async function play(value: SoundPrefs, preview: boolean) {
  stopSounds()
  if (value.sound === "none" || !value.volume) return
  const current = sequence
  const expired = Date.now() + 1500
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    if (!context || context.state === "closed") {
      decoded.clear()
      const device = context = new AudioContext()
      device.onstatechange = () => {
        if (context === device && (active || pendingAlert === sequence) && device.state !== "running") {
          stopSounds()
          status(unavailable)
        }
      }
    }
    const audio = context
    if (audio.state !== "running" && preview) {
      await Promise.race([audio.resume(), new Promise(resolve => { timer = setTimeout(resolve, 1500) })])
    }
    if (current !== sequence) return
    if (audio.state !== "running") throw new Error()
    const sound = value.sound
    let recording = decoded.get(sound)
    if (!recording) {
      const bytes = Uint8Array.from(atob(recordings[sound].split(",")[1]), c => c.charCodeAt(0))
      recording = audio.decodeAudioData(bytes.buffer).catch(error => {
        if (context === audio) decoded.delete(sound)
        throw error
      })
      decoded.set(sound, recording)
    }
    if (!preview) pendingAlert = current
    const buffer = await recording
    if (current !== sequence) return
    if (audio.state !== "running" || Date.now() >= expired) throw new Error()
    const source = audio.createBufferSource()
    const gain = audio.createGain()
    gain.gain.value = value.volume / 100
    source.buffer = buffer
    source.connect(gain)
    gain.connect(audio.destination)
    source.onended = () => { if (active === source) active = undefined }
    source.start()
    active = source
    status("")
  } catch {
    if (current === sequence) status(unavailable)
  } finally {
    if (pendingAlert === current) pendingAlert = undefined
    clearTimeout(timer)
  }
}

export function soundsTemporary() { return temporary !== undefined }
