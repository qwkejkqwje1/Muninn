// Слой хранения шифротекста.
//
// Воркер хранит только непрозрачные зашифрованные объекты под
// случайными id, поэтому любой объект можно положить в любое
// key-value/файловое хранилище, не меняя клиента и формат данных.
//
// Роли хранилищ:
//   primary — биндинг VAULT (Workers KV или R2), как раньше;
//   bulk    — необязательное место для тяжёлых вложений
//             (даёт «лишнее» место: KV и D1 остаются для заметок);
//   mirror  — необязательная копия всего: вторая независимая
//             точка восстановления на другом провайдере.
//
// Выбор: переменные BLOB_BULK и BLOB_MIRROR = "s3" | "webdav".
// BLOB_PRIMARY = "s3" | "webdav" уводит и мелкие объекты (заметки,
// манифест, заголовок) во внешнее хранилище мимо биндинга VAULT:
// бесплатный Workers KV даёт лишь 1 000 записей/сутки, импорт тысяч
// заметок его пробивает, а WebDAV/S3 такого дневного лимита не имеют.
// Старые объекты из KV при этом по-прежнему находятся чтением по
// очереди; новая копия в KV не пишется.
// Доступы — секреты окружения, в браузер не попадают никогда.
//
//   S3_ENDPOINT, S3_BUCKET, S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY,
//   S3_REGION (по умолчанию "auto"), S3_PREFIX (по умолчанию "muninn/")
//   WEBDAV_URL, WEBDAV_USER, WEBDAV_PASSWORD,
//   WEBDAV_PREFIX (по умолчанию "muninn/")
//
// Целостность проверяет вызывающий (SHA-256 из D1): если реплика
// повреждена или отсутствует, читается следующая.

const enc = new TextEncoder()

function hex(bytes) {
  return Array.from(new Uint8Array(bytes))
    .map(b => b.toString(16).padStart(2, "0"))
    .join("")
}

async function sha256Hex(data) {
  return hex(await crypto.subtle.digest("SHA-256", data))
}

async function hmac(key, data) {
  const imported = await crypto.subtle.importKey(
    "raw", key, { name: "HMAC", hash: "SHA-256" }, false, ["sign"])
  return new Uint8Array(await crypto.subtle.sign(
    "HMAC", imported, typeof data === "string" ? enc.encode(data) : data))
}

