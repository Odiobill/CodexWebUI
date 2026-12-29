# Authenticated Artifact URLs Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Open existing and new assistant file links on a signed-in device, keep the original chat intact and reopen the same bookmark elsewhere.

**Architecture:** Resolve final-message coordinates on demand into opaque SQLite bookmarks. Every request verifies native history and reads the registered project securely. A dedicated React page shares login and trusted rendering components while keeping workspace state separate.

**Tech Stack:** Node.js 24 LTS, TypeScript, Fastify, node:sqlite, Zod, Sharp, unified/remark, React, Vitest and Playwright.

**Spec:** [Approved artifact design](../specs/2026-12-29-artifact-urls-design.md) at db4a230. Read both documents before execution.

## Global Constraints

- Linux, one HTTPS origin, authenticated owner only. No raw paths, message text or bytes in bookmark storage. No sensitive logs, URL parameters, offline caches or live replay.
- Ordinary files are live. Explicit preview revisions are digest-bound. Retain the existing sandbox, warnings, 5 MiB preview cap and 20-page inline lookup.
- Dedicated lookup allows 100 RPC pages total, 10 seconds, and at most two concurrent historical scans per App Server. Preserve transport frame limits.
- Cap text at 2 MiB, images at 10 MiB and PDF or other downloads at 25 MiB. Keep PDFs download-only.
- No thread resume, sends, approvals, private session reads or production tests. Use temporary state and synthetic fixtures. Preserve unrelated composer edits. Stage and commit only listed task files.
- Keep the existing app origin, CLI configuration and deployment unchanged. No unrelated roadmap work.

## Review Focus

1. A previously displayed link moves to another destination before first click. Refuse the stale selection.
2. A delayed session check clears a bookmark or overwrites chat recovery state. Keep reader state separate.
3. Concurrent requests outlive a timeout. Hold capacity until underlying RPCs settle.
4. A directory is swapped while reading or the project is registered again. Deny stale access.
5. A bookmarked mockup is replaced between page load and consent. Never execute changed bytes.

## File map and execution

Tasks 1–3 define independent parsing, history and filesystem boundaries. Task 4 joins them behind the API. Tasks 5–6 deliver the reader and chat entry points. Task 7 exercises the whole workflow. Each file list includes the paths to commit. Test snippets name the assertions to put inside the indicated cases using local fixtures. For each commit use `git add -- <listed paths>` and `git commit -m "<task message>" -- <listed paths>` with the actual paths below.

### Task 1: Recognize artifact references consistently

**Files:** `src/shared/artifacts.ts`, `tests/server/artifact-links.test.ts`

**Interfaces:** Use the parser configuration in src/shared/preview.ts. Export artifactRequest (strict preview coordinates extended with kind 'file' | 'preview' and expectedDigest, a 64-digit lowercase hex SHA-256), ArtifactRequest, artifactId (32 base64url characters), fileLinks(text: string): FileLink[] and targetDigest(kind: ArtifactRequest['kind'], target: string): Promise<string>. FileLink holds start, end, occurrence (numbers) and target (string). Export classify(target: string): 'markdown' | 'text' | 'image' | 'download' | null.

- [ ] **1. Write the failing case “two real links among code, definitions and unsafe URLs”.** Add table cases for fragments, spaces, duplicate destinations, malformed escapes, raw HTML, queries, external links and every allowed and denied type. Keep stable source offsets for both direct and reference links.

```ts
expect(fileLinks('[A](docs/a.md#L2) `[x](x.md)` [B][b]\n\n[b]: /repo/b.MD').map(x => x.target)).toEqual(['docs/a.md','/repo/b.MD'])
expect(fileLinks('[x](../a.md) [y](%252e%252e/a.md) [z](//host/x.md)')).toEqual([])
```

- [ ] **2. Run** `npm test -- tests/server/artifact-links.test.ts`. Expect a failure on the missing shared parser. Confirm the failure reaches this boundary.
- [ ] **3. Implement.** Walk remark-parse + GFM nodes in source order. Strip the literal fragment, reject schemes, network paths, controls, backslashes, queries, traversal, encoded separators and ambiguous re-encoding. Decode once, allow leading ./ and a single absolute root. Apply the spec’s case-insensitive component and extension lists including hidden and dependency directories, dotted credential names and key suffixes (.pem, .key, .p12, .pfx) anywhere in double extensions. Hash a domain-separated JSON pair of kind and canonical target with Web Crypto. For previews use the parsed marker serialized in schema order. The server independently recomputes this value.
- [ ] **4. Verify** `npm test -- tests/server/artifact-links.test.ts`. Expect all selected tests to pass.
- [ ] **5. Commit** the listed paths with message “Define shared artifact references and file policy”.

