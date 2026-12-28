# Codex Web UI landing page

The public page introduces self-hosted Codex Web UI to developers who want to leave their desks while work continues on their own Linux server. The primary action opens the installation guide. The secondary action plays the real Boop recording.

## Approaches

The owner selected the dark After hours design for its clear desktop-to-phone handoff. The illustrated Touch grass alternative has a warmer voice but gives the product less space. Use its landscape as a full-width interlude leading into the PWA guide.

## Visitor experience

1. Open with the project icon, feature and PWA links, Boop and GitHub. Set “Close your laptop. Codex keeps coding.” in white and mint on charcoal with fine wave lines behind overlapping desktop and phone views. Use synthetic content and identify any illustrative UI. Link Get started to the repository’s operations guide.
2. Explain how work continues after browsers close, how to review individual agent requests and how to resume a settled thread in the CLI. Cover screenshots, interactive previews, model and reasoning controls, concurrent threads and usage limits in concise supporting copy. Avoid promising survival across server restarts.
3. Switch to the cream landscape with trees, sunset, a tilted phone and “Go touch grass.” The Take it with you button leads to “On your home screen. Or in a tab.”
4. Explain the standalone Progressive Web App window, optional installation and access to the same conversations from a browser. Offer keyboard-accessible iPhone, Android, desktop and browser instructions for the visitor’s own HTTPS workspace. All modes require a server connection. Keep server setup distinct from device installation.
5. Give Boop its own mint panel. Both sound buttons play the existing spoken recording on demand only. Restart on repeat clicks and provide accessible failure feedback. Explain that app sounds start muted and require an open app, with background playback dependent on the browser.
6. Close with the single-developer Linux setup, installation link, MIT license and independent-project disclaimer.

## Delivery and verification

Proposed implementation uses a standalone static site in a dedicated directory and a GitHub Pages workflow that publishes only its built assets. Use relative asset paths under the repository subpath. Keep the public page independent of the app, its service worker, private endpoints, session data and deployment. Use local assets and no tracking. Leave file organization, typography and responsive breakpoints to the builder.

Check the site under the repository subpath in Chromium and mobile WebKit. Verify both Boop controls, repeated playback and failure feedback, PWA choices, links, keyboard navigation, reduced motion and narrow layouts. Keep any public rollout separate from local verification.
