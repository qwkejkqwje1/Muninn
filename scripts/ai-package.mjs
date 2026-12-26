#!/usr/bin/env node
// Получатель AI-доступа Muninn (1.0.1): тянет зашифрованный пакет
// по токену mai_… и расшифровывает ключом пакета локально.
// Сервер видит только шифротекст; оба секрета владелец передаёт
// получателю сам, в код и в репозиторий они не попадают.
// Нужен Node 20+, зависимостей нет.
//
//   MUNINN_URL=https://muninn-6fq.pages.dev \
//   MUNINN_AI_TOKEN=mai_… MUNINN_AI_KEY=<ключ пакета> \
//   node scripts/ai-package.mjs [файл-вывод.md]
//
// Без файла печатает пакет в stdout. Формат вывода — Markdown:
// заголовок заметки, папка/теги, тело. Для объёма «задачи» в
// пакете только строки открытых задач.
import { writeFile } from "node:fs/promises"
import { pathToFileURL } from "node:url"

function bytesFromBase64Url(text) {
  return new Uint8Array(Buffer.from(
    text.replace(/-/g, "+").replace(/_/g, "/"), "base64"))
}

// payload = base64url(iv || AES-256-GCM(JSON)), AAD привязан к id
// выдачи: тот же формат, что encryptJson в src/core/external.ts.
export async function decryptAiPackage(payload, packageKey, grantId) {
  const keyBytes = bytesFromBase64Url(packageKey)
  if (keyBytes.length !== 32) throw new Error("Некорректный ключ пакета.")
  const packed = bytesFromBase64Url(payload)
  if (packed.length < 12 + 16) throw new Error("Повреждённый пакет.")
  const key = await crypto.subtle.importKey(
    "raw", keyBytes, "AES-GCM", false, ["decrypt"])
  const plain = await crypto.subtle.decrypt(
    {
      name: "AES-GCM",
      iv: packed.subarray(0, 12),
      additionalData: new TextEncoder().encode("muninn-ai-v1:" + grantId)
    },
    key,
    packed.subarray(12)
  )
  const parsed = JSON.parse(new TextDecoder().decode(plain))
  if (parsed.v !== 1 || !Array.isArray(parsed.notes)) {
    throw new Error("Некорректный AI-пакет.")
  }
  return parsed
}

export function renderPackage(pkg) {
  const lines = [
    "# AI-пакет Muninn",
    "",
    "Объём: " + pkg.scope.kind +
      (pkg.scope.value ? " «" + pkg.scope.value + "»" : "") +
      " · заметок: " + pkg.notes.length +
      " · выдан " + new Date(pkg.createdAt).toISOString(),
    ""
  ]
  for (const note of pkg.notes) {
    lines.push("## " + (note.title || "Без названия"), "")
    const meta = [
      note.folder ? "папка: " + note.folder : "",
      note.tags?.length ? "теги: " + note.tags.join(", ") : ""
    ].filter(Boolean).join(" · ")
    if (meta) lines.push(meta, "")
    lines.push(note.body, "")
  }
  return lines.join("\n")
}

export async function fetchAiPackage(url, token, packageKey) {
  const response = await fetch(new URL("/api/v1/ai/package", url), {
    headers: { Authorization: "Bearer " + token, Accept: "application/json" }
  })
  const data = await response.json().catch(() => null)
  if (!response.ok || !data?.payload || !data?.id) {
    throw new Error(
      data?.message || ("Сервер ответил " + response.status +
        ": токен отозван, истёк или неверен."))
  }
  return decryptAiPackage(data.payload, packageKey, data.id)
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const { MUNINN_URL, MUNINN_AI_TOKEN, MUNINN_AI_KEY } = process.env
  const outFile = process.argv[2]
  if (!MUNINN_URL || !MUNINN_AI_TOKEN || !MUNINN_AI_KEY) {
    console.error(
      "Нужны MUNINN_URL, MUNINN_AI_TOKEN (mai_…) и " +
      "MUNINN_AI_KEY (ключ пакета) в окружении.")
    process.exit(1)
  }
  try {
    const pkg = await fetchAiPackage(
      MUNINN_URL, MUNINN_AI_TOKEN, MUNINN_AI_KEY)
    const text = renderPackage(pkg)
    if (outFile) {
      await writeFile(outFile, text)
      console.error("Записано заметок: " + pkg.notes.length +
        " → " + outFile)
    } else {
      process.stdout.write(text)
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    process.exit(1)
  }
}