### Task 2: Verify historical messages within a bounded budget

**Files:** `src/server/codex/history.ts`, `tests/server/artifact-history.test.ts`

**Interfaces:** Extend the existing history factory with artifactMessage(target: Target, turnId: string, itemId: string, rpc: Rpc, initial: Registration): Promise<string>. Keep finalMessage unchanged for inline previews.

- [ ] **1. Write the failing case “old turn, late item and timed-out scans”.** Use scripted RPCs and fake timers. Assert page 101 never starts, a third scan remains refused after two 10-second timeouts until their calls settle, and no new pages start after expiry. Reject cursor loops, wrong turn IDs, non-assistant items, active turns, changed RPCs, archived threads and incomplete legacy summaries. Assert zero mutation calls.

```ts
expect(await lookup(olderThan20Turns, itemAfter20)).toBe('final answer')
expect(pageCalls).toBeLessThanOrEqual(100)
expect(maxConcurrentScans).toBe(2)
```

- [ ] **2. Run** `npm test -- tests/server/artifact-history.test.ts tests/server/previews.test.ts`. Expect a failure on the missing artifactMessage lookup. Confirm the failure reaches this boundary.
- [ ] **3. Implement.** The installed experimental JSON schemas confirm thread/turns/list supports itemsView 'notLoaded' and thread/items/list supports turnId and cursor. Verify again against the target CLI before implementation. Use 20 lightweight turns per page and one item per page to bound large frames. Count all paginated calls within the lookup including membership. Use existing check and recheck, nativeTurn and entry validation. Accept complete included items when available. On -32601 fail closed without complete evidence. Track slots per Rpc in a WeakMap, race the deadline but release only on settlement. Distinguish retryable exhaustion from missing references.
- [ ] **4. Verify** `npm test -- tests/server/artifact-history.test.ts tests/server/previews.test.ts`. Expect all selected tests to pass.
- [ ] **5. Commit** the listed paths with message “Verify historical artifact messages without resuming threads”.

### Task 3: Read bounded project files safely

**Files:** `src/server/artifact-file.ts`, `src/server/images.ts`, `src/server/preview-file.ts`, `tests/server/artifact-file.test.ts`

**Interfaces:** Consume classify and Registration. Export readArtifact(root: Registration, target: string): Promise<{name: string, mime: string, bytes: Buffer}>. Expose existing image validation as validateImage(data: Buffer): Promise<'png' | 'jpeg' | 'webp'>. Share descriptor helpers with readPreview while retaining its marker-only path rules.

- [ ] **1. Write the failing case “pinned regular file or refusal”.** Cover exact cap and cap + 1 for each class, root-prefix collisions, symlinks at every level, hard links, FIFO, in-place mutation, hidden files, invalid UTF-8, key headers, spoofed extensions, corrupt or animated images and valid download formats. Run existing image and preview tests too.

```ts
expect((await readArtifact(root, 'docs/a.md')).bytes.toString()).toBe('# Latest')
await expect(readArtifact(root, outsideAbsolute)).rejects.toThrow()
await expect(readDuringDirectorySwap()).rejects.toThrow()
```

- [ ] **2. Run** `npm test -- tests/server/artifact-file.test.ts tests/server/images.test.ts tests/server/preview-file.test.ts`. Expect a failure on the missing file reader. Confirm the failure reaches this boundary.
- [ ] **3. Implement.** Resolve absolute targets by component containment against the verified root. Reapply the shared policy to the relative path. Pin every component with no-follow descriptors like readPreview. Check root identity, links, descriptor and path identity, size and timestamps before and after bounded reads, then close in finally. Strictly decode text, reject NUL and PEM private key headers including HTML/CSV. Match raster format to extension, check static PNG animation chunks as well as existing Sharp limits. Validate PDF signature and end marker and ZIP structure without extracting. Serve fixed MIME types and sanitized basenames only. Never interpret ordinary HTML.
- [ ] **4. Verify** `npm test -- tests/server/artifact-file.test.ts tests/server/images.test.ts tests/server/preview-file.test.ts`. Expect all selected tests to pass.
- [ ] **5. Commit** the listed paths with message “Constrain artifact reads to validated project files”.

### Task 4: Resolve, persist and reauthorize bookmarks

**Files:** `src/server/store.ts`, `src/server/artifacts.ts`, `src/server/app.ts`, `src/shared/artifacts.ts`, `tests/server/artifacts.test.ts`

**Interfaces:** Consume Tasks 1–3, parsePreviews, readPreview and app.auth.valid. Export installArtifacts(app: FastifyInstance, db: DatabaseSync): void and shared ArtifactView = {name: string} & ({kind: 'markdown' | 'text', text: string} | {kind: 'image', dataUrl: string} | {kind: 'download' | 'preview'}). Validate API results with Zod.