function encodeKey(key) {
  return key.split("/").map(part =>
    encodeURIComponent(part).replace(
      /[!'()*]/g, c => "%" + c.charCodeAt(0).toString(16).toUpperCase())
  ).join("/")
}

function cleanPrefix(prefix, fallback) {
  const value = (prefix ?? fallback).replace(/^\/+/, "")
  return value && !value.endsWith("/") ? value + "/" : value
}

function requireHttps(url, name) {
  const parsed = new URL(url)
  const local = parsed.hostname === "localhost" ||
    parsed.hostname === "127.0.0.1"
  if (parsed.protocol !== "https:" && !local) {
    throw new Error(name + ": разрешён только https.")
  }
  return parsed
}

// ───────────────────────── AWS Signature V4 ─────────────────────────

export async function signV4({
  method, url, headers = {}, payloadHash,
  accessKeyId, secretAccessKey, region, service = "s3", now = new Date()
}) {
  const target = new URL(url)
  const stamp = now.toISOString().replace(/[:-]|\.\d{3}/g, "")
  const day = stamp.slice(0, 8)

  const all = {
    ...headers,
    host: target.host,
    "x-amz-content-sha256": payloadHash,
    "x-amz-date": stamp
  }

  const names = Object.keys(all).map(n => n.toLowerCase()).sort()
  const lowered = Object.fromEntries(
    Object.entries(all).map(([k, v]) => [k.toLowerCase(), String(v).trim()]))
  const canonicalHeaders =
    names.map(n => n + ":" + lowered[n] + "\n").join("")
  const signedHeaders = names.join(";")

  const query = [...target.searchParams.entries()]
    .map(([k, v]) => [encodeURIComponent(k), encodeURIComponent(v)])
    .sort((a, b) => a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)
    .map(([k, v]) => k + "=" + v).join("&")

  const canonical = [
    method, target.pathname, query,
    canonicalHeaders, signedHeaders, payloadHash
  ].join("\n")

  const scope = `${day}/${region}/${service}/aws4_request`
  const toSign = [
    "AWS4-HMAC-SHA256", stamp, scope,
    await sha256Hex(enc.encode(canonical))
  ].join("\n")

  let key = await hmac(enc.encode("AWS4" + secretAccessKey), day)
  key = await hmac(key, region)
  key = await hmac(key, service)
  key = await hmac(key, "aws4_request")
  const signature = hex(await hmac(key, toSign))

  return {
    ...all,
    Authorization:
      `AWS4-HMAC-SHA256 Credential=${accessKeyId}/${scope}, ` +
      `SignedHeaders=${signedHeaders}, Signature=${signature}`
  }
}

// ───────────────────────── S3-совместимое ─────────────────────────
// Cloudflare R2 (S3 API), Backblaze B2, Wasabi, MinIO, Storj и т.д.

export function s3Store(env, fetcher = fetch) {
  const needed = [
    "S3_ENDPOINT", "S3_BUCKET",
    "S3_ACCESS_KEY_ID", "S3_SECRET_ACCESS_KEY"
  ]
  const missing = needed.filter(name => !env[name])
  if (missing.length) {
    throw new Error("S3: не заданы " + missing.join(", "))
  }
  const endpoint = requireHttps(env.S3_ENDPOINT, "S3").origin
  const region = env.S3_REGION || "auto"
  const prefix = cleanPrefix(env.S3_PREFIX, "muninn/")

  const urlFor = key =>
    `${endpoint}/${encodeURIComponent(env.S3_BUCKET)}/` +
    encodeKey(prefix + key)

  async function call(method, key, body) {
    const url = urlFor(key)
    const payloadHash = body
      ? await sha256Hex(body)
      : await sha256Hex(new Uint8Array(0))
    const headers = await signV4({
      method, url, payloadHash, region,
      headers: body ? { "content-type": "application/octet-stream" } : {},
      accessKeyId: env.S3_ACCESS_KEY_ID,
      secretAccessKey: env.S3_SECRET_ACCESS_KEY
    })
    delete headers.host
    return fetcher(url, { method, headers, body })
  }

  return {
    name: "s3",

    async get(key) {
      const response = await call("GET", key)
      if (response.status === 404) return null
      if (!response.ok) throw new Error("S3 GET " + response.status)
      return response.arrayBuffer()
    },

    async put(key, bytes) {
      const response = await call("PUT", key, bytes)
      if (!response.ok) throw new Error("S3 PUT " + response.status)
    },

    async has(key) {
      const response = await call("HEAD", key)
      if (response.status === 404) return false
      if (!response.ok) throw new Error("S3 HEAD " + response.status)
      return true
    },

    async delete(key) {
      const response = await call("DELETE", key)
      if (!response.ok && response.status !== 404) {
        throw new Error("S3 DELETE " + response.status)
      }
    }
  }
}

// ───────────────────────── WebDAV ─────────────────────────
// Koofr, Nextcloud, ownCloud, Яндекс.Диск, pCloud, Box, NAS.
// Koofr: WEBDAV_URL=https://app.koofr.net/dav/Koofr (регистр пути
// важен), USER — email аккаунта, PASSWORD — пароль приложения из
// Preferences → Password; папка muninn/ создаётся MKCOL при первой
// записи. Используются только PUT/GET/HEAD/DELETE/MKCOL + Basic
// auth, PROPFIND не нужен.

function normalizeWebdavBase(rawUrl) {
  const parsed = requireHttps(rawUrl, "WebDAV")
  let href = parsed.href.replace(/\/+$/, "")
  // Частая опечатка у Koofr: /dav/koofr вместо /dav/Koofr (регистр важен).
  if (parsed.hostname === "app.koofr.net") {
    href = href.replace(/\/dav\/koofr(\/|$)/i, "/dav/Koofr$1")
  }
  return href
}

const RETRYABLE_WEBDAV = new Set([429, 500, 502, 503, 504])

function sleepMs(ms) {
  return new Promise(resolve => setTimeout(resolve, ms))
}

export function webdavStore(env, fetcher = fetch) {
  const missing = ["WEBDAV_URL", "WEBDAV_USER", "WEBDAV_PASSWORD"]
    .filter(name => !env[name])
  if (missing.length) {
    throw new Error("WebDAV: не заданы " + missing.join(", "))
  }
  const base = normalizeWebdavBase(env.WEBDAV_URL)
  const isKoofr = base.includes("app.koofr.net")
  const prefix = cleanPrefix(env.WEBDAV_PREFIX, "muninn/")
  const auth = "Basic " + btoa(
    String.fromCharCode(...enc.encode(
      env.WEBDAV_USER + ":" + env.WEBDAV_PASSWORD)))
  const made = new Set()
  const inFlightDirs = new Map()

  const urlFor = key => `${base}/${encodeKey(prefix + key)}`

  async function call(method, url, body) {
    let lastError = null
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const response = await fetcher(url, {
          method,
          headers: {
            Authorization: auth,
            ...(body ? { "Content-Type": "application/octet-stream" } : {})
          },
          body,
          signal: AbortSignal.timeout(20000)
        })
        if (!RETRYABLE_WEBDAV.has(response.status) || attempt === 2) {
          return response
        }
        const retryAfter = Number(response.headers?.get?.("retry-after"))
        const wait = Number.isFinite(retryAfter) && retryAfter > 0
          ? Math.min(retryAfter * 1000, 4000)
          : 250 * Math.pow(2, attempt)
        await sleepMs(wait)
      } catch (err) {
        lastError = err
        if (attempt === 2) throw err
        await sleepMs(250 * Math.pow(2, attempt))
      }
    }
    throw lastError ?? new Error("WebDAV request failed")
  }

  // WebDAV не создаёт родительские каталоги сам: 409 на PUT —
  // создаём цепочку MKCOL (с дедупликацией параллельных вызовов) и повторяем.
  async function ensureDirs(key) {
    const parts = (prefix + key).split("/").slice(0, -1)
    let path = ""
    for (const part of parts) {
      path += (path ? "/" : "") + part
      if (made.has(path)) continue
      let pending = inFlightDirs.get(path)
      if (!pending) {
        const dirPath = path
        pending = (async () => {
          const response = await call("MKCOL", `${base}/${encodeKey(dirPath)}/`)
          // 201 создан, 405 уже есть, 301/302 — сервер добавил слэш.
          if (![201, 405, 301, 302, 200].includes(response.status)) {
            throw new Error("WebDAV MKCOL " + response.status)
          }
          made.add(dirPath)
        })().finally(() => {
          inFlightDirs.delete(dirPath)
        })
        inFlightDirs.set(dirPath, pending)
      }
      await pending
    }
  }

  return {
    name: "webdav",
    provider: isKoofr ? "koofr" : "webdav",
    endpoint: base,

    async get(key) {
      const response = await call("GET", urlFor(key))
      if (response.status === 404) return null
      if (!response.ok) throw new Error("WebDAV GET " + response.status)
      return response.arrayBuffer()
    },

    async put(key, bytes) {
      let response = await call("PUT", urlFor(key), bytes)
      if (response.status === 409 || response.status === 404) {
        await ensureDirs(key)
        response = await call("PUT", urlFor(key), bytes)
      }
      if (!response.ok) throw new Error("WebDAV PUT " + response.status)
    },

    async has(key) {
      const response = await call("HEAD", urlFor(key))
      if (response.status === 404) return false
      if (!response.ok) throw new Error("WebDAV HEAD " + response.status)
      return true
    },

    async delete(key) {
      const response = await call("DELETE", urlFor(key))
      if (!response.ok && response.status !== 404) {
        throw new Error("WebDAV DELETE " + response.status)
      }
    },

    async probe() {
      const started = Date.now()
      const dirUrl = `${base}/${encodeKey(prefix.replace(/\/+$/, ""))}/`
      const head = await call("HEAD", dirUrl)
      if (head.status === 401 || head.status === 403) {
        return {
          ok: false,
          provider: isKoofr ? "koofr" : "webdav",
          endpoint: base,
          status: head.status,
          latencyMs: Date.now() - started,
          message: isKoofr
            ? "Отказ авторизации (401/403): для Koofr нужен пароль приложения из Preferences → Password, а не основной пароль аккаунта."
            : "Отказ авторизации WebDAV (" + head.status + "). Проверьте WEBDAV_USER и WEBDAV_PASSWORD."
        }
      }
      if (head.status === 404) {
        // Пробуем создать рабочую папку muninn/ через MKCOL
        const mk = await call("MKCOL", dirUrl)
        if (![200, 201, 301, 302, 405].includes(mk.status)) {
          return {
            ok: false,
            provider: isKoofr ? "koofr" : "webdav",
            endpoint: base,
            status: mk.status,
            latencyMs: Date.now() - started,
            message: isKoofr
              ? "Не удалось открыть каталог Koofr (" + mk.status + "). Проверьте WEBDAV_URL = https://app.koofr.net/dav/Koofr (регистр важен)."
              : "Каталог WebDAV недоступен (MKCOL " + mk.status + ")."
          }
        }
      } else if (!head.ok && ![200, 204, 301, 302, 405].includes(head.status)) {
        return {
          ok: false,
          provider: isKoofr ? "koofr" : "webdav",
          endpoint: base,
          status: head.status,
          latencyMs: Date.now() - started,
          message: "WebDAV вернул статус " + head.status
        }
      }
      return {
        ok: true,
        provider: isKoofr ? "koofr" : "webdav",
        endpoint: base,
        status: head.status,
        latencyMs: Date.now() - started,
        message: isKoofr
          ? "Koofr WebDAV подключён и готов к работе (Edge-кэш активен)."
          : "WebDAV подключён и готов к работе."
      }
    }
  }
}

