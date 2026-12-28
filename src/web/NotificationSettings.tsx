import { useEffect, useState, useSyncExternalStore } from "react"
import { playSound, readSounds, saveSounds, soundKey, soundStatus, soundsTemporary, subscribeStatus, type SoundPrefs } from "./sounds"

const events = [
  ["done", "A conversation finishes"],
  ["attention", "Codex needs my attention"],
  ["worker", "A delegated agent finishes"],
] as const

export function NotificationSettings() {
  const [prefs, setPrefs] = useState(readSounds)
  const failure = useSyncExternalStore(subscribeStatus, soundStatus)
  useEffect(() => {
    function sync(event: StorageEvent) {
      if (!event.key || event.key === soundKey) setPrefs(readSounds())
    }
    window.addEventListener("storage", sync)
    return () => window.removeEventListener("storage", sync)
  }, [])
  function update(edit: Partial<SoundPrefs>) {
    saveSounds({ ...prefs, ...edit })
    setPrefs(readSounds())
  }
  return <div className="notification-settings">
    <p>Sounds apply to this browser while the app is open. Your browser may block background playback.</p>
    <label className="row">Sound
      <select value={prefs.sound} onChange={event => update({ sound: event.target.value === "default" ? "default" : "none" })}>
        <option value="none">No sound</option>
        <option value="default">Default</option>
        <option value="boop" disabled>Boop</option>
      </select>
    </label>
    <p>Boop is unavailable until the spoken recording is approved.</p>
    <fieldset disabled={prefs.sound === "none"}>
      <legend>Playback</legend>
      <div className="row">
        <label htmlFor="sound-volume">Volume</label>
        <input id="sound-volume" type="range" min="0" max="100" value={prefs.volume}
          onChange={event => update({ volume: event.target.valueAsNumber })} />
        <span>{prefs.volume}%</span>
      </div>
      <button onClick={() => void playSound(prefs)}>Preview</button>
      {failure && <p role="status">{failure}</p>}
      <fieldset>
        <legend>Play a sound when</legend>
        {events.map(([key, label]) => <label key={key}>
          <input type="checkbox" checked={prefs[key]} onChange={event => update({ [key]: event.target.checked })} />
          {label}
        </label>)}
      </fieldset>
      <fieldset>
        <legend>When to play</legend>
        {[false, true].map(awayOnly => <label key={String(awayOnly)}>
          <input type="radio" name="sound-visibility" checked={prefs.awayOnly === awayOnly} onChange={() => update({ awayOnly })} />
          {awayOnly ? "Only when I’m away from the chat" : "Always"}
        </label>)}
      </fieldset>
    </fieldset>
    {soundsTemporary() && <p role="status">Storage is unavailable. Changes apply only in this tab until you sign out or reload.</p>}
  </div>
}
