import { useEffect, useState } from "react"
import { sessionSchema, targetSchema, type Session, type Target } from "../shared/api"
import { ApiError, message, request, setNonce } from "./client"

export function storage(key: "theme" | "selection" | "usageMobile" | "usageDesktop", value?: string | null) {
  try {
    if (value === null) localStorage.removeItem(key)
    else if (value !== undefined) localStorage.setItem(key, value)
    return localStorage.getItem(key)
  } catch { return null }
}

export function lastSelection(): Target | undefined {
  try {
    const saved = targetSchema.safeParse(JSON.parse(storage("selection") ?? "null")).data
    if (saved?.projectId && saved.threadId) return saved
  } catch { /* Discard malformed storage below. */ }
  storage("selection", null)
}

export function useSession() {
  const [session, setSession] = useState<Session>()
  const [pending, setPending] = useState(true)
  const [error, setError] = useState("")

  function clear() {
    setNonce()
    setSession(undefined)
    setError("")
    storage("selection", null)
    history.replaceState(null, "", "/")
  }

  async function authenticate(password?: string, signal?: AbortSignal) {
    setPending(true)
    setError("")
    try {
      const result = await (password === undefined
        ? request("/api/session", { signal })
        : request("/api/login", { method: "POST", body: JSON.stringify({ password }) }))
      if (signal?.aborted) return
      const next = sessionSchema.parse(result)
      setNonce(next.csrfToken)
      setSession(next)
    } catch (e) {
      if (!signal?.aborted && !(password === undefined && e instanceof ApiError && e.status === 401)) setError(message(e))
    } finally {
      if (!signal?.aborted) setPending(false)
    }
  }

  useEffect(() => {
    const controller = new AbortController()
    window.addEventListener("sessionexpired", clear)
    void authenticate(undefined, controller.signal)
    return () => {
      controller.abort()
      window.removeEventListener("sessionexpired", clear)
      setNonce()
    }
  }, [])

  async function logout() {
    setPending(true)
    try { await request("/api/logout", { method: "POST" }); clear() }
    catch (e) { if (!(e instanceof ApiError && e.status === 401)) setError(message(e)) }
    finally { setPending(false) }
  }
  return { session, pending, error, authenticate, logout }
}