// ───────────────────────── primary: KV / R2 ─────────────────────────

export function bindingStore(binding) {
  return {
    name: "primary",

    async get(key) {
      const value = await binding.get(key, "arrayBuffer")
        .catch(() => binding.get(key))
      if (!value) return null
      if (value instanceof ArrayBuffer) return value
      if (typeof value.arrayBuffer === "function") {
        return value.arrayBuffer()
      }
      return null
    },

    async put(key, bytes) {
      try {
        await binding.put(key, bytes, {
          httpMetadata: { contentType: "application/octet-stream" }
        })
      } catch {
        await binding.put(key, bytes)
      }
    },

    async has(key) {
      return (await this.get(key)) !== null
    },

    async delete(key) {
      await binding.delete(key)
    }
  }
}

// ───────────────────────── сборка из окружения ─────────────────────────

const BUILDERS = { s3: s3Store, webdav: webdavStore }

function external(env, role, fetcher) {
  const choice = String(env[role] || "").toLowerCase()
  if (!choice) return null
  const build = BUILDERS[choice]
  if (!build) throw new Error(role + ": неизвестный провайдер " + choice)
  return build(env, fetcher)
}

// Порог для bulk: мелкие объекты (заметки, манифест) остаются
// в primary — там они читаются быстрее всего.
export function isBulkKind(kind) {
  return kind === "attachment"
}

