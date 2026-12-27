type Id = string | number

export function createApprovalIds(limit = 1024) {
  const reservations = new Map<string, "reserved" | "quarantined">()
  let overflow = false

  return {
    claim(threadId: string, id: Id): "ok" | "ambiguousId" | "trackingFull" {
      const key = JSON.stringify([threadId, id])
      if (reservations.has(key)) {
        reservations.set(key, "quarantined")
        return "ambiguousId"
      }
      // An untracked request could recur even after another reservation clears.
      if (overflow || reservations.size >= limit) {
        overflow = true
        return "trackingFull"
      }
      reservations.set(key, "reserved")
      return "ok"
    },
    resolve(threadId: string, id: Id): void {
      const key = JSON.stringify([threadId, id])
      if (reservations.get(key) === "reserved") reservations.delete(key)
    },
  }
}
