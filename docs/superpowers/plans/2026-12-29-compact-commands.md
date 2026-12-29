# Compact command display for 0.4.x

Keep this change in the transcript renderer. Preserve the full command, approval review, status, exit code and independent output disclosure. No server, storage or protocol changes.

1. Exercise synthetic live and historical command items in Playwright. Check short commands, multiline scripts, width changes, keyboard toggling and output independence. Run against the baseline to confirm failure.
2. In Conversation.tsx and theme.css, detect overflow against available width and always fold multiline commands. Render a single-line preview with an accessible Expand or Collapse button. Keep state local to each mounted item.
3. Build and verify with npm run check, npm test and both Playwright projects. Check narrow widths, completion while expanded and the existing approval tests.

Review focus includes a stable width threshold when the button appears, long unbroken tokens, and independent access to output with either command state.