// Заметки и манифесты в D1: 100 000 записей строк в сутки против
// 1 000 записей KV. Предел строки 2 МБ: крупнее уйдёт в запасное место.
function d1Store(db) {
  let ready
  const table = () => ready ??= db.prepare(
    "CREATE TABLE IF NOT EXISTS blobs (key TEXT PRIMARY KEY, data BLOB NOT NULL)"
  ).run().catch(error => { ready = undefined; throw error })
  const query = async (sql, ...args) => {
    await table()
    return db.prepare(sql).bind(...args)
  }
  return {
    name: "d1",
    async get(key) {
      const row = await (await query(
        "SELECT data FROM blobs WHERE key = ?", key)).first()
      return row ? new Uint8Array(row.data) : null
    },
    async has(key) {
      const row = await (await query(
        "SELECT 1 AS present FROM blobs WHERE key = ?", key)).first()
      return Boolean(row)
    },
    async put(key, bytes) {
      if (bytes.byteLength > 1_900_000) throw new Error("Объект велик для D1.")
      await (await query(
        "INSERT OR REPLACE INTO blobs (key, data) VALUES (?, ?)",
        key, bytes.slice().buffer)).run()
    },
    async delete(key) {
      await (await query("DELETE FROM blobs WHERE key = ?", key)).run()
    }
  }
}

