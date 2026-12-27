import { defineConfig, devices } from "@playwright/test"

export default defineConfig({
  testDir: "./tests/e2e",
  use: { ignoreHTTPSErrors: true, reducedMotion: "reduce" },
  projects: [
    { name: "chromium", use: {
      browserName: "chromium", viewport: { width: 1190, height: 814 },
      // Chromium checks worker scripts independently of the page context.
      launchOptions: { args: ["--ignore-certificate-errors"] },
    } },
    { name: "mobile-webkit", use: {
      ...devices["iPhone 13"], browserName: "webkit", viewport: { width: 389, height: 814 },
    } },
  ],
})
