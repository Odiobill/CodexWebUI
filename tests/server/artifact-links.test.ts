import { expect, test } from "vitest"
import { artifactId, artifactRequest, classify, fileLinks, targetDigest } from "../../src/shared/artifacts.js"

test("two real links among code, definitions and unsafe URLs", () => {
  const text = '[A](docs/a.md#L2) `[x](x.md)` [B][b]\n\n[b]: /repo/b.MD'
  expect(fileLinks(text)).toEqual([
    { target: "docs/a.md", occurrence: 0, start: 0, end: text.indexOf(" ") },
    { target: "/repo/b.MD", occurrence: 1, start: text.indexOf("[B]"), end: text.indexOf("\n") },
  ])
})

test("strips fragments and preserves duplicate references to a file with spaces", () => {
  expect(fileLinks("[x](./a%20b.md#heading) [y](<a b.md>)").map(x => x.target)).toEqual(["a b.md", "a b.md"])
})

test.each(["../a.md", "%252e%252e/a.md", "//host/x.md", "https://host/x.md", "file:/x.md", "a.md?q",
  "a%3Fb.md", "%2fa.md", "a%5cb.md", "a%00.md", "%zz.md", "a//b.md", ".git/a.md",
  "node_modules/a.md", "VENDOR/a.md", "bower_components/a.md", "venv/a.md", "credentials.old.txt",
  "config.SeCrEtS.md", "id_rsa.txt", "id_ed25519.txt", "a.pem.txt", "a.key.md", "a.p12.md", "a.pfx.md",
  "a.svg", "a.gif", "a.log", "a.ts", "a.json"])("rejects %s", target => {
  expect(fileLinks(`[x](${target})`)).toEqual([])
})

test("ignores raw HTML, code blocks and images", () => {
  expect(fileLinks('<a href="x.md">x</a>\n\n```\n[x](x.md)\n```\n\n![x](x.png)')).toEqual([])
})

test.each([
  ["markdown", ["md", "markdown"]], ["text", ["txt"]], ["image", ["png", "jpg", "jpeg", "webp"]],
  ["download", ["pdf", "html", "htm", "csv", "zip"]],
] as const)("classifies %s extensions case insensitively", (kind, extensions) => {
  for (const ext of extensions) expect(classify(`a.${ext.toUpperCase()}`)).toBe(kind)
})

test("request requires a digest and strictly scoped coordinates", async () => {
  const expectedDigest = await targetDigest("file", "x.md")
  const request = { expectedDigest, kind: "file", projectId: "p", threadId: "t", turnId: "t", itemId: "i", occurrence: 0 }
  expect(artifactRequest.parse(request)).toEqual(request)
  expect(artifactRequest.safeParse({ ...request, path: "x.md" }).success).toBe(false)
  expect(artifactRequest.safeParse({ ...request, expectedDigest: "bad" }).success).toBe(false)
  expect(artifactId.safeParse("A_6-".repeat(8)).success).toBe(true)
  expect(artifactId.safeParse("/".repeat(32)).success).toBe(false)
  expect(await targetDigest("file", "y.md")).not.toBe(expectedDigest)
  const marker = { v: 1, file: "x.html", sha256: "a".repeat(64), title: "Test" }
  const canonical = JSON.stringify(marker)
  expect(await targetDigest("preview", JSON.stringify({ title: marker.title, sha256: marker.sha256, file: marker.file, v: marker.v }))).toBe(await targetDigest("preview", canonical))
  expect(await targetDigest("file", canonical)).not.toBe(await targetDigest("preview", canonical))
})

test.each(["key.md", "docs/key/spec.md", "key.decisions.md", "pem.md", "p12.md", "pfx.md"])("allows ordinary %s stems", target => {
  expect(classify(target)).toBe("markdown")
})

test("numbers only safe links, even around backslashes and blocked absolute ancestors", () => {
  const links = fileLinks("[unsafe](a\\b.md) [A](a.md) [hidden](/repo/.worktrees/test/a.md) [B](b.md)")
  expect(links.map(({ occurrence, target }) => [occurrence, target])).toEqual([[0, "a.md"], [1, "b.md"]])
})