export function createBlobStore(env, fetcher = fetch) {
  const primary = bindingStore(env.VAULT)
  const bulk = external(env, "BLOB_BULK", fetcher)
  const mirror = external(env, "BLOB_MIRROR", fetcher)
  const externalPrimary = external(env, "BLOB_PRIMARY", fetcher)
  const d1 = env.NOTES_DB === "d1" && env.DB ? d1Store(env.DB) : null
  const notesStore = externalPrimary || primary
  const storeFor = kind =>
    d1 && (kind === "note" || kind === "manifest") ? d1 : notesStore

  // Порядок чтения: где объект должен лежать по правилам, затем
  // всё остальное. Так старые объекты (до включения bulk) находятся.
  function readOrder(kind) {
    const order = isBulkKind(kind) && bulk
      ? [bulk, primary, mirror]
      : [storeFor(kind), d1, notesStore, primary, bulk, mirror]
    return [...new Set(order.filter(Boolean))]
  }

  return {
    describe() {
      return {
        primary: d1 ? "d1"
          : externalPrimary ? externalPrimary.name : "kv-or-r2",
        bulk: bulk ? bulk.name : null,
        mirror: mirror ? mirror.name : null
      }
    },

    // verify(bytes) → boolean: проверка SHA-256 из D1. Повреждённая
    // или отсутствующая реплика не останавливает чтение.
    async get(key, kind, verify) {
      let last = null
      for (const store of readOrder(kind)) {
        try {
          const bytes = await store.get(key)
          if (!bytes) continue
          if (verify && !(await verify(bytes))) {
            last = "integrity"
            continue
          }
          return { bytes, from: store.name, failedIntegrity: last === "integrity" }
        } catch {
          last = "unavailable"
        }
      }
      return { bytes: null, from: null, failedIntegrity: last === "integrity" }
    },

    // Запись в основное место обязательна; зеркало — по возможности.
    // mirrorOk=false сообщает, что копию нужно догнать синхронизацией.
    // Если основное место отказало (например, исчерпан дневной лимит
    // записей Workers KV — 1000/сутки на бесплатном плане, а импорт
    // Keep это тысячи объектов), объект пишется в bulk/зеркало, чтобы
    // синхронизация не вставала целиком: чтение и так проверяет все
    // хранилища по очереди. Копия в primary при этом отсутствует,
    // пока объект не перезапишут.
    async put(key, bytes, kind) {
      const main = isBulkKind(kind) && bulk ? bulk : storeFor(kind)
      let wrote = null
      let mainError = null
      // Зеркало пишем параллельно с основным, а не после него:
      // последовательный PUT в Koofr удваивал время каждой заметки.
      const mirrorPromise = mirror && mirror.name !== main.name
        ? mirror.put(key, bytes).then(() => true, () => false)
        : null
      try {
        await main.put(key, bytes)
        wrote = main
      } catch (error) {
        mainError = error
        for (const fallback of [bulk, mirror, notesStore, primary]) {
          if (!fallback || fallback === main) continue
          if (wrote && fallback.name === wrote.name) continue
          try {
            await fallback.put(key, bytes)
            wrote = fallback
            break
          } catch { /* пробуем следующее хранилище */ }
        }
        if (!wrote) throw mainError
      }
      let mirrorOk = true
      if (mirrorPromise) {
        mirrorOk = await mirrorPromise
      } else if (mirror && mirror.name !== wrote.name) {
        try { await mirror.put(key, bytes) } catch { mirrorOk = false }
      }
      return { mirrorOk, wrote: wrote.name, spilled: wrote !== main }
    },

    // Удаление с отчётом: сборка мусора должна знать, какое
    // хранилище отказало, чтобы вернуть объект в реестр и
    // повторить позже, а не потерять сироту навсегда.
    async deleteDetailed(key) {
      // bulk/mirror/primary могут быть одним провайдером (Koofr):
      // удаляем по одному разу на провайдера и параллельно, иначе
      // сборка мусора тысяч объектов идёт по два DELETE в Koofr
      // на каждый объект строго последовательно.
      const stores = [...new Map(
        [d1, primary, bulk, mirror, externalPrimary]
          .filter(Boolean)
          .map(store => [store.name, store])
      ).values()]
      const results = await Promise.all(stores.map(async store => {
        try {
          await store.delete(key)
          return null
        } catch (error) {
          return {
            store: store.name,
            message: String(error?.message || error).slice(0, 160)
          }
        }
      }))
      const failed = results.filter(Boolean)
      return { ok: failed.length === 0, failed }
    },

    async delete(key) {
      await this.deleteDetailed(key)
    },

    // Догнать зеркало: копирует только то, чего в нём нет.
    async syncMirror(entries, verifyFor) {
      if (!mirror) {
        return { enabled: false, copied: 0, present: 0, failed: 0, firstError: null }
      }
      let copied = 0, present = 0, failed = 0, firstError = null
      let next = 0
      const worker = async () => {
        while (next < entries.length) {
          const { key, kind, sha } = entries[next++]
          try {
            // Вложения при bulk=зеркало уже лежат в том же Koofr:
            // HEAD по каждому из сотен объектов — лишние запросы.
            if (kind === "attachment" && bulk && bulk.name === mirror.name) {
              present++; continue
            }
            // BLOB_PRIMARY=тот же провайдер, что зеркало: заметки уже
            // пишутся прямо туда, HEAD по каждой — лишние запросы.
            if (externalPrimary && storeFor(kind) === externalPrimary &&
                externalPrimary.name === mirror.name) {
              present++; continue
            }
            if (await mirror.has(key)) { present++; continue }
            const found = await this.get(key, kind, verifyFor(sha))
            if (!found.bytes || found.from === mirror.name) {
              failed++
              if (!firstError) firstError = "объект не найден в основном хранилище"
              continue
            }
            await mirror.put(key, found.bytes)
            copied++
          } catch (error) {
            failed++
            if (!firstError) {
              firstError = String(error?.message || error).slice(0, 160)
            }
          }
        }
      }
      await Promise.all(Array.from(
        { length: Math.min(10, entries.length) }, worker))
      return { enabled: true, copied, present, failed, firstError }
    }
  }
}
