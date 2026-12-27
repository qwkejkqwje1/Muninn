import { defineConfig } from "vitest/config"

// 1.0.6: отчёт о покрытии (npm run test:coverage). Обычный
// npm test конфиг не меняет: те же include, что были по умолчанию.
export default defineConfig({
  test: {
    // Argon2/медиа-тесты под coverage-инструментацией и параллельной
    // нагрузкой не влезают в дефолтные 5 с и падают по таймауту.
    testTimeout: 30_000,
    hookTimeout: 30_000,
    include: [
      "src/**/*.test.{ts,tsx}",
      "worker/**/*.test.{mjs,ts}",
      "signal-worker/**/*.test.{mjs,ts}"
    ],
    coverage: {
      provider: "v8",
      reporter: ["text", "html"],
      include: [
        "src/**/*.{ts,tsx}", "worker/**/*.ts", "signal-worker/**/*.ts"
      ],
      exclude: [
        "**/*.test.{ts,tsx,mjs}",
        "src/main.tsx",
        "worker/types.d.ts"
      ]
    }
  }
})
