import type { AgentStop } from "../shared/agents"
import type { Failure } from "../shared/api"

let csrfToken: string | undefined
export function setNonce(token?: string) { csrfToken = token }

export class ApiError extends Error {
  constructor(readonly status: number, readonly code: string, message: string, readonly retryable: boolean) {
    super(message)
  }
}

export async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const token = csrfToken
  const headers = new Headers(init.headers)
  if (typeof init.body === "string" && !headers.has("content-type")) headers.set("content-type", "application/json")
  if (token && !["GET", "HEAD"].includes(init.method?.toUpperCase() ?? "GET")) headers.set("x-csrf-token", token)
  const response = await fetch(path, { ...init, headers, credentials: "same-origin", mode: "same-origin",
    cache: "no-store", redirect: "error" })
  if (!response.ok) {
    if (response.status === 401 && token && token === csrfToken) window.dispatchEvent(new Event("sessionexpired"))
    const error: Partial<Failure> = await response.json().catch(() => ({}))
    throw new ApiError(response.status, error.code ?? "request", error.message ?? "Request failed", !!error.retryable)
  }
  return response.status === 204 ? undefined as T : response.json()
}

export const message = (error: unknown) => error instanceof ApiError ? error.message : "Connection failed. Try again."

export function stopAgent(input: AgentStop): Promise<void> {
  return request("/api/agents/stop", { method: "POST", body: JSON.stringify(input) })
}
