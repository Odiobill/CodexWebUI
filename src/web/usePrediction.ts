import { useLayoutEffect, useRef, useState } from "react"
import type { Target } from "../shared/api"
import { promptResult } from "../shared/names"
import { cancelTitle, request } from "./client"

type Source = Target & { expectedName: string | null; sourceTurnId: string; revision: number; generation: string }

const notices = {
  busy: "Wait for the current work to finish.",
  unavailable: "Prediction unavailable. Check your model in Settings.",
  abstained: "No suggestion for this reply.",
  stale: "Conversation changed. Try again.",
}

export function usePrediction(source?: Source) {
  const key = JSON.stringify(source)
  const active = useRef<AbortController | null>(null)
  const [state, setState] = useState<{ pending?: boolean; text?: string; notice?: string }>({})
  function dismiss() {
    active.current?.abort()
    active.current = null
    setState({})
  }
  useLayoutEffect(() => {
    setState({})
    return () => {
      active.current?.abort()
      active.current = null
    }
  }, [key])

  async function generate() {
    if (!source || active.current) return
    const { generation: _generation, ...input } = source
    const requestId = crypto.randomUUID()
    const controller = active.current = new AbortController()
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(20000)])
    const cancel = () => { void cancelTitle(input, requestId).catch(() => {}) }
    signal.addEventListener("abort", cancel, { once: true })
    setState({ pending: true })
    try {
      const result = promptResult.parse(await request("/api/threads/suggest-prompt", {
        method: "POST", body: JSON.stringify({ ...input, requestId }), signal,
      }))
      if (active.current === controller && !signal.aborted) {
        setState(result.status === "suggested" ? { text: result.text } : { notice: notices[result.status] })
      }
    } catch {
      if (active.current === controller) setState({ notice: notices.unavailable })
    } finally {
      signal.removeEventListener("abort", cancel)
      if (active.current === controller) active.current = null
    }
  }
  return { ...state, generate, dismiss }
}
