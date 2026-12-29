# Open project artifacts from a conversation

## Intent and priorities

A developer should be able to tap a design or implementation plan in an existing chat, read it on a phone, and reopen the same URL on a signed-in desktop. Closing the reader must leave the conversation and its draft intact. No agent changes or regenerated answers should be necessary.

| Priority | Work |
| --- | --- |
| P0 | Authenticated artifact URLs and Markdown reading. Separately investigate independent App Server lifetime. |
| P1 | Voice transcription, inline image viewing, read-only source viewing and inline diffs |
| P2 | Push notifications and, if feasible, independent App Server deployment |

This design covers the artifact work only. Saved prompts, quick actions, a Git panel, a terminal and an embedded browser are out of scope.

## Approaches

An in-chat reader alone would reuse the preview UI but leave no bookmark. Offering both readers for every type doubles navigation and state handling. The chosen approach gives artifacts a dedicated web page and keeps the existing in-chat interactive previews. The browser handles tabs and navigation. Ordinary file links show the latest saved contents each time they open. Explicit interactive mockups identify one immutable revision so a reviewed mockup cannot silently change.

## Experience

Preserve the author's link text. In a completed assistant message, links such as [design](docs/superpowers/specs/example.md) and [implementation plan](docs/superpowers/plans/example.md) become accessible open controls with an external-open cue. These are illustrative paths. Handle old and newly completed messages identically. Leave plain mentions, code samples and unsupported targets inert. Preserve existing HTTP(S) behavior.

Open a new tab from the user gesture, letting the OS decide how an installed PWA opens it. Provide an ordinary copyable URL on the resulting page. A signed-out visitor signs in and returns to the same local artifact route. Never accept an arbitrary return URL. The page has a filename, a latest-file or fixed-revision label, Copy link and Download. Markdown starts rendered with headings, tables, lists, task boxes and fenced code. Offer a source toggle. Wrap prose and scroll wide code and tables locally. Preserve external link protections, skip raw HTML and remote embeds, and keep secondary local file links inert in the first release.

Add Open in new tab to existing valid preview cards. The standalone page requires an explicit action before running scripts, even on a bookmarked visit. Retain the existing sandbox, content policy, warnings and digest verification. A removed or modified revision becomes unavailable. No archival copy is promised.

## Proposed implementation boundaries

These are design defaults for review.

1. Start with Markdown, plain text, common raster images, PDFs, safe downloads and existing self-contained preview revisions. Provide zoom for raster images and offer PDF downloads for opening in the device viewer. Ordinary HTML is download-only. No arbitrary website hosting, editing, anonymous sharing or directory browsing.
2. Resolve a link on demand through an authenticated same-origin POST carrying the existing project, thread, turn and item identifiers plus link kind and occurrence. Parse the authoritative final message again using the same Markdown rules on both sides. Accept project-relative paths and absolute paths inside that registered root. Reject ambiguous encodings, traversal, schemes, network paths and unexpected query strings. Match the destination to the original reference on subsequent opens. Never accept a browser-supplied path as authority.
3. Issue a stable random opaque ID under /artifacts/<id>. Store the reference coordinates and a target digest in SQLite, with a unique mapping for repeated opens. Store no document bytes, message text or raw path. Reuse IDs across sessions and restarts. Remove mappings on project removal. Use a same-origin loading page opened synchronously while resolving the first click, then replace its location. Handle blocked tabs with a normal link once resolved.
4. Require a valid session and current project and thread membership for every read and download. Revalidate the source reference and directory identity, including after asynchronous work. Follow existing preview file protections against symlinks, hard links and replacement races. Limit ordinary files to regular files beneath the project, excluding hidden components, dependency trees, credentials, key material and known secret files. Apply a positive type allowlist for rendering and downloads. Start downloads with the displayed formats plus HTML, CSV and ZIP. Fail closed for unknown types. Only the existing verified preview path may access the private visualization directory.
5. Cap text at 2 MiB, images at 10 MiB and PDF or other downloads at 25 MiB. Keep the existing preview cap. Validate content before serving a fixed MIME type, use nosniff, force downloads for active files, and isolate untrusted content from application privileges. Apply no-store, no-referrer and service-worker exclusions. Keep identifiers, paths and content out of logs. Never send file bytes through live replay.
6. Explain unavailable, oversized and unsupported items without disclosing paths or confirming unauthorized file existence. Offer retry for temporary Codex outages. Never send, resume a turn, or answer an approval to open a file.

The builder can choose the component layout, schema and migration details, parser helpers and test organization within these constraints. Existing preview verification and session checks remain authoritative.

## Decisions after the builder check

These are proposed defaults, subject to owner approval.

- Historical references need a deeper lookup than the current 20-page preview check. Use a separate bounded lookup for dedicated URLs, preserving existing inline preview limits and verification rules. Check generated CLI schemas first. Prefer batches of lightweight turn metadata followed by items for the selected turn. Budget 100 RPC pages total, 10 seconds, and at most two concurrent historical scans per App Server. Keep existing frame limits. If an item API is unavailable, use already included complete items only. On exhaustion or incomplete evidence, explain that the reference could not be verified and allow retry. Never bypass verification. Test bookmarks beyond 20 turns and a turn with over 20 items.
- Use the device viewer after PDF download. Keep the existing single origin and frame policy. Avoid embedding PDFs in the app.
- Share a case-insensitive extension policy. Render UTF-8 .md, .markdown and .txt, plus validated static .png, .jpg, .jpeg and .webp using existing image safety checks. Also allow downloads of .pdf, .html, .htm, .csv and .zip. Exclude SVG, animations, logs, source and configuration formats. Block hidden components, node_modules, vendor, bower_components and virtual environments named venv. Reject exact names or dotted variants of credentials, secrets, id_rsa, id_ed25519 and private key extensions, including disguised double extensions. Reject private key headers in text. These checks cannot identify every secret in a document or archive. Access remains owner-only.
- Strip literal fragments before resolving and hashing local links. Open the whole document for heading or line references. No fragment enters the artifact URL. Reject query strings. Section navigation can follow later.

## Acceptance

Use synthetic fixtures reproducing two relative Markdown links in one historical answer. Verify both documents, source mode, downloads, refresh after editing, and reopening a copied URL on a second device after login. Check that the original draft and active work survive. Exercise Chromium and mobile WebKit, narrow screens, keyboard activation, blocked popups and unavailable files.

Test denied access after logout, project removal or directory replacement, mismatched thread and link coordinates, path escapes, secret files, oversized content, disguised active content, cache exclusion and stale preview digests. Verify that opening a mockup URL alone runs no mockup script and that an altered revision cannot execute. Keep live conversations and production data out of tests.
