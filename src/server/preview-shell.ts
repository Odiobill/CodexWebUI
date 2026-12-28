import type { FastifyInstance } from "fastify"

const policy = [
  "sandbox allow-scripts", "frame-ancestors 'self'", "default-src 'none'", "script-src 'unsafe-inline'",
  "style-src 'unsafe-inline'", "img-src data:", "base-uri 'none'", "form-action 'none'", "object-src 'none'",
  "frame-src 'none'", "connect-src 'none'", "worker-src 'none'",
].join("; ")

// The initial document contains no generated content. Only the authenticated
// parent can reach the one-use channel created by this opaque-origin frame.
const bootstrap = `<!doctype html><meta charset="utf-8"><title>Isolated preview</title>
<script>
(() => {
  function connect(event) {
    if (parent === self || event.source !== parent || event.origin !== new URL(location.href).origin ||
        event.data?.type !== "preview-init" || typeof event.data.challenge !== "string") return
    removeEventListener("message", connect)
    const { port1, port2 } = new MessageChannel()
    port1.onmessage = ({ data }) => {
      port1.onmessage = null
      port1.close()
      if (typeof data !== "string") return
      document.open()
      document.write(data)
      document.close()
    }
    parent.postMessage({ type: "preview-ready", challenge: event.data.challenge }, event.origin, [port2])
  }
  addEventListener("message", connect)
})()
</script>`

export function installPreviewShell(app: FastifyInstance) {
  app.get("/preview-shell", async (_, reply) => reply
    .header("Content-Security-Policy", policy)
    .header("Permissions-Policy", "camera=(), microphone=(), geolocation=(), display-capture=(), payment=(), usb=(), clipboard-read=(), clipboard-write=(), fullscreen=()")
    .header("Cache-Control", "no-store").header("X-Content-Type-Options", "nosniff")
    .header("Referrer-Policy", "no-referrer").type("text/html; charset=utf-8").send(bootstrap))
}