- [ ] **1. Write the failing case “stable authorized links across restart”.** Exercise migration from v8, concurrent identical resolves, two different links, restart, changed contents, wrong coordinates, CSRF, absent session, changed registration, removal and re-add, digest changes, outages and database privacy. Verify headers, no secret errors, no bytes in preview metadata and exact attachment bodies.

```ts
expect(second.id).toBe(first.id)
expect((await resolveAfterTargetSwap()).statusCode).toBe(404)
expect((await fetchAfterProjectRemoval()).statusCode).toBe(404)
expect((await downloadAfterRevocation()).statusCode).toBe(401)
```

- [ ] **2. Run** `npm test -- tests/server/artifacts.test.ts`. Expect a failure on an unregistered resolve route. Confirm the failure reaches this boundary.
- [ ] **3. Implement.** Append migration 9 with randomBytes(24) base64url ID, project FK ON DELETE CASCADE, thread/turn/item, kind, occurrence and digest unique together. Invalidate on project identity changes. POST /api/artifacts/resolve accepts ArtifactRequest and returns {id: string}. GET /api/artifacts/:id returns ArtifactView. GET /api/artifacts/:id/download returns attachment bytes. POST /api/artifacts/:id/open returns {html: string} for verified previews only. Register after installHistory. Share one verification path for all four operations. Require registration, artifactMessage, matching occurrence and expected digest, then readArtifact or readPreview. Recheck session, runtime, thread membership, mapping and project identity immediately before release. Insert or reuse only verified mappings. Respond with generic 404 for unauthorized targets, authenticated 413/415 for size/type, retryable 503 for temporary failures. Apply no-store, no-referrer, nosniff, attachment disposition and restrictive sandbox policy to downloads. Never log coordinates or bytes.
- [ ] **4. Verify** `npm test -- tests/server/artifacts.test.ts`. Expect all selected tests to pass.
- [ ] **5. Commit** the listed paths with message “Serve authenticated live files and digest-bound preview revisions”.

### Task 5: Open a standalone reader and preserve login state

**Files:** `src/server/app.ts`, `src/web/App.tsx`, `src/web/session.ts`, `src/web/ArtifactReader.tsx`, `src/web/Preview.tsx`, `src/web/theme.css`, `tests/web/artifact-reader.test.tsx`, `tests/server/artifact-shell.test.ts`

**Interfaces:** Consume artifactId, ArtifactView and request<T>. Export ArtifactReader({id}: {id: string}): React.JSX.Element and reuse Frame({html}: {html: string}) from Preview.tsx. Add useSession(artifactId?: string) preserving the ordinary no-argument behavior.

- [ ] **1. Write the failing case “reauthenticate without entering the workspace”.** Simulate 401 during startup and reading, sign-in, expiry, malicious return URLs, blocked clipboard, refresh and temporary errors. Assert no workspace socket, outstanding-operation reset or private content after session loss. Check source toggle, GFM, inert secondary links and raw HTML, image zoom, download-only formats and consent before frame creation. Assert shell excludes private data.

```ts
expect(location.pathname).toBe('/artifacts/' + id)
expect(localStorage.getItem('selection')).toBe(previousSelection)
expect(document.querySelector('iframe')).toBeNull()
expect(openPreviewRequests).toBe(0)
```

- [ ] **2. Run** `npm test -- tests/web/artifact-reader.test.tsx tests/server/artifact-shell.test.ts`. Expect a failure on the missing page or reset pathname. Confirm the failure reaches this boundary.
- [ ] **3. Implement.** Serve index.html only for strict /artifacts/:id plus a static /artifacts/loading shell (small passive HTML with a loading message) with no-store, no-referrer and nosniff. Validate path without query or fragment. Keep login on that pathname, skip workspace selection and saveOutstanding effects. On expiry, pagehide and restored pages clear sensitive UI and revalidate before display. Fetch view via Task 4, cancel stale reads. Show basename, Latest file or Fixed revision, Copy link, Download and retryable errors. Use AssistantMarkdown without message context for documents, escaped pre for source/text, scoped overflow rules and accessible zoom. Show preview warning and require explicit POST open before mounting Frame. Keep ordinary downloads out of frames.
- [ ] **4. Verify** `npm test -- tests/web/artifact-reader.test.tsx tests/server/artifact-shell.test.ts`. Expect all selected tests to pass.
- [ ] **5. Commit** the listed paths with message “Add a session-aware standalone artifact reader”.

### Task 6: Connect completed messages and preview cards

