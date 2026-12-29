# Operating Codex Web UI on Linux

This service runs as the ordinary Linux user who runs Codex over SSH. Anyone signed in can direct Codex with that user's access to projects, tools and credentials. Use one trusted owner, a dedicated HTTPS origin and a private upstream. Keep the Codex App Server on its inherited stdio pipes.

## Release identity and compatibility

The original release is **0.1.0**. Its package, root lockfile entries and App Server client incorrectly reported `1.0.0`. The **0.1.1** patch corrected those identifiers. Check the installed CLI with `codex --version`. **Codex Web UI 0.5.0** targets **Codex CLI 0.172.0** and negotiates experimental App Server methods at connection startup, even when both conversation features are off. Changing either setting never restarts Codex. Verify approval compatibility on staging before changing CLI versions.

Every command approval must include an explicit, nonempty `availableDecisions` list. The web UI rejects the whole request if the list is missing or any choice or scope is unsupported. Terminal input (`writeStdin`) is unsupported because the callback cannot reliably identify the exact input and destination. Check CLI compatibility when a warning appears. The standard generated 0.172.0 types omit the decision list. Experimental types include it and the standard runtime has supplied it. Recheck experimental command menus and reviewer routing on staging. An unmatched request, including one from an untracked child thread, cannot be assigned safely. Inspect the work before any retry. Dismissing a warning never grants permission.

## Conversation settings and optional data

**Approve for me** requests native automatic review on the next normal web turn. Unchecking requests user review. The web service never answers a callback automatically or grants full access. CLI sandbox, trust and approval policy still apply. An active turn, steering and pending approvals keep their existing behavior. A saved choice follows the conversation across devices and restarts. A draft choice stays local until first send. Removing the project or changing directory identity invalidates the saved override.

**Settings → Permissions** sets the owner-wide default across projects and devices. Changing it affects the next normal send for inheriting conversations. Explicit per-conversation choices survive global edits. Select **Use Settings default** in the composer to restore inheritance. Review a refreshed default before sending after a conflict.

A native reviewer override may carry into later turns in the same CLI session. **Use Codex default** in Permissions omits the web override on inheriting sends. Check the selection after a CLI handoff. On conflicting saves, review the refreshed choice before sending. On rejection or uncertain delivery, inspect the current state before deciding what to do. Never retry under a different policy automatically.

Native renames preserve history and IDs. Web saves check membership and the previous name. An outside writer can still race the final write because Codex offers no atomic name precondition. Use sequential handoff. After uncertain delivery check the native title before editing again.

**Settings → Conversations** stores owner-wide preferences. Both features use experimental `thread/sample` with ChatGPT authentication and the OpenAI thread provider. The Web UI offers no fallback to another provider. Native prediction requests stay disabled. Automatic naming applies to new Web UI conversations only. A one-time title request from Rename is independent of the automatic switch. Predictions require an explicit request after a completed reply. Each model defaults to the conversation model.

Generation can consume subscription quota, inherit sensitive history and project instructions, and produce misleading or sensitive text. Changing models may increase usage. MCP suppression and rejected callbacks cannot guarantee that no tools, hooks or hosted actions run. Use only in trusted conversations. Turning a feature off discards pending results and requests cancellation. Already dispatched work can still incur usage or complete a title write. Check the native title before retrying.

**Settings → About** shows the Web UI version, CLI version when recognized, browser connection and Codex availability separately. Readiness alone cannot confirm Codex connectivity. Usage comes from the shared in-memory App Server snapshot and events. Check the last update on stale or failed data. Missing windows and unknown reset times convey no entitlement. A zero countdown prompts a refresh. Installed plugins uses only `plugin/installed` for the service profile. Project-specific marketplaces may differ. Unknown local versions stay unknown. Empty results, incomplete inventories, failures and unsupported methods are distinct. Optional data failures leave chat usable. Manage plugins and configuration in the CLI.

## Prepare a clean build

