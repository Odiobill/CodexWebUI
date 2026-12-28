---
name: codex-web-ui-visualizations
description: Use when a user of Codex Web UI 0.2.0 or later requests an interactive HTML preview, visual mockup, diagram or revised visualization inside a conversation.
---

# Codex Web UI interactive previews

Each revision is a separate project-local file. The user chooses whether to run it. Always include a useful text description in chat.

## Before saving

| Check | Required value |
| --- | --- |
| Shell | Ordinary shell tool in the parent conversation |
| Directory | Physical working directory of the registered project for this thread |
| Identity | The current shell’s CODEX_THREAD_ID matches that native parent thread |
| Runtime | Linux with Node.js 24 and /proc/self/fd |
| Input | One self-contained UTF-8 HTML document at most 5 MiB and a plain title of 1–120 characters |

Verify the working directory and identity from trusted thread context. Never guess, export a replacement ID, use a delegated child ID, or inspect private Codex files. If either check is unavailable, give the text description and explain why the preview cannot be attached. A delegated agent may return source to its parent.

## Save and present

Build responsive HTML with embedded CSS, JavaScript, SVG or Canvas. Keep secrets and private account data out. Preserve applicable icon licenses. Avoid external dependencies, navigation, forms, storage, and host APIs. The isolated frame can run scripts and navigate itself. Do not promise complete network isolation.

Use the absolute path to the bundled [Node helper](scripts/save-preview.mjs) while staying in the verified project directory. For example, with the optional user installation:

~~~sh
node "$HOME/.agents/skills/codex-web-ui-visualizations/scripts/save-preview.mjs" "Counter study" <<'HTML'
<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">
<style>button{padding:1rem;color:white;background:#08796c;border:0;border-radius:.75rem}</style>
<button onclick="this.textContent=Number(this.textContent)+1">0</button>
HTML
~~~

Copy the single successful stdout line exactly into a standalone, top-level paragraph in the final assistant message. Leave blank lines around it. Keep the description outside that paragraph. A code fence, quotation, list, link, path or legacy visualize reference will not activate the card.

Run the helper again for every revision. Never overwrite, delete or commit preview files. If the helper fails, use text and report the limitation. Do not invent a marker or replace a missing file.

Use a trusted project directory. The helper rechecks paths before creating and writing a file and after syncing it. A concurrent local writer can still move a directory between these checks.
