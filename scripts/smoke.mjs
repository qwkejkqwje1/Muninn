#!/usr/bin/env node
// Проверка после деплоя: node scripts/smoke.mjs https://<домен>
import { readFile } from "node:fs/promises"

const base = process.argv[2]
if (!base) {
  console.error("Использование: node scripts/smoke.mjs <URL>")
  process.exit(2)
}
const { version } = JSON.parse(
  await readFile(new URL("../package.json", import.meta.url), "utf8"))
const get = path => fetch(new URL(path, base), {
  cache: "no-store", signal: AbortSignal.timeout(20_000)
})
const fail = message => { console.error("✗ " + message); process.exitCode = 1 }
const ok = message => console.log("✓ " + message)

const page = await get("/")
if (page.status === 200) ok("сайт отвечает 200")
else fail("сайт: " + page.status)

// Скрипты из index.html и из списка предзагрузки service worker.
const sources = await page.text() + await (await get("/sw.js")).text()
const scripts = [...new Set(sources.match(/assets\/[\w.-]+\.js/g) ?? [])]
let found = false
for (const path of scripts) {
  if ((await (await get("/" + path)).text()).includes(version)) {
    found = true
    break
  }
}
if (found) ok("бандл содержит " + version)
else fail("в бандле нет " + version)

// Без ключа API обязан отвечать JSON 401: index.html здесь значит,
// что сайт выложен без воркера.
const head = await get("/api/v1/head")
const json = (head.headers.get("content-type") ?? "").includes("application/json")
if (head.status === 401 && json) ok("API без ключа: 401 JSON")
else fail("API: " + head.status + " " + head.headers.get("content-type"))