The examples use a fresh checkout of a reviewed revision at `~/CodexWebUI`. For an existing installation, [back up first](#upgrade-and-rollback). Use Node.js 24 LTS with npm, OpenSSL and a working Codex CLI. Verify the CLI account, project trust, skills and plugins over SSH. The service uses the same home and Codex settings.

```sh
cd "$HOME/CodexWebUI"
node --version
command -v node
command -v codex
codex --version
npm ci
node --input-type=module -e 'import { argon2id, hash, verify } from "argon2"; if (!await verify(await hash("probe", {type: argon2id}), "probe")) process.exit(1)'
npm run check
npm test
npm run build
```

npm may warn about a blocked argon2 install script. The probe exercises the native module directly. If it fails, check platform support and review that dependency's build requirements before proceeding. The backend entry is `dist/server/main.js` and it serves `dist/web`. Run the [browser suite](../README.md#build-and-test) on a machine with Playwright's browser dependencies.

## Configure the service and owner

Install the [example environment](../deploy/environment.example) and [user unit](../deploy/codex-web-ui.service) once. Keep existing customizations on upgrade.

```sh
install -d -m 700 ~/.config/codex-web-ui ~/.config/systemd/user
install -m 600 deploy/environment.example ~/.config/codex-web-ui/environment
install -m 644 deploy/codex-web-ui.service ~/.config/systemd/user/
```

Edit `~/.config/codex-web-ui/environment`. Replace the example hostname in `ORIGIN` with the exact browser HTTPS origin, including any nonstandard port. Serve at the root of that origin. Keep `HOST=127.0.0.1` and `PORT=8787` for a proxy on the same host.

The unit sets `HOME` and a PATH including `%h/.local/bin`. It doesn't source shell startup files. Adjust PATH in the unit for Node, Codex and your development tools. Set an absolute `CODEX_PATH` or custom `CODEX_HOME` in the environment file if needed. If you change `STATE_DIR`, choose a dedicated private directory. Use literal absolute paths in this file. Keep passwords out of it.

In an interactive SSH terminal, set a unique password at the two hidden prompts. Run the owner commands from the checkout with the same environment file as the service. Clear conflicting shell variables first because Node gives existing variables precedence over the file.

```sh
unset ORIGIN HOST PORT STATE_DIR
node --env-file="$HOME/.config/codex-web-ui/environment" dist/server/owner.js password
systemd-analyze --user verify ~/.config/systemd/user/codex-web-ui.service
```

The password is hashed with Argon2id. Resetting it revokes **all** sessions. The default database is `~/.local/state/codex-web-ui/state.sqlite`. It holds authentication data, registrations, per-thread choices, unread markers and operation metadata. Codex manages history separately.

## Start and verify the private listener

The following commands are deployment steps. Enable lingering for the service user so the user manager runs after logout and at boot. An administrator may need to authorize lingering.

```sh
loginctl enable-linger "$(id -un)"
loginctl show-user "$(id -un)" -p Linger
systemctl --user daemon-reload
systemctl --user enable --now codex-web-ui.service
systemctl --user status codex-web-ui.service
journalctl --user -u codex-web-ui.service -n 50
ss -ltn 'sport = :8787'
curl -fsS http://127.0.0.1:8787/ready
```

Expect `Linger=yes`, a private listener and `{"ready":true}`. Readiness checks the app database. Check **Connected** in the signed-in sidebar for Codex. If offline, verify the CLI path, login and configuration over SSH, then choose **Retry Codex**. After a child failure the service retries with backoff. Old approval forms expire.

## Terminate HTTPS at the proxy

Adapt the [Caddy site block](../deploy/Caddyfile.example) to your DNS name. Validate the merged configuration before reloading the proxy. Use a valid TLS certificate. Forward the whole site, including the WebSocket upgrade at `/api/live`, with the original Origin header. Disable proxy caching for private data and avoid logging request bodies, cookies, headers or query strings. Allow space for 40 MiB of uploads plus multipart overhead.

Exclude both `/artifacts/` and `/api/artifacts/` from proxy caches and redact the entire request target for those prefixes in access logs, error logs and tracing. Check the original request line and any recorded referrer as well. Suppressing query strings alone leaves the bookmark ID in the path. On staging, open and download a synthetic artifact and confirm that no identifier appears in the logs.

**Bridge networking.** A container's loopback reaches the container. For a bridged proxy, map a host name such as `host.docker.internal` to `host-gateway` in the proxy's container configuration. Check the address it resolves to from inside that container. Bind the app's `HOST` to the corresponding private host bridge IP, set the proxy upstream to `host.docker.internal:8787` and restrict access to the intended proxy with the host firewall. Verify `/ready` from the proxy network and check that other machines and unrelated containers cannot connect directly. Keep port 8787 unpublished.

After a configuration change, finish all turns, run `systemctl --user daemon-reload` for unit edits and `systemctl --user restart codex-web-ui.service` to apply the change. Check `https://your-host/ready`, then sign in and confirm an authenticated WebSocket upgrade returns 101. A 403 on a same-site send or upgrade usually warrants checking `ORIGIN` and forwarding. Confirm the raw listener is unreachable from outside the private boundary.

## Manage devices

Open the HTTPS site in a supported browser. Use **Install app** on desktop or Android, or **Share → Add to Home Screen** in Safari on iPhone. Launch from the icon and sign in if prompted. Offline launch requires reconnection. Only versioned public scripts and styles are precached. Drafts remain in the open page and sends never queue offline.

Use **Sign out** on one device or revoke its session over SSH. The listing shows IDs and absolute expiry times. Match the ID against the device's signed-in `/api/session` response if available. Keep the full response private. Reset the password if you cannot identify a lost device.

```sh
node --env-file="$HOME/.config/codex-web-ui/environment" dist/server/owner.js sessions
node --env-file="$HOME/.config/codex-web-ui/environment" dist/server/owner.js revoke SESSION_ID
```

Sessions expire 30 days after login. Revocation or expiry closes the affected live connection and leaves server work running.

## Recovery and limits

- **Approval unavailable** warnings survive browser closure, turn completion and child replacement. **Dismiss warning** clears the corresponding attention across devices and leaves the inline explanation in memory. The service keeps up to 64 notices, evicting dismissed explanations first and combining older outstanding warnings into a count as needed. Removing a project clears its notices. Restarting the service clears all notices.
- If approval delivery is uncertain, reconnect and inspect the fresh conversation snapshot and actual project changes. Never replay the answer. Only if the same request is still pending in the fresh snapshot may you make a new decision. Review any persistent rule again before confirming. If the request has disappeared, treat the outcome as unknown until you can verify it.
- Finish active work before stopping or restarting the service. Restarts and reboots can interrupt turns. Check the last saved output and actual project changes before resubmitting anything marked uncertain. **Stop** requests interruption and leaves changes in place.
- Register the exact server directory. If its identity changes, inspect the resolved directory over SSH and explicitly reconnect it. Removing a registration preserves files and Codex history.
- Use one writer per conversation. Finish the turn, use **Copy thread ID**, then run `codex resume THREAD_ID` in the same project. Codex may take about 60 seconds after `thread/unsubscribe` to release the writer. Wait and retry. Close the CLI session before reopening the thread on the web.
- Send up to four still PNG, JPEG or WebP images per message, each up to 10 MiB and 40 megapixels. The 40 MiB cumulative limit per turn includes **Steer**. Runtime limits may be tighter. Very large native history can still exceed the 64 MiB Codex frame limit. Inspect that history in the CLI. For a live image placeholder, refresh the authenticated conversation to load inline image data when available. External image URLs and file paths stay unavailable.

## Artifact access and retention

Each owner-only bookmark requires a live connection. Every read, download and preview activation verifies the original assistant reference, thread membership and project directory. Removing or replacing a registration invalidates its bookmarks. A deleted file, a changed link or an unverifiable thread can also make a bookmark unavailable. Check the registration and original message before asking for a fresh link.

A dedicated lookup can use up to 100 RPC pages in 10 seconds. At most two scans run per App Server. A timed-out call can occupy a slot until it settles. If verification fails temporarily, check Codex connectivity and retry. Very old answers or large turns can exceed the budget repeatedly. Inline previews keep their separate 20-page limit.

Use project-relative links or absolute paths inside the registered root. The link parser checks every component of an absolute path, including the project root and its ancestors. If the project sits under a hidden or blocked directory such as `.worktrees`, absolute links remain inactive. Use project-relative links there. See the [file types and limits](../README.md#project-files). The reader rejects traversal, queries, symlinks, hard links, hidden components, dependency directories and common credential or key names. It excludes SVG, animated images, logs, source and configuration formats. ZIP support requires a conventional single-disk central directory. Split and ZIP64 archives are unsupported. The service checks archive structure without unpacking entries. Filename and content checks cannot detect every secret or unsafe download.

Ordinary bookmarks follow saved file changes. For an [interactive preview](#interactive-previews), retain the original revision unchanged and create a separate revision for edits. Each new visit requires consent before scripts run. The database stores bookmark IDs, message coordinates and target digests. It contains no archived file bytes, raw artifact paths or message text in the bookmark table. Back up project files and any required preview revisions separately.

## Upgrade and rollback

Use an independent SSH session for a separately approved rollout. Before any new command opens application state, retain the previous build and a matching integrity-checked backup for rollback.

Version 0.5.0 upgrades the 0.4.1 database from schema 9 to schema 10. Back up the database before first launch. Rolling back to 0.4.1 requires its matching backup. Two builds reported 0.3.0, one before artifact support and one after. Record the installed Git revision, set `db` to the configured SQLite file and run `sqlite3 -readonly "$db" 'PRAGMA user_version'`.

- **Schema 9** upgrades to 10 on first open. Both experiments start off with no model override. Existing names, bookmarks and reviewer choices are retained.
- **Schema 8** first upgrades to 9, adding bookmark mappings and invalidation on registration changes.
- **Schema 7** first applies the schema 8 owner preferences migration.

Prepare and test the new revision in a separate checkout. Record the current revision, unit and environment. Finish active turns and wait for delegated workers to settle, then stop the service before changing code or data. Run each step individually and stop on any error or integrity result other than `ok`. The example uses the default state directory and the SQLite CLI. Adjust both backup and restore paths for a custom `STATE_DIR`.

```sh
umask 077
backup=$(mktemp -d "$HOME/codex-web-backup.XXXXXXXX")
db="$HOME/.local/state/codex-web-ui/state.sqlite"
systemctl --user stop codex-web-ui.service
git rev-parse HEAD > "$backup/revision"
cp ~/.config/systemd/user/codex-web-ui.service ~/.config/codex-web-ui/environment "$backup/"
sqlite3 "$db" ".backup '$backup/state.sqlite'"
sqlite3 "$backup/state.sqlite" 'PRAGMA integrity_check; PRAGMA user_version'
printf '%s\n' "$backup"
```

Require a successful backup and results of `ok` and the expected source version (`9` with artifact support, `8` for the original 0.3.0 or `7` for 0.2.0). Keep the backup private and record its location. Retain the old checkout for rollback. Put the new build at the unit's working directory, reload systemd if the unit changed, start with `systemctl --user start codex-web-ui.service` and repeat the health and sign-in checks. After startup, verify that `sqlite3 "$db" 'PRAGMA user_version'` reports `10`. Restoring an older backup loses any bookmark mappings created since that backup.

After upgrading, refresh each open browser tab and installed app before sending messages or answering approvals. Check that About shows 0.5.0. An old client cannot send a normal turn against a newer saved reviewer revision. An old page may still show obsolete controls. Reopen the conversation and check the current pending request before deciding.

To roll back, stop the service again. Preserve the failed state separately, restore the previous checkout, unit and environment, then restore the matching SQLite backup. This reverts application metadata, including password and session records. Reset the password **before** restarting to invalidate any restored sessions. Do not copy or edit private Codex storage.

```sh
# Set backup and db to the recorded paths if reconnecting over SSH.
cd "$HOME/CodexWebUI"
sqlite3 "$db" ".restore '$backup/state.sqlite'"
sqlite3 "$db" 'PRAGMA integrity_check; PRAGMA user_version'
# Verify ok and the recorded source schema before continuing (9, 8 or 7).
node --env-file="$HOME/.config/codex-web-ui/environment" dist/server/owner.js password
systemctl --user daemon-reload
systemctl --user start codex-web-ui.service
```

Recheck readiness, sign-in, project identity and saved conversations.

## Manual release checks

After automated tests pass, use an authorized staging host, disposable directories and an isolated CLI profile shared by the staging service and CLI. Review any model usage and tool permissions before starting. Record versions, results and limitations in the review. Keep transcripts, credentials and private paths out of the repository. Checks 1–5 gate release. Production rollout is a separate operator action.

1. **CLI handoff.** Check the CLI configuration before starting. Use one thread ID throughout each round trip and finish each turn before handing off.

   - **CLI → web → CLI → web.** Start a CLI chat in a temporary trusted checkout, record its thread ID and exit the CLI. Register that directory in the web app, continue the chat and verify **Copy thread ID** matches the original. Run `codex resume THREAD_ID` in the same checkout, confirm the web turn is present, append one distinct CLI turn and exit. Reopen the original thread in the web app. Verify the ID still matches and the appended turn appears exactly once.
   - **Web → CLI → web.** Start a second chat in the web app and copy its ID. Run `codex resume THREAD_ID` with that ID, verify the web turn, append one distinct CLI turn and exit. Return to the same web chat and verify its ID and exactly one copy of the new CLI turn.
   - Confirm abandoned drafts create no history. Change a thread's model and effort, verify both persist across devices and confirm the CLI configuration is unchanged.

2. **Concurrency.** Start two tasks in one directory and a third in another. Expect the shared-directory warning. Verify independent progress and that **Steer** and **Stop** affect only the intended thread and turn. Switch networks mid-send. Close every client during work, then reconnect on a second device. Confirm a single copy of each message and turn.
3. **Consent.** In the disposable profile only, register the local, stdio-only [MCP fixture](../tests/fixtures/consent-mcp.mjs) before starting the staging service.

   ```sh
   codex mcp add probe -- node "$HOME/CodexWebUI/tests/fixtures/consent-mcp.mjs"
   ```

   Ask Codex to call the probe's `decide` tool once. Codex may first ask permission to run the tool. Review that separately. The subsequent **Consent** checkbox must start unchecked. Disconnect during the question and reopen it on a second device. Race **Accept** from both devices without checking the box. Expect one result with `action` equal to `accept` and `consent` equal to `false`. Repeat with an explicit check, decline and cancellation. In a separate disposable run, restart the staging service during a fresh pending request. Verify the UI explains the interruption or unknown outcome, the old controls expire and nothing replays. Remove the fixture with `codex mcp remove probe` and restart the idle staging service.

   **Automated command review.** After a build, run `npm run test:e2e -- tests/e2e/continuity.spec.ts`. The [continuity test](../tests/e2e/continuity.spec.ts) injects the [three-choice request](../tests/fixtures/approval.ts) for `pwd` into a [synthetic child](../tests/fixtures/fake-codex.mjs) and checks replies using simulated desktop and phone browsers. The [Playwright harness](../tests/e2e/fixture.ts) listens on `127.0.0.1` with temporary credentials. Keep it on loopback.

   **Physical phone command review.** Use a separate authorized, disposable staging instance with its own owner password, isolated state and a trusted HTTPS origin reachable through the staging proxy from both devices. Use only a temporary copy of the synthetic child with its adjacent `.e2e` file containing the disposable project path. As in the continuity test, a local staging driver in the app process must call `fixture/approval` with the active thread ID and `pwdScope`, then read `fixture/status` to check replies. Keep these calls private to the driver. Never expose a fixture endpoint or run a real elevated command for this check. If this setup is unavailable, record the physical check as outstanding.

   Start on desktop, close every browser with the request pending and reopen the same thread on a phone. Verify exactly three choices in order, **Allow once**, **Allow and save a rule for commands starting with “pwd”** and **Cancel and stop this turn**. Open the rule review, check the exact prefix `["pwd"]` and use **Back**. Verify the child received no answer. In separate fresh runs, select each choice once. Only the rule requires a second click on **Allow and save**. Verify one corresponding reply per run with `accept`, the exact prefix amendment or `cancel`, and check that the controls disappear on both devices.
4. **Devices.** Install and launch on a phone and desktop. Check long output, touch navigation, keyboard focus, Enter, Shift+Enter, composition input, camera, paste, image upload and narrow-screen layout. Confirm reconnect preserves an open draft and offline reload exposes no conversation.
5. **Access and recovery.** Verify proxy-only reachability, a failed cross-origin write and WebSocket upgrade, harmless rendering of hostile Markdown, and a 429 after five failed login attempts in a minute. Check sign-out, expiry, SSH revocation and password reset with two open devices. Confirm work continues after SSH logout. Reboot the idle staging host, confirm startup before SSH login and rehearse rollback.
6. **Optional integrations.** In Settings → Conversations, verify both switches start off. Use a disposable ChatGPT subscription thread only with approval. Check one automatic name on a new Web UI conversation and one explicit **Suggest prompt** request. Test typing during generation, Tab and tap acceptance without sending, model changes, cancellation, turning each feature off and reconnecting from a second device. Check real third-party plugin handoffs separately.

### Additional 0.2.0 staging checks

Record these results before rollout. Synthetic browser tests and earlier 0.1.1 checks provide baseline evidence only.

- Regenerate both default and experimental App Server schemas and TypeScript bindings with the installed target. Verify native renames, filtered lists and external changes across sequential handoff. Check duplicate and uncertain delivery on desktop and a physical phone.
- Exercise inherited, manual, automatic and policy-restricted reviewer choices with a disposable profile. Check the effective routing on the next turn and after CLI handoff. Repeat the ordered command checks while Settings is open. Verify exactly one reply and one completed command for **Allow once**.
- With authorization, compare usage windows, reset refresh, account changes and installed plugin versions against the staging profile. Test missing optional data, narrow tables, hidden unread work, draft attachments and return focus. Avoid saving private responses.
- Verify preview identity on fresh and resumed turns in the staging project. Check isolation, file replacement, revocation and offline reload. Rehearse a schema 6 backup, upgrade and rollback on temporary state.

### Additional 0.5.0 release evidence

Record the build revision, CLI version, date, results and any outstanding checks. Keep the earlier manual checks above open until exercised on authorized staging.

- [ ] **Automation.** On Node.js 24, run `npm run check`, `npm test`, `npm run build` and `npm run test:e2e` in order. Record type-check status, unit counts and skips, build status and results for Chromium and mobile WebKit. Confirm the synthetic handshake and About identify Web UI 0.5.0, including About while disconnected. Rehearse restoring a disposable backup with the matching previous build. Open a separate copy with the candidate and check schema 10, reviewer preferences and any existing bookmark mappings.
- [ ] **Commands.** On desktop and phone, expand a multiline command and check that its output opens independently. Verify that pending approval prompts show the complete command.
- [ ] **Artifacts.** On staging, reopen a synthetic bookmark on a second device without disturbing a draft or active turn. Check download, fresh preview consent, rejection of a replaced preview and sign-out. Verify [proxy cache exclusions and log redaction](#terminate-https-at-the-proxy).
- [ ] **Native delegation and permissions.** On disposable staging verify both delegation modes, nested workers, siblings answered independently, parent interruption and follow-up, and actual ancestor closure behavior. Check one native reply per decision and one interruption for the selected worker. Verify native command menus, rule and permission scopes, and reviewer inheritance and restrictions across two devices. Finish parent and worker activity before sequential CLI handoff.
- [ ] **Devices and sound.** On a physical phone and desktop, close all browsers during a pending worker request, reopen and answer once. Test the default chime and spoken Boop with Preview, browser background restrictions, two open tabs and reconnect silence. Sounds start muted and require an open app. Compare both recordings at the same volume and confirm owner listening approval before shipping a new recording.
- [ ] **Optional features.** Confirm experimental negotiation alone sends no samples. Confirm unsupported CLI versions and API-key accounts have no sampling capability. Confirm that a missing selected model prevents generation and the shared connection remains usable. Check the [known limitations](research/conversation-assistance.md) before enabling either setting.
- [ ] **Operator rollout.** Verify staging proxy behavior, service recovery and rollback using disposable state. Record separate rollout authorization before using the independent SSH procedure above. Refresh every open client and check About, server connectivity and Codex availability following upgrade.

## Interactive previews

The Web UI recognizes finalized assistant references without installing anything. For optional authoring support, review the bundled skill and helper. From a reviewed checkout, install a private copy for the CLI user on Linux with Node.js 24. Choose an unused destination.

~~~sh
mkdir -p "$HOME/.agents/skills"
dest="$HOME/.agents/skills/codex-web-ui-visualizations"
mkdir -m 700 "$dest" && cp -R skills/codex-web-ui-visualizations/. "$dest/"
~~~

Start a fresh CLI session to discover the skill. To remove it, move that directory outside the skills search path to an unused private location, then start a fresh session. No service or CLI configuration changes are required.

The helper writes one exclusive revision under `.local/visualizations/<thread-id>/` in the registered working directory. Before use, exclude `/.local/visualizations/` from Git through the project’s local Git exclude file and exclude it from web publishing, synchronization and exported assets. Check existing tracking separately. The helper does not edit ignore rules. Each file is limited to 5 MiB. The owner monitors disk use and manages retention. Removing a registration revokes Web UI access and leaves files in place. Removing a revision makes its old card unavailable.

Use only self-contained UTF-8 HTML with embedded styles, scripts, SVG, Canvas and data images. Keep icon licenses with redistributed icons. A digest checks the bytes, without establishing author trust. Scripts in the opaque frame can consume resources and navigate the frame itself. Ordinary network resources, nested frames, forms, parent access and popups are blocked. Only open trusted content. Never rely on complete network isolation. When the parent thread or directory cannot be verified, use text alone.

A disposable CLI 0.172.0 check used a signed-out temporary home, a loopback synthetic model and the ordinary read-only shell tool. The shell’s `CODEX_THREAD_ID` and working directory matched the native thread and disposable project both after creation and after resuming in a fresh App Server process. Repeat this check on staging when changing CLI versions. A delegated child’s identity cannot stand in for its parent.
