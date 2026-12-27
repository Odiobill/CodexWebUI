// The server supplies only the fingerprinted JS and CSS filenames of this build.
const prefix = "codex-public-"
const version = prefix + assets.join(",")
const urls = new Set(assets.map(path => new URL(path, self.location).href))

self.addEventListener("install", event => {
  event.waitUntil((async () => {
    const cache = await caches.open(version)
    await cache.addAll(assets.map(path => new Request(path, { credentials: "omit", redirect: "error" })))
    await self.skipWaiting()
  })())
})

self.addEventListener("activate", event => {
  event.waitUntil((async () => {
    const old = (await caches.keys()).filter(key => key.startsWith(prefix) && key !== version)
    await Promise.all(old.map(key => caches.delete(key)))
    await self.clients.claim()
  })())
})

function offline() {
  return new Response(`<!doctype html>
<html lang="en"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Connection required · Codex Web UI</title>
<style>
  body { color-scheme: light dark; margin: 0; min-height: 100dvh; display: grid; place-items: center;
    font: 1rem/1.5 system-ui; color: CanvasText; background: Canvas }
  main { padding: 1.5rem; max-width: 24rem } h1 { font-size: 1.6rem; margin-bottom: .5rem }
  p { margin: 0 0 1.5rem } a { display: inline-block; padding: .6rem 1rem; border-radius: .6rem;
    color: white; background: #087e70; text-decoration: none }
</style></head>
<body><main>Codex Web UI<h1>Connection required</h1>
<p>Reconnect to open your conversations. Messages cannot be sent offline.</p>
<a href="/">Try again</a></main></body></html>`, {
    status: 503,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'",
    },
  })
}

self.addEventListener("fetch", event => {
  const { request } = event
  if (request.method !== "GET") return
  if (request.mode === "navigate") {
    event.respondWith(fetch(request, { cache: "no-store" }).catch(offline))
  } else if (urls.has(request.url)) {
    event.respondWith(caches.match(request, { cacheName: version }).then(hit => hit || fetch(request)))
  }
})
