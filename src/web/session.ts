import { useEffect, useRef, useState } from "react"
import { flushSync } from "react-dom"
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

export function useSession(artifactId?: string) {
  const authentication = useRef<AbortController>(undefined)
  const [session, setSession] = useState<Session>()
  const [pending, setPending] = useState(true)
  const [error, setError] = useState("")

  function clear() {
    authentication.current?.abort()
    setPending(false)
    setNonce()
    setSession(undefined)
    setError("")
    if (artifactId) return
    storage("selection", null)
    history.replaceState(null, "", "/")
  }

  async function authenticate(password?: string) {
    authentication.current?.abort()
    const { signal } = authentication.current = new AbortController()
    setPending(true)
    setError("")
    try {
      const result = await (password === undefined
        ? request("/api/session", { signal })
        : request("/api/login", { method: "POST", body: JSON.stringify({ password }), signal }))
      if (signal.aborted) return
      const next = sessionSchema.parse(result)
      setNonce(next.csrfToken)
      setSession(next)
    } catch (e) {
      if (!signal.aborted && !(password === undefined && e instanceof ApiError && e.status === 401)) setError(message(e))
    } finally {
      if (!signal.aborted) setPending(false)
    }
  }

  useEffect(() => {
    function hide() {
      // Remove the document and sandbox before the browser snapshots this page.
      flushSync(clear)
    }
    function restore(event: PageTransitionEvent) {
      if (!event.persisted) return
      hide()
      void authenticate()
    }
    if (artifactId) {
      window.addEventListener("pagehide", hide)
      window.addEventListener("pageshow", restore)
    }
    window.addEventListener("sessionexpired", clear)
    void authenticate()
    return () => {
      authentication.current?.abort()
      window.removeEventListener("pagehide", hide)
      window.removeEventListener("pageshow", restore)
      window.removeEventListener("sessionexpired", clear)
      setNonce()
    }
  }, [artifactId])

  useEffect(() => {
    if (!artifactId || !session) return
    const { expiresAt } = session
    let timer: number
    function check() {
      const remaining = expiresAt - Date.now()
      if (remaining <= 0) clear()
      // The session lifetime exceeds the browser's maximum timeout.
      else timer = window.setTimeout(check, Math.min(remaining, 2 ** 31 - 1))
    }
    function onVisibilityChange() {
      if (document.hidden) return
      window.clearTimeout(timer)
      check()
    }
    check()
    document.addEventListener("visibilitychange", onVisibilityChange)
    return () => {
      document.removeEventListener("visibilitychange", onVisibilityChange)
      window.clearTimeout(timer)
    }
  }, [artifactId, session])

  async function logout() {
    setPending(true)
    try { await request("/api/logout", { method: "POST" }); clear() }
    catch (e) { if (!(e instanceof ApiError && e.status === 401)) setError(message(e)) }
    finally { setPending(false) }
  }
  return { session, pending, error, authenticate, logout }
}
