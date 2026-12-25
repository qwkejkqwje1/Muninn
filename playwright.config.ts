import { defineConfig } from "@playwright/test"

declare const process: { env: Record<string, string | undefined> }

// Сквозные тесты на локальной сборке: без секретов и не на проде.
// webServer сам собирает и поднимает preview.
export default defineConfig({
  testDir: "./e2e",
  testMatch: "**/*.e2e.ts",
  timeout: 60_000,
  workers: 1,
  use: {
    baseURL: "http://127.0.0.1:4173",
    trace: "retain-on-failure"
  },
  webServer: {
    command: "npm run build && npm run preview -- --host 127.0.0.1 --port 4173",
    url: "http://127.0.0.1:4173",
    reuseExistingServer: !process.env.CI,
    timeout: 180_000
  },
  projects: [{
    name: "chromium",
    use: { browserName: "chromium" }
  }]
})
