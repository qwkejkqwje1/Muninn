#!/usr/bin/env node
// Шифрует запись публичным ключом Inbox и отправляет на сервер.
// Нужен Node 20+. Формат тот же, что в src/core/inbox-crypto.ts.
//   MUNINN_URL=https://… MUNINN_KEY=mdt_… \
//   node scripts/seal-inbox.mjs inbox-public.pem "Текст" [note|task]
import { readFile } from "node:fs/promises"
import { pathToFileURL } from "node:url"

const b64 = bytes => Buffer.from(bytes).toString("base64")

export async function seal(pem, payload) {
  const spki = Buffer.from(pem.replace(/-----[^-]+-----|\s/g, ""), "base64")
  const rsa = await crypto.subtle.importKey(
    "spki", spki, { name: "RSA-OAEP", hash: "SHA-256" }, false, ["encrypt"])
  const raw = crypto.getRandomValues(new Uint8Array(32))
  const aes = await crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt"])
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const cipher = await crypto.subtle.encrypt({
    name: "AES-GCM", iv, tagLength: 128,
    additionalData: new TextEncoder().encode("muninn-inbox-sealed-v1")
  }, aes, new TextEncoder().encode(JSON.stringify(payload)))
  const wrapped = await crypto.subtle.encrypt({ name: "RSA-OAEP" }, rsa, raw)
  return `MUNINN-SEALED-V1:${b64(wrapped)}:${b64(iv)}:${b64(cipher)}`
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const [pemPath, text, mode = "note"] = process.argv.slice(2)
  const { MUNINN_URL, MUNINN_KEY } = process.env
  if (!pemPath || !text || !MUNINN_URL || !MUNINN_KEY) {
    console.error("Нужны MUNINN_URL, MUNINN_KEY и аргументы: ключ.pem \"текст\" [note|task]")
    process.exit(1)
  }
  const body = await seal(await readFile(pemPath, "utf8"), { body: text, kind: mode })
  const response = await fetch(new URL("/api/v1/inbox", MUNINN_URL), {
    method: "POST",
    headers: {
      Authorization: "Bearer " + MUNINN_KEY,
      "Content-Type": "application/json"
    },
    body: JSON.stringify({ mode, body })
  })
  console.log(response.status, await response.text())
  if (!response.ok) process.exit(1)
}