**Files:** `src/web/AssistantMarkdown.tsx`, `src/web/ArtifactLink.tsx`, `src/web/Preview.tsx`, `src/web/theme.css`, `tests/web/artifact-link.test.tsx`, `tests/web/markdown.test.tsx`, `tests/web/preview.test.tsx`

**Interfaces:** Consume fileLinks, targetDigest, artifactRequest, artifactId and request<T>. Export ArtifactLink({input, target, children}: {input: Omit<ArtifactRequest, 'expectedDigest'>, target: string, children: React.ReactNode}): React.JSX.Element. Keep target in memory only.

- [ ] **1. Write the failing case “open by gesture with a blocked-tab fallback”.** Test order before first await, two same-label destinations, keyboard activation, finality transition, unsupported targets, malformed IDs, duplicate clicks, closed or navigated tabs, resolution failure and tab blocking. Verify existing external links and inline controls still work.

```ts
expect(openTab).toHaveBeenCalledWith('/artifacts/loading', '_blank')
expect(resolveBody).not.toHaveProperty('path')
expect(screen.getByRole('link', {name: /Open artifact/})).toHaveAttribute('href', '/artifacts/' + id)
```

- [ ] **2. Run** `npm test -- tests/web/artifact-link.test.tsx tests/web/markdown.test.tsx tests/web/preview.test.tsx`. Expect a failure on the inert local link. Confirm the failure reaches this boundary.
- [ ] **3. Implement.** Match Markdown node source offsets to parsed occurrences only with final message context. Keep safeUrl restrictive. Render semantic buttons preserving labels with an external-open cue. Add Open in new tab to valid preview cards using the canonical marker. Open the loading tab synchronously, detach opener, compute expectedDigest, POST coordinates, validate response, then replace only a still-owned loading page (check same-origin location and initial about:blank or exact loading route, catching access errors). Provide a normal rel=noopener noreferrer link when blocked or detached. Surface failures in chat, close only untouched loading pages and leave unrelated navigation alone. Never write into a cross-origin window or navigate the original tab.
- [ ] **4. Verify** `npm test -- tests/web/artifact-link.test.tsx tests/web/markdown.test.tsx tests/web/preview.test.tsx`. Expect all selected tests to pass.
- [ ] **5. Commit** the listed paths with message “Open verified links from historical and live assistant messages”.

### Task 7: Exercise desktop-to-phone handoff and document operation

**Files:** `tests/fixtures/fake-codex.mjs`, `tests/e2e/artifacts.spec.ts`, `README.md`, `docs/operations.md`

**Interfaces:** Use tests/e2e/fixture.ts temporary HTTPS server and Task 4 routes. Extend only synthetic history with two linked files, deep turn/item pagination, and a valid preview marker. No production API additions.

- [ ] **1. Write the failing case “reopen on phone and refuse a replaced mockup”.** Create temporary design and plan Markdown files, open both in a historical answer by keyboard, exercise source and attachment download, edit and reload, then paste the copied address into a separate signed-out context. Verify the draft and active work survive with no new sends. Test blocked windows, deleted documents, logout, preview consent, digest replacement before consent, offline reload and absence of artifact URLs from Cache Storage. Check no private data in collected logs.

```ts
await expect(phone.getByRole('heading', {name: 'Design'})).toBeVisible()
await expect(desktop.getByLabel('Message Codex')).toHaveValue('Unsent draft')
expect(await reader.locator('iframe').count()).toBe(0)
expect(await reader.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
```

- [ ] **2. Run** `npm run build && npm run test:e2e -- tests/e2e/artifacts.spec.ts`. Expect a failure on missing synthetic history before extending the fixture. Confirm the failure reaches this boundary.
- [ ] **3. Implement.** Build the fixture behavior and rerun the failing scenarios. Document file classes, limits, owner-only URLs, current-file refresh, bounded history failures, inactive secondary links, immutable preview retention, database migration/backup and proxy log redaction for both artifact route prefixes. Keep public/sw.js asset-only caching and deployment unchanged.
- [ ] **4. Verify** `npm run build && npm run test:e2e -- tests/e2e/artifacts.spec.ts`. Expect all selected tests to pass in Chromium and mobile WebKit.
- [ ] **5. Commit** the listed paths with message “Verify artifact handoff and document operational limits”.

## Final verification

- [ ] With Node.js 24 and dependencies installed, run `npm run check && npm test && npm run build`. Require zero type errors, no failing tests and a successful production build.
- [ ] Load the host Playwright environment inside a subshell and run `npm run test:e2e` against the build. Require Chromium and mobile WebKit to pass. Report any unavailable checks and the exact failure.
- [ ] Run `git diff --check db4a230..HEAD` and `git status --short`. Inspect the file list against this plan, leaving unrelated work untouched. No rollout or service restart.
