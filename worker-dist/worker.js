// worker/blobstore.js
var enc = new TextEncoder();
function hex(bytes) {
  return Array.from(new Uint8Array(bytes)).map((b) => b.toString(16).padStart(2, "0")).join("");
}
async function sha256Hex(data) {
  return hex(await crypto.subtle.digest("SHA-256", data));
}
async function hmac(key, data) {
  const imported = await crypto.subtle.importKey(
    "raw",
    key,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  return new Uint8Array(await crypto.subtle.sign(
    "HMAC",
    imported,
    typeof data === "string" ? enc.encode(data) : data
  ));
}
function encodeKey(key) {
  return key.split("/").map(
    (part) => encodeURIComponent(part).replace(
      /[!'()*]/g,
      (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase()
    )
  ).join("/");
}
function cleanPrefix(prefix, fallback) {
  const value = (prefix ?? fallback).replace(/^\/+/, "");
  return value && !value.endsWith("/") ? value + "/" : value;
}
function requireHttps(url, name) {
  const parsed = new URL(url);
  const local = parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1";
  if (parsed.protocol !== "https:" && !local) {
    throw new Error(name + ": \u0440\u0430\u0437\u0440\u0435\u0448\u0451\u043D \u0442\u043E\u043B\u044C\u043A\u043E https.");
  }
  return parsed;
}
async function signV4({
  method,
  url,
  headers = {},
  payloadHash,
  accessKeyId,
  secretAccessKey,
  region,
  service = "s3",
  now = /* @__PURE__ */ new Date()
}) {
  const target = new URL(url);
  const stamp = now.toISOString().replace(/[:-]|\.\d{3}/g, "");
  const day = stamp.slice(0, 8);
  const all = {
    ...headers,
    host: target.host,
    "x-amz-content-sha256": payloadHash,
    "x-amz-date": stamp
  };
  const names = Object.keys(all).map((n) => n.toLowerCase()).sort();
  const lowered = Object.fromEntries(
    Object.entries(all).map(([k, v]) => [k.toLowerCase(), String(v).trim()])
  );
  const canonicalHeaders = names.map((n) => n + ":" + lowered[n] + "\n").join("");
  const signedHeaders = names.join(";");
  const query = [...target.searchParams.entries()].map(([k, v]) => [encodeURIComponent(k), encodeURIComponent(v)]).sort((a, b) => a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0).map(([k, v]) => k + "=" + v).join("&");
  const canonical = [
    method,
    target.pathname,
    query,
    canonicalHeaders,
    signedHeaders,
    payloadHash
  ].join("\n");
  const scope = `${day}/${region}/${service}/aws4_request`;
  const toSign = [
    "AWS4-HMAC-SHA256",
    stamp,
    scope,
    await sha256Hex(enc.encode(canonical))
  ].join("\n");
  let key = await hmac(enc.encode("AWS4" + secretAccessKey), day);
  key = await hmac(key, region);
  key = await hmac(key, service);
  key = await hmac(key, "aws4_request");
  const signature = hex(await hmac(key, toSign));
  return {
    ...all,
    Authorization: `AWS4-HMAC-SHA256 Credential=${accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`
  };
}
function s3Store(env, fetcher = fetch) {
  const needed = [
    "S3_ENDPOINT",
    "S3_BUCKET",
    "S3_ACCESS_KEY_ID",
    "S3_SECRET_ACCESS_KEY"
  ];
  const missing = needed.filter((name) => !env[name]);
  if (missing.length) {
    throw new Error("S3: \u043D\u0435 \u0437\u0430\u0434\u0430\u043D\u044B " + missing.join(", "));
  }
  const endpoint = requireHttps(env.S3_ENDPOINT, "S3").origin;
  const region = env.S3_REGION || "auto";
  const prefix = cleanPrefix(env.S3_PREFIX, "muninn/");
  const urlFor = (key) => `${endpoint}/${encodeURIComponent(env.S3_BUCKET)}/` + encodeKey(prefix + key);
  async function call(method, key, body) {
    const url = urlFor(key);
    const payloadHash = body ? await sha256Hex(body) : await sha256Hex(new Uint8Array(0));
    const headers = await signV4({
      method,
      url,
      payloadHash,
      region,
      headers: body ? { "content-type": "application/octet-stream" } : {},
      accessKeyId: env.S3_ACCESS_KEY_ID,
      secretAccessKey: env.S3_SECRET_ACCESS_KEY
    });
    delete headers.host;
    return fetcher(url, { method, headers, body });
  }
  return {
    name: "s3",
    async get(key) {
      const response = await call("GET", key);
      if (response.status === 404) return null;
      if (!response.ok) throw new Error("S3 GET " + response.status);
      return response.arrayBuffer();
    },
    async put(key, bytes) {
      const response = await call("PUT", key, bytes);
      if (!response.ok) throw new Error("S3 PUT " + response.status);
    },
    async has(key) {
      const response = await call("HEAD", key);
      if (response.status === 404) return false;
      if (!response.ok) throw new Error("S3 HEAD " + response.status);
      return true;
    },
    async delete(key) {
      const response = await call("DELETE", key);
      if (!response.ok && response.status !== 404) {
        throw new Error("S3 DELETE " + response.status);
      }
    }
  };
}
function normalizeWebdavBase(rawUrl) {
  const parsed = requireHttps(rawUrl, "WebDAV");
  let href = parsed.href.replace(/\/+$/, "");
  if (parsed.hostname === "app.koofr.net") {
    href = href.replace(/\/dav\/koofr(\/|$)/i, "/dav/Koofr$1");
  }
  return href;
}
var RETRYABLE_WEBDAV = /* @__PURE__ */ new Set([429, 500, 502, 503, 504]);
function sleepMs(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
function webdavStore(env, fetcher = fetch) {
  const missing = ["WEBDAV_URL", "WEBDAV_USER", "WEBDAV_PASSWORD"].filter((name) => !env[name]);
  if (missing.length) {
    throw new Error("WebDAV: \u043D\u0435 \u0437\u0430\u0434\u0430\u043D\u044B " + missing.join(", "));
  }
  const base = normalizeWebdavBase(env.WEBDAV_URL);
  const isKoofr = base.includes("app.koofr.net");
  const prefix = cleanPrefix(env.WEBDAV_PREFIX, "muninn/");
  const auth = "Basic " + btoa(
    String.fromCharCode(...enc.encode(
      env.WEBDAV_USER + ":" + env.WEBDAV_PASSWORD
    ))
  );
  const made = /* @__PURE__ */ new Set();
  const inFlightDirs = /* @__PURE__ */ new Map();
  const urlFor = (key) => `${base}/${encodeKey(prefix + key)}`;
  async function call(method, url, body) {
    let lastError = null;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const response = await fetcher(url, {
          method,
          headers: {
            Authorization: auth,
            ...body ? { "Content-Type": "application/octet-stream" } : {}
          },
          body,
          signal: AbortSignal.timeout(2e4)
        });
        if (!RETRYABLE_WEBDAV.has(response.status) || attempt === 2) {
          return response;
        }
        const retryAfter = Number(response.headers?.get?.("retry-after"));
        const wait = Number.isFinite(retryAfter) && retryAfter > 0 ? Math.min(retryAfter * 1e3, 4e3) : 250 * Math.pow(2, attempt);
        await sleepMs(wait);
      } catch (err) {
        lastError = err;
        if (attempt === 2) throw err;
        await sleepMs(250 * Math.pow(2, attempt));
      }
    }
    throw lastError ?? new Error("WebDAV request failed");
  }
  async function ensureDirs(key) {
    const parts = (prefix + key).split("/").slice(0, -1);
    let path = "";
    for (const part of parts) {
      path += (path ? "/" : "") + part;
      if (made.has(path)) continue;
      let pending = inFlightDirs.get(path);
      if (!pending) {
        const dirPath = path;
        pending = (async () => {
          const response = await call("MKCOL", `${base}/${encodeKey(dirPath)}/`);
          if (![201, 405, 301, 302, 200].includes(response.status)) {
            throw new Error("WebDAV MKCOL " + response.status);
          }
          made.add(dirPath);
        })().finally(() => {
          inFlightDirs.delete(dirPath);
        });
        inFlightDirs.set(dirPath, pending);
      }
      await pending;
    }
  }
  return {
    name: "webdav",
    provider: isKoofr ? "koofr" : "webdav",
    endpoint: base,
    async get(key) {
      const response = await call("GET", urlFor(key));
      if (response.status === 404) return null;
      if (!response.ok) throw new Error("WebDAV GET " + response.status);
      return response.arrayBuffer();
    },
    async put(key, bytes) {
      let response = await call("PUT", urlFor(key), bytes);
      if (response.status === 409 || response.status === 404) {
        await ensureDirs(key);
        response = await call("PUT", urlFor(key), bytes);
      }
      if (!response.ok) throw new Error("WebDAV PUT " + response.status);
    },
    async has(key) {
      const response = await call("HEAD", urlFor(key));
      if (response.status === 404) return false;
      if (!response.ok) throw new Error("WebDAV HEAD " + response.status);
      return true;
    },
    async delete(key) {
      const response = await call("DELETE", urlFor(key));
      if (!response.ok && response.status !== 404) {
        throw new Error("WebDAV DELETE " + response.status);
      }
    },
    async probe() {
      const started = Date.now();
      const dirUrl = `${base}/${encodeKey(prefix.replace(/\/+$/, ""))}/`;
      const head = await call("HEAD", dirUrl);
      if (head.status === 401 || head.status === 403) {
        return {
          ok: false,
          provider: isKoofr ? "koofr" : "webdav",
          endpoint: base,
          status: head.status,
          latencyMs: Date.now() - started,
          message: isKoofr ? "\u041E\u0442\u043A\u0430\u0437 \u0430\u0432\u0442\u043E\u0440\u0438\u0437\u0430\u0446\u0438\u0438 (401/403): \u0434\u043B\u044F Koofr \u043D\u0443\u0436\u0435\u043D \u043F\u0430\u0440\u043E\u043B\u044C \u043F\u0440\u0438\u043B\u043E\u0436\u0435\u043D\u0438\u044F \u0438\u0437 Preferences \u2192 Password, \u0430 \u043D\u0435 \u043E\u0441\u043D\u043E\u0432\u043D\u043E\u0439 \u043F\u0430\u0440\u043E\u043B\u044C \u0430\u043A\u043A\u0430\u0443\u043D\u0442\u0430." : "\u041E\u0442\u043A\u0430\u0437 \u0430\u0432\u0442\u043E\u0440\u0438\u0437\u0430\u0446\u0438\u0438 WebDAV (" + head.status + "). \u041F\u0440\u043E\u0432\u0435\u0440\u044C\u0442\u0435 WEBDAV_USER \u0438 WEBDAV_PASSWORD."
        };
      }
      if (head.status === 404) {
        const mk = await call("MKCOL", dirUrl);
        if (![200, 201, 301, 302, 405].includes(mk.status)) {
          return {
            ok: false,
            provider: isKoofr ? "koofr" : "webdav",
            endpoint: base,
            status: mk.status,
            latencyMs: Date.now() - started,
            message: isKoofr ? "\u041D\u0435 \u0443\u0434\u0430\u043B\u043E\u0441\u044C \u043E\u0442\u043A\u0440\u044B\u0442\u044C \u043A\u0430\u0442\u0430\u043B\u043E\u0433 Koofr (" + mk.status + "). \u041F\u0440\u043E\u0432\u0435\u0440\u044C\u0442\u0435 WEBDAV_URL = https://app.koofr.net/dav/Koofr (\u0440\u0435\u0433\u0438\u0441\u0442\u0440 \u0432\u0430\u0436\u0435\u043D)." : "\u041A\u0430\u0442\u0430\u043B\u043E\u0433 WebDAV \u043D\u0435\u0434\u043E\u0441\u0442\u0443\u043F\u0435\u043D (MKCOL " + mk.status + ")."
          };
        }
      } else if (!head.ok && ![200, 204, 301, 302, 405].includes(head.status)) {
        return {
          ok: false,
          provider: isKoofr ? "koofr" : "webdav",
          endpoint: base,
          status: head.status,
          latencyMs: Date.now() - started,
          message: "WebDAV \u0432\u0435\u0440\u043D\u0443\u043B \u0441\u0442\u0430\u0442\u0443\u0441 " + head.status
        };
      }
      return {
        ok: true,
        provider: isKoofr ? "koofr" : "webdav",
        endpoint: base,
        status: head.status,
        latencyMs: Date.now() - started,
        message: isKoofr ? "Koofr WebDAV \u043F\u043E\u0434\u043A\u043B\u044E\u0447\u0451\u043D \u0438 \u0433\u043E\u0442\u043E\u0432 \u043A \u0440\u0430\u0431\u043E\u0442\u0435 (Edge-\u043A\u044D\u0448 \u0430\u043A\u0442\u0438\u0432\u0435\u043D)." : "WebDAV \u043F\u043E\u0434\u043A\u043B\u044E\u0447\u0451\u043D \u0438 \u0433\u043E\u0442\u043E\u0432 \u043A \u0440\u0430\u0431\u043E\u0442\u0435."
      };
    }
  };
}
function bindingStore(binding) {
  return {
    name: "primary",
    async get(key) {
      const value = await binding.get(key, "arrayBuffer").catch(() => binding.get(key));
      if (!value) return null;
      if (value instanceof ArrayBuffer) return value;
      if (typeof value.arrayBuffer === "function") {
        return value.arrayBuffer();
      }
      return null;
    },
    async put(key, bytes) {
      try {
        await binding.put(key, bytes, {
          httpMetadata: { contentType: "application/octet-stream" }
        });
      } catch {
        await binding.put(key, bytes);
      }
    },
    async has(key) {
      return await this.get(key) !== null;
    },
    async delete(key) {
      await binding.delete(key);
    }
  };
}
var BUILDERS = { s3: s3Store, webdav: webdavStore };
function external(env, role, fetcher) {
  const choice = String(env[role] || "").toLowerCase();
  if (!choice) return null;
  const build = BUILDERS[choice];
  if (!build) throw new Error(role + ": \u043D\u0435\u0438\u0437\u0432\u0435\u0441\u0442\u043D\u044B\u0439 \u043F\u0440\u043E\u0432\u0430\u0439\u0434\u0435\u0440 " + choice);
  return build(env, fetcher);
}
function isBulkKind(kind) {
  return kind === "attachment";
}
function createBlobStore(env, fetcher = fetch) {
  const primary = bindingStore(env.VAULT);
  const bulk = external(env, "BLOB_BULK", fetcher);
  const mirror = external(env, "BLOB_MIRROR", fetcher);
  const externalPrimary = external(env, "BLOB_PRIMARY", fetcher);
  const notesStore = externalPrimary || primary;
  function readOrder(kind) {
    const order = isBulkKind(kind) && bulk ? [bulk, primary, mirror] : [notesStore, primary, bulk, mirror];
    return [...new Set(order.filter(Boolean))];
  }
  return {
    describe() {
      return {
        primary: externalPrimary ? externalPrimary.name : "kv-or-r2",
        bulk: bulk ? bulk.name : null,
        mirror: mirror ? mirror.name : null
      };
    },
    // verify(bytes) → boolean: проверка SHA-256 из D1. Повреждённая
    // или отсутствующая реплика не останавливает чтение.
    async get(key, kind, verify) {
      let last = null;
      for (const store2 of readOrder(kind)) {
        try {
          const bytes = await store2.get(key);
          if (!bytes) continue;
          if (verify && !await verify(bytes)) {
            last = "integrity";
            continue;
          }
          return { bytes, from: store2.name, failedIntegrity: last === "integrity" };
        } catch {
          last = "unavailable";
        }
      }
      return { bytes: null, from: null, failedIntegrity: last === "integrity" };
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
      const main = isBulkKind(kind) && bulk ? bulk : notesStore;
      let wrote = null;
      let mainError = null;
      const mirrorPromise = mirror && mirror.name !== main.name ? mirror.put(key, bytes).then(() => true, () => false) : null;
      try {
        await main.put(key, bytes);
        wrote = main;
      } catch (error) {
        mainError = error;
        for (const fallback of [bulk, mirror, notesStore, primary]) {
          if (!fallback || fallback === main) continue;
          if (wrote && fallback.name === wrote.name) continue;
          try {
            await fallback.put(key, bytes);
            wrote = fallback;
            break;
          } catch {
          }
        }
        if (!wrote) throw mainError;
      }
      let mirrorOk = true;
      if (mirrorPromise) {
        mirrorOk = await mirrorPromise;
      } else if (mirror && mirror.name !== wrote.name) {
        try {
          await mirror.put(key, bytes);
        } catch {
          mirrorOk = false;
        }
      }
      return { mirrorOk, wrote: wrote.name, spilled: wrote !== main };
    },
    async delete(key) {
      const stores = [...new Map(
        [primary, bulk, mirror, externalPrimary].filter(Boolean).map((store2) => [store2.name, store2])
      ).values()];
      await Promise.all(
        stores.map((store2) => store2.delete(key).catch(() => {
        }))
      );
    },
    // Догнать зеркало: копирует только то, чего в нём нет.
    async syncMirror(entries, verifyFor) {
      if (!mirror) {
        return { enabled: false, copied: 0, present: 0, failed: 0, firstError: null };
      }
      let copied = 0, present = 0, failed = 0, firstError = null;
      let next = 0;
      const worker = async () => {
        while (next < entries.length) {
          const { key, kind, sha } = entries[next++];
          try {
            if (kind === "attachment" && bulk && bulk.name === mirror.name) {
              present++;
              continue;
            }
            if (externalPrimary && externalPrimary.name === mirror.name) {
              present++;
              continue;
            }
            if (await mirror.has(key)) {
              present++;
              continue;
            }
            const found = await this.get(key, kind, verifyFor(sha));
            if (!found.bytes || found.from === mirror.name) {
              failed++;
              if (!firstError) firstError = "\u043E\u0431\u044A\u0435\u043A\u0442 \u043D\u0435 \u043D\u0430\u0439\u0434\u0435\u043D \u0432 \u043E\u0441\u043D\u043E\u0432\u043D\u043E\u043C \u0445\u0440\u0430\u043D\u0438\u043B\u0438\u0449\u0435";
              continue;
            }
            await mirror.put(key, found.bytes);
            copied++;
          } catch (error) {
            failed++;
            if (!firstError) {
              firstError = String(error?.message || error).slice(0, 160);
            }
          }
        }
      };
      await Promise.all(Array.from(
        { length: Math.min(10, entries.length) },
        worker
      ));
      return { enabled: true, copied, present, failed, firstError };
    }
  };
}

// worker/access.js
var TOKEN_TTL_MS = 90 * 24 * 60 * 60 * 1e3;
var TOUCH_AFTER_MS = 60 * 60 * 1e3;
var TOKEN_PREFIX = "mdt_";
var encoder = new TextEncoder();
async function sha256Hex2(text) {
  const hash = new Uint8Array(
    await crypto.subtle.digest("SHA-256", encoder.encode(text))
  );
  return Array.from(hash).map((b) => b.toString(16).padStart(2, "0")).join("");
}
function newToken() {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  const text = btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  return TOKEN_PREFIX + text;
}
function bearer(request) {
  const header = request.headers.get("Authorization");
  if (!header?.startsWith("Bearer ")) return null;
  const value = header.slice(7);
  return value.length > 0 && value.length <= 256 ? value : null;
}
async function authenticateDevice(request, env, now = Date.now()) {
  const provided = bearer(request);
  if (!provided || !provided.startsWith(TOKEN_PREFIX)) return null;
  const hash = await sha256Hex2(provided);
  const row = await env.DB.prepare(
    "SELECT device_id, scope, last_used, expires_at FROM device_tokens WHERE token_hash = ?"
  ).bind(hash).first();
  if (!row) return null;
  if (Number(row.expires_at) <= now) {
    await env.DB.prepare(
      "DELETE FROM device_tokens WHERE token_hash = ?"
    ).bind(hash).run().catch(() => {
    });
    return null;
  }
  if (now - Number(row.last_used) >= TOUCH_AFTER_MS) {
    await env.DB.prepare(
      "UPDATE device_tokens SET last_used = ?, expires_at = ? WHERE token_hash = ?"
    ).bind(now, now + TOKEN_TTL_MS, hash).run().catch(() => {
    });
    await env.DB.prepare(
      "UPDATE devices SET last_seen = ? WHERE id = ?"
    ).bind(now, row.device_id).run().catch(() => {
    });
  }
  return { scope: row.scope, deviceId: row.device_id };
}
async function issueDeviceToken(env, { deviceId, name, scope }, now = Date.now()) {
  const token = newToken();
  const hash = await sha256Hex2(token);
  await env.DB.prepare(
    "DELETE FROM device_tokens WHERE device_id = ? AND scope = ?"
  ).bind(deviceId, scope).run();
  await env.DB.prepare(
    "INSERT INTO device_tokens (token_hash, device_id, scope, created_at, last_used, expires_at) VALUES (?, ?, ?, ?, ?, ?)"
  ).bind(hash, deviceId, scope, now, now, now + TOKEN_TTL_MS).run();
  await env.DB.prepare(
    "INSERT INTO devices (id, name, created, last_seen) VALUES (?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET name = excluded.name, last_seen = excluded.last_seen"
  ).bind(deviceId, name, now, now).run();
  return { token, expiresAt: now + TOKEN_TTL_MS };
}
async function revokeDeviceTokens(env, deviceId) {
  await env.DB.prepare(
    "DELETE FROM device_tokens WHERE device_id = ?"
  ).bind(deviceId).run();
}

// worker/index.js
var MAX_BYTES = 24 * 1024 * 1024;
var ROOT_SNAPSHOT = "ROOT";
var encoder2 = new TextEncoder();
var UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
var BASE64_PATTERN = /^[A-Za-z0-9+/]+={0,2}$/;
function json(data, status = 200, additional = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store, private",
      "Pragma": "no-cache",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
      "Cross-Origin-Resource-Policy": "same-origin",
      ...additional
    }
  });
}
function failure(status, code, message) {
  return json({
    ok: false,
    code,
    message
  }, status);
}
async function digest(bytes) {
  return new Uint8Array(
    await crypto.subtle.digest("SHA-256", bytes)
  );
}
async function sha256(bytes) {
  const hash = await digest(bytes);
  return Array.from(hash).map((byte) => byte.toString(16).padStart(2, "0")).join("");
}
async function authorized(request, env) {
  const header = request.headers.get("Authorization");
  if (!header?.startsWith("Bearer ")) {
    return false;
  }
  if (!env.MUNINN_ACCESS_TOKEN || env.MUNINN_ACCESS_TOKEN.length < 40) {
    return false;
  }
  const provided = header.slice(7);
  if (provided.length > 256) {
    return false;
  }
  const actual = await digest(
    encoder2.encode(provided)
  );
  const expected = await digest(
    encoder2.encode(env.MUNINN_ACCESS_TOKEN)
  );
  return crypto.subtle.timingSafeEqual(
    actual,
    expected
  );
}
function hasExactKeys(value, allowed) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const keys = Object.keys(value);
  return keys.length === allowed.length && keys.every((key) => allowed.includes(key));
}
function validBase64(value, maxLength) {
  return typeof value === "string" && value.length > 0 && value.length <= maxLength && value.length % 4 === 0 && BASE64_PATTERN.test(value);
}
function validBox(box, wrappedKey = false) {
  if (!hasExactKeys(box, ["iv", "cipher"])) {
    return false;
  }
  if (!validBase64(box.iv, 16) || box.iv.length !== 16) {
    return false;
  }
  try {
    if (atob(box.iv).length !== 12) {
      return false;
    }
  } catch {
    return false;
  }
  if (!validBase64(box.cipher, MAX_BYTES)) {
    return false;
  }
  if (wrappedKey) {
    try {
      return atob(box.cipher).length === 48;
    } catch {
      return false;
    }
  }
  return box.cipher.length >= 24;
}
function validEnvelope(value) {
  if (!hasExactKeys(value, [
    "format",
    "vaultId",
    "revision",
    "kdf",
    "iterations",
    "salt",
    "passwordBox",
    "recoveryBox",
    "dataBox"
  ])) {
    return false;
  }
  if (value.format !== "muninn-v1") {
    return false;
  }
  if (typeof value.vaultId !== "string" || !UUID_PATTERN.test(value.vaultId)) {
    return false;
  }
  if (!Number.isSafeInteger(value.revision) || value.revision < 1 || value.revision > 1e9) {
    return false;
  }
  if (value.kdf !== "PBKDF2-SHA256" || value.iterations !== 6e5) {
    return false;
  }
  if (!validBase64(value.salt, 24)) {
    return false;
  }
  try {
    if (atob(value.salt).length !== 16) {
      return false;
    }
  } catch {
    return false;
  }
  return validBox(value.passwordBox, true) && validBox(value.recoveryBox, true) && validBox(value.dataBox);
}
function store(env) {
  return createBlobStore(env);
}
async function vaultGet(env, key, kind, verify) {
  const found = await store(env).get(key, kind, verify);
  return found.bytes;
}
async function vaultPut(env, key, bytes, kind) {
  return store(env).put(key, bytes, kind);
}
async function vaultDelete(env, key) {
  await store(env).delete(key);
}
async function latestSnapshot(env) {
  return env.DB.prepare(`
    SELECT
      snapshot_id,
      vault_id,
      revision,
      object_key,
      encrypted_size,
      content_sha256,
      created_at
    FROM cloud_snapshots
    ORDER BY sequence DESC
    LIMIT 1
  `).first();
}
async function getVault(env) {
  const current = await latestSnapshot(env);
  if (!current) {
    return json({
      ok: true,
      exists: false,
      snapshotId: null,
      envelope: null
    });
  }
  const bytes = await vaultGet(env, current.object_key);
  if (!bytes) {
    return failure(
      503,
      "OBJECT_MISSING",
      "\u041E\u0431\u044A\u0435\u043A\u0442 \u0445\u0440\u0430\u043D\u0438\u043B\u0438\u0449\u0430 \u043D\u0435\u0434\u043E\u0441\u0442\u0443\u043F\u0435\u043D."
    );
  }
  const checksum = await sha256(bytes);
  if (checksum !== current.content_sha256) {
    return failure(
      503,
      "INTEGRITY_ERROR",
      "\u041E\u0448\u0438\u0431\u043A\u0430 \u043F\u0440\u043E\u0432\u0435\u0440\u043A\u0438 \u0446\u0435\u043B\u043E\u0441\u0442\u043D\u043E\u0441\u0442\u0438."
    );
  }
  const envelope = JSON.parse(
    new TextDecoder().decode(bytes)
  );
  if (!validEnvelope(envelope)) {
    return failure(
      503,
      "INVALID_OBJECT",
      "\u041D\u0435\u043A\u043E\u0440\u0440\u0435\u043A\u0442\u043D\u044B\u0439 \u0444\u043E\u0440\u043C\u0430\u0442 \u043E\u0431\u044A\u0435\u043A\u0442\u0430."
    );
  }
  return json({
    ok: true,
    exists: true,
    snapshotId: current.snapshot_id,
    savedAt: current.created_at,
    envelope
  });
}
async function getHead(env) {
  const current = await latestSnapshot(env);
  return json({
    ok: true,
    exists: Boolean(current),
    snapshotId: current?.snapshot_id ?? null,
    revision: current?.revision ?? null,
    savedAt: current?.created_at ?? null
  });
}
async function readLimitedBody(request) {
  const length = Number(
    request.headers.get("Content-Length")
  );
  if (length && length > MAX_BYTES) {
    throw new RangeError("TOO_LARGE");
  }
  if (!request.body) {
    throw new Error("EMPTY_BODY");
  }
  const reader = request.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_BYTES) {
        await reader.cancel();
        throw new RangeError("TOO_LARGE");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const result = new Uint8Array(size);
  let position = 0;
  for (const chunk of chunks) {
    result.set(chunk, position);
    position += chunk.length;
  }
  return result;
}
async function saveVault(request, env) {
  const contentType = request.headers.get("Content-Type") || "";
  if (!contentType.includes("application/json")) {
    return failure(
      415,
      "INVALID_CONTENT_TYPE",
      "\u041E\u0436\u0438\u0434\u0430\u043B\u0441\u044F JSON."
    );
  }
  const parent = request.headers.get(
    "X-Muninn-Parent"
  );
  if (!parent || parent !== ROOT_SNAPSHOT && !UUID_PATTERN.test(parent)) {
    return failure(
      400,
      "INVALID_PARENT",
      "\u041D\u0435 \u0443\u043A\u0430\u0437\u0430\u043D\u0430 \u043F\u0440\u0435\u0434\u044B\u0434\u0443\u0449\u0430\u044F \u0432\u0435\u0440\u0441\u0438\u044F."
    );
  }
  let bytes;
  let envelope;
  try {
    bytes = await readLimitedBody(request);
    envelope = JSON.parse(
      new TextDecoder("utf-8", {
        fatal: true
      }).decode(bytes)
    );
  } catch (error) {
    if (error instanceof RangeError) {
      return failure(
        413,
        "TOO_LARGE",
        "\u041F\u0440\u0435\u0432\u044B\u0448\u0435\u043D \u0440\u0430\u0437\u043C\u0435\u0440 \u043E\u0431\u043B\u0430\u0447\u043D\u043E\u0433\u043E \u0441\u043D\u0438\u043C\u043A\u0430."
      );
    }
    return failure(
      400,
      "INVALID_JSON",
      "\u041D\u0435\u043A\u043E\u0440\u0440\u0435\u043A\u0442\u043D\u044B\u0435 \u0434\u0430\u043D\u043D\u044B\u0435."
    );
  }
  if (!validEnvelope(envelope)) {
    return failure(
      400,
      "INVALID_ENVELOPE",
      "\u0414\u0430\u043D\u043D\u044B\u0435 \u043D\u0435 \u0441\u043E\u043E\u0442\u0432\u0435\u0442\u0441\u0442\u0432\u0443\u044E\u0442 \u0444\u043E\u0440\u043C\u0430\u0442\u0443 Muninn."
    );
  }
  const current = await latestSnapshot(env);
  const currentId = current?.snapshot_id ?? ROOT_SNAPSHOT;
  if (parent !== currentId) {
    return failure(
      409,
      "REVISION_CONFLICT",
      "\u0425\u0440\u0430\u043D\u0438\u043B\u0438\u0449\u0435 \u0438\u0437\u043C\u0435\u043D\u0435\u043D\u043E \u043D\u0430 \u0434\u0440\u0443\u0433\u043E\u043C \u0443\u0441\u0442\u0440\u043E\u0439\u0441\u0442\u0432\u0435."
    );
  }
  if (current) {
    if (current.vault_id !== envelope.vaultId) {
      return failure(
        409,
        "VAULT_MISMATCH",
        "\u042D\u0442\u043E \u0434\u0440\u0443\u0433\u043E\u0435 \u0445\u0440\u0430\u043D\u0438\u043B\u0438\u0449\u0435."
      );
    }
    if (envelope.revision !== current.revision + 1) {
      return failure(
        409,
        "INVALID_REVISION",
        "\u041D\u0435\u0432\u0435\u0440\u043D\u0430\u044F \u0440\u0435\u0432\u0438\u0437\u0438\u044F."
      );
    }
  }
  const snapshotId = crypto.randomUUID();
  const storedBytes = encoder2.encode(
    JSON.stringify(envelope)
  );
  const checksum = await sha256(storedBytes);
  const objectKey = `vaults/${envelope.vaultId}/snapshots/${snapshotId}.json`;
  const now = Date.now();
  await vaultPut(env, objectKey, storedBytes);
  let result;
  try {
    result = await env.DB.prepare(`
      INSERT INTO cloud_snapshots (
        snapshot_id,
        parent_id,
        vault_id,
        revision,
        object_key,
        encrypted_size,
        content_sha256,
        created_at
      )
      SELECT ?, ?, ?, ?, ?, ?, ?, ?
      WHERE COALESCE(
        (
          SELECT snapshot_id
          FROM cloud_snapshots
          ORDER BY sequence DESC
          LIMIT 1
        ),
        'ROOT'
      ) = ?
      ON CONFLICT(parent_id) DO NOTHING
    `).bind(
      snapshotId,
      parent,
      envelope.vaultId,
      envelope.revision,
      objectKey,
      storedBytes.byteLength,
      checksum,
      now,
      parent
    ).run();
  } catch {
    return failure(
      503,
      "COMMIT_UNCERTAIN",
      "\u041D\u0435 \u0443\u0434\u0430\u043B\u043E\u0441\u044C \u043F\u043E\u0434\u0442\u0432\u0435\u0440\u0434\u0438\u0442\u044C \u0441\u043E\u0445\u0440\u0430\u043D\u0435\u043D\u0438\u0435. \u041F\u0440\u043E\u0432\u0435\u0440\u044C\u0442\u0435 \u043F\u043E\u0441\u043B\u0435\u0434\u043D\u044E\u044E \u043E\u0431\u043B\u0430\u0447\u043D\u0443\u044E \u0432\u0435\u0440\u0441\u0438\u044E."
    );
  }
  if (result.meta.changes !== 1) {
    await vaultDelete(env, objectKey).catch(() => {
    });
    return failure(
      409,
      "REVISION_CONFLICT",
      "\u0414\u0440\u0443\u0433\u043E\u0435 \u0443\u0441\u0442\u0440\u043E\u0439\u0441\u0442\u0432\u043E \u0443\u0436\u0435 \u0441\u043E\u0445\u0440\u0430\u043D\u0438\u043B\u043E \u0438\u0437\u043C\u0435\u043D\u0435\u043D\u0438\u044F."
    );
  }
  await pruneHistory(env).catch(() => {
  });
  return json({
    ok: true,
    snapshotId,
    revision: envelope.revision,
    savedAt: now,
    encryptedSize: storedBytes.byteLength
  }, 201);
}
async function getStorageStats(env) {
  const row = await env.DB.prepare(`
    SELECT COUNT(*) AS object_count,
      COALESCE(SUM(encrypted_size),0) AS accounted_bytes,
      COALESCE((SELECT encrypted_size FROM cloud_snapshots
        ORDER BY sequence DESC LIMIT 1),0) AS active_bytes
    FROM cloud_snapshots`).first();
  const v1Accounted = Number(row?.accounted_bytes ?? 0);
  const v1Active = Number(row?.active_bytes ?? 0);
  const v1Count = Number(row?.object_count ?? 0);
  const byKind = await env.DB.prepare(
    "SELECT kind, COUNT(*) AS c, COALESCE(SUM(encrypted_size),0) AS b FROM cloud_objects GROUP BY kind"
  ).all().catch(() => ({ results: [] }));
  let v2Bytes = 0;
  let v2Count = 0;
  let notesBytes = 0;
  let notesCount = 0;
  let attachmentsBytes = 0;
  let attachmentsCount = 0;
  for (const r of byKind?.results ?? []) {
    const c = Number(r.c ?? 0);
    const b = Number(r.b ?? 0);
    v2Count += c;
    v2Bytes += b;
    if (r.kind === "note") {
      notesCount += c;
      notesBytes += b;
    } else if (r.kind === "attachment") {
      attachmentsCount += c;
      attachmentsBytes += b;
    }
  }
  const budget = Number(env.MUNINN_STORAGE_BUDGET_BYTES);
  return json({ ok: true, stats: {
    provider: env.MUNINN_STORAGE_PROVIDER === "r2" ? "r2" : "kv",
    activeBytes: v1Active > 0 ? v1Active : notesBytes + attachmentsBytes,
    historyBytes: Math.max(0, v1Accounted - v1Active),
    accountedBytes: v1Accounted + v2Bytes,
    objectCount: v1Count + v2Count,
    notesBytes,
    notesCount,
    attachmentsBytes,
    attachmentsCount,
    appBudgetBytes: Number.isSafeInteger(budget) && budget > 0 ? budget : null,
    measuredAt: Date.now()
  } });
}
async function pruneHistory(env, keep = 3) {
  const { results } = await env.DB.prepare(`
    SELECT snapshot_id, object_key FROM cloud_snapshots
    ORDER BY sequence DESC LIMIT -1 OFFSET ?`).bind(keep).all();
  for (const row of results ?? []) {
    await vaultDelete(env, row.object_key).catch(() => {
    });
    await env.DB.prepare(
      "DELETE FROM cloud_snapshots WHERE snapshot_id = ?"
    ).bind(row.snapshot_id).run().catch(() => {
    });
  }
}
var OBJECT_ID = /^[A-Za-z0-9-]{1,80}$/;
var KINDS = ["header", "manifest", "note", "attachment"];
async function getHead2(env) {
  const row = await env.DB.prepare(
    "SELECT manifest_id, generation, saved_at FROM cloud_head WHERE id = 1"
  ).first();
  return json({
    ok: true,
    exists: Boolean(row),
    manifestId: row?.manifest_id ?? null,
    generation: row?.generation ?? null,
    savedAt: row?.saved_at ?? null
  });
}
function edgeCacheRequest(id, checksum) {
  return new Request(
    `https://muninn-edge-cache.internal/v2/objects/${encodeURIComponent(id)}/${encodeURIComponent(checksum)}`,
    { method: "GET" }
  );
}
async function edgeCacheGet(id, checksum) {
  try {
    if (typeof caches === "undefined" || !caches.default) return null;
    const hit = await caches.default.match(edgeCacheRequest(id, checksum));
    return hit ? await hit.arrayBuffer() : null;
  } catch {
    return null;
  }
}
function edgeCachePut(ctx, id, checksum, bytes) {
  try {
    if (typeof caches === "undefined" || !caches.default) return;
    const resp = new Response(bytes.slice(0), {
      headers: {
        "Content-Type": "application/octet-stream",
        "Cache-Control": "public, max-age=31536000, immutable"
      }
    });
    const promise = caches.default.put(edgeCacheRequest(id, checksum), resp);
    if (ctx && typeof ctx.waitUntil === "function") {
      ctx.waitUntil(promise.catch(() => {
      }));
    }
  } catch {
  }
}
async function putObject(request, env, id, ctx) {
  const kind = request.headers.get("X-Muninn-Kind") || "";
  if (!OBJECT_ID.test(id) || !KINDS.includes(kind))
    return failure(400, "INVALID_OBJECT", "\u041D\u0435\u043A\u043E\u0440\u0440\u0435\u043A\u0442\u043D\u044B\u0439 \u043E\u0431\u044A\u0435\u043A\u0442.");
  let bytes;
  try {
    bytes = await readLimitedBody(request);
  } catch {
    return failure(413, "TOO_LARGE", "\u041E\u0431\u044A\u0435\u043A\u0442 \u0441\u043B\u0438\u0448\u043A\u043E\u043C \u0431\u043E\u043B\u044C\u0448\u043E\u0439.");
  }
  const checksum = await sha256(bytes);
  const existing = await env.DB.prepare(
    "SELECT content_sha256 FROM cloud_objects WHERE object_id = ?"
  ).bind(id).first();
  if (existing && existing.content_sha256 !== checksum && kind !== "header")
    return failure(409, "OBJECT_CONFLICT", "\u041E\u0431\u044A\u0435\u043A\u0442 \u0443\u0436\u0435 \u0441\u0443\u0449\u0435\u0441\u0442\u0432\u0443\u0435\u0442 \u0441 \u0434\u0440\u0443\u0433\u0438\u043C \u0441\u043E\u0434\u0435\u0440\u0436\u0438\u043C\u044B\u043C.");
  if (!existing || kind === "header") {
    try {
      await vaultPut(env, "objects/" + id, new Uint8Array(bytes), kind);
    } catch (error) {
      return failure(
        503,
        "STORAGE_WRITE_FAILED",
        "\u0425\u0440\u0430\u043D\u0438\u043B\u0438\u0449\u0435 \u043E\u0442\u043A\u0430\u0437\u0430\u043B\u043E \u0432 \u0437\u0430\u043F\u0438\u0441\u0438: " + String(error?.message || error).slice(0, 160)
      );
    }
    await env.DB.prepare(`INSERT INTO cloud_objects
      (object_id, kind, encrypted_size, content_sha256, created_at)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(object_id) DO UPDATE SET
        encrypted_size = excluded.encrypted_size,
        content_sha256 = excluded.content_sha256`).bind(id, kind, bytes.byteLength, checksum, Date.now()).run();
    if (kind !== "header") {
      edgeCachePut(ctx, id, checksum, bytes);
    }
  }
  return json({ ok: true, objectId: id, size: bytes.byteLength }, 201);
}
async function getObject(request, env, id, ctx) {
  if (!OBJECT_ID.test(id))
    return failure(400, "INVALID_OBJECT", "\u041D\u0435\u043A\u043E\u0440\u0440\u0435\u043A\u0442\u043D\u044B\u0439 \u043E\u0431\u044A\u0435\u043A\u0442.");
  const row = await env.DB.prepare(
    "SELECT kind, content_sha256 FROM cloud_objects WHERE object_id = ?"
  ).bind(id).first();
  if (!row) return failure(404, "NOT_FOUND", "\u041E\u0431\u044A\u0435\u043A\u0442 \u043D\u0435 \u043D\u0430\u0439\u0434\u0435\u043D.");
  const immutable = row.kind !== "header";
  const etag = `"${row.content_sha256}"`;
  if (immutable && request.headers.get("If-None-Match") === etag) {
    return new Response(null, {
      status: 304,
      headers: {
        ETag: etag,
        "Cache-Control": "private, max-age=31536000, immutable"
      }
    });
  }
  let bytes = null;
  let cacheState = "BYPASS";
  if (immutable) {
    bytes = await edgeCacheGet(id, row.content_sha256);
    cacheState = bytes ? "HIT" : "MISS";
  }
  if (!bytes) {
    const found = await store(env).get(
      "objects/" + id,
      row.kind,
      async (candidate) => await sha256(candidate) === row.content_sha256
    );
    if (!found.bytes) {
      return found.failedIntegrity ? failure(503, "INTEGRITY_ERROR", "\u041E\u0448\u0438\u0431\u043A\u0430 \u043F\u0440\u043E\u0432\u0435\u0440\u043A\u0438 \u0446\u0435\u043B\u043E\u0441\u0442\u043D\u043E\u0441\u0442\u0438.") : failure(503, "OBJECT_MISSING", "\u041E\u0431\u044A\u0435\u043A\u0442 \u043D\u0435\u0434\u043E\u0441\u0442\u0443\u043F\u0435\u043D.");
    }
    bytes = found.bytes;
    if (immutable) {
      edgeCachePut(ctx, id, row.content_sha256, bytes);
    }
  }
  return new Response(bytes, { headers: {
    "Content-Type": "application/octet-stream",
    "Cache-Control": immutable ? "private, max-age=31536000, immutable" : "no-store, private",
    ...immutable ? { ETag: etag, "X-Muninn-Cache": cacheState } : {},
    "X-Content-Type-Options": "nosniff"
  } });
}
async function testBackendConnection(env) {
  if (!env.WEBDAV_URL || !env.WEBDAV_USER || !env.WEBDAV_PASSWORD) {
    return json({
      ok: false,
      provider: "webdav",
      latencyMs: 0,
      status: 0,
      message: "\u0421\u0435\u043A\u0440\u0435\u0442\u044B WEBDAV_URL, WEBDAV_USER \u0438\u043B\u0438 WEBDAV_PASSWORD \u043D\u0435 \u0437\u0430\u0434\u0430\u043D\u044B \u0432 Cloudflare."
    });
  }
  try {
    const result = await webdavStore(env).probe();
    return json(result);
  } catch (err) {
    return json({
      ok: false,
      provider: String(env.WEBDAV_URL).includes("app.koofr.net") ? "koofr" : "webdav",
      latencyMs: 0,
      status: 0,
      message: "\u041E\u0448\u0438\u0431\u043A\u0430 \u0441\u043E\u0435\u0434\u0438\u043D\u0435\u043D\u0438\u044F WebDAV: " + String(err?.message || err).slice(0, 180)
    });
  }
}
async function publishHead(request, env) {
  let body;
  try {
    body = await request.json();
  } catch {
    return failure(400, "INVALID_JSON", "\u041D\u0435\u043A\u043E\u0440\u0440\u0435\u043A\u0442\u043D\u044B\u0435 \u0434\u0430\u043D\u043D\u044B\u0435.");
  }
  const { expectedManifestId, manifestId, generation } = body ?? {};
  if (!OBJECT_ID.test(manifestId || "") || !(expectedManifestId === null || OBJECT_ID.test(expectedManifestId || "")) || !Number.isSafeInteger(generation) || generation < 1)
    return failure(400, "INVALID_PUBLISH", "\u041D\u0435\u043A\u043E\u0440\u0440\u0435\u043A\u0442\u043D\u0430\u044F \u043F\u0443\u0431\u043B\u0438\u043A\u0430\u0446\u0438\u044F.");
  const manifest = await env.DB.prepare(
    "SELECT object_id FROM cloud_objects WHERE object_id = ? AND kind = 'manifest'"
  ).bind(manifestId).first();
  if (!manifest) return failure(400, "MANIFEST_MISSING", "\u041C\u0430\u043D\u0438\u0444\u0435\u0441\u0442 \u043D\u0435 \u0437\u0430\u0433\u0440\u0443\u0436\u0435\u043D.");
  const now = Date.now();
  let result;
  if (expectedManifestId === null) {
    result = await env.DB.prepare(`INSERT INTO cloud_head
      (id, manifest_id, generation, saved_at) VALUES (1, ?, ?, ?)
      ON CONFLICT(id) DO NOTHING`).bind(manifestId, generation, now).run();
  } else {
    result = await env.DB.prepare(`UPDATE cloud_head
      SET manifest_id = ?, generation = ?, saved_at = ?
      WHERE id = 1 AND manifest_id = ?`).bind(manifestId, generation, now, expectedManifestId).run();
  }
  if (result.meta.changes !== 1)
    return failure(409, "REVISION_CONFLICT", "\u0425\u0440\u0430\u043D\u0438\u043B\u0438\u0449\u0435 \u0438\u0437\u043C\u0435\u043D\u0435\u043D\u043E \u043D\u0430 \u0434\u0440\u0443\u0433\u043E\u043C \u0443\u0441\u0442\u0440\u043E\u0439\u0441\u0442\u0432\u0435.");
  return json({ ok: true, manifestId, generation, savedAt: now });
}
async function listObjects(env) {
  const { results } = await env.DB.prepare(`
    SELECT object_id, kind, encrypted_size, created_at
    FROM cloud_objects
    ORDER BY created_at, object_id`).all();
  const objects = (results ?? []).map((row) => ({
    id: row.object_id,
    kind: row.kind,
    size: Number(row.encrypted_size),
    created: Number(row.created_at)
  }));
  return json({
    ok: true,
    objects,
    totalBytes: objects.reduce((sum, object) => sum + object.size, 0)
  });
}
async function cleanupObjects(request, env) {
  let body;
  try {
    body = await request.json();
  } catch {
    return failure(400, "INVALID_JSON", "\u041D\u0435\u043A\u043E\u0440\u0440\u0435\u043A\u0442\u043D\u044B\u0435 \u0434\u0430\u043D\u043D\u044B\u0435.");
  }
  const { deleteIds, generation } = body ?? {};
  if (!Array.isArray(deleteIds) || deleteIds.length > 500 || !deleteIds.every((id) => id === "header" || UUID_PATTERN.test(id)) || generation !== void 0 && (!Number.isSafeInteger(generation) || generation < 1)) {
    return failure(400, "INVALID_CLEANUP", "\u041D\u0435\u043A\u043E\u0440\u0440\u0435\u043A\u0442\u043D\u044B\u0439 \u0441\u043F\u0438\u0441\u043E\u043A \u043E\u0431\u044A\u0435\u043A\u0442\u043E\u0432.");
  }
  const head = await env.DB.prepare(
    "SELECT manifest_id, generation FROM cloud_head WHERE id = 1"
  ).first();
  if (generation !== void 0 && generation !== head?.generation) {
    return failure(
      409,
      "REVISION_CONFLICT",
      "\u0425\u0440\u0430\u043D\u0438\u043B\u0438\u0449\u0435 \u0438\u0437\u043C\u0435\u043D\u0435\u043D\u043E \u043D\u0430 \u0434\u0440\u0443\u0433\u043E\u043C \u0443\u0441\u0442\u0440\u043E\u0439\u0441\u0442\u0432\u0435. \u0421\u0431\u043E\u0440\u043A\u0430 \u043C\u0443\u0441\u043E\u0440\u0430 \u043E\u0442\u043C\u0435\u043D\u0435\u043D\u0430."
    );
  }
  let deleted = 0;
  let freedBytes = 0;
  let conflict = false;
  const cutoff = Date.now() - 10 * 60 * 1e3;
  const ids = [...new Set(deleteIds)].filter((id) => id !== "header" && id !== head?.manifest_id);
  let next = 0;
  const worker = async () => {
    while (!conflict && next < ids.length) {
      const id = ids[next++];
      const removed = generation === void 0 ? await env.DB.prepare(
        "DELETE FROM cloud_objects WHERE object_id = ? AND created_at < ? RETURNING encrypted_size"
      ).bind(id, cutoff).first() : await env.DB.prepare(
        "DELETE FROM cloud_objects WHERE object_id = ? AND created_at < ? AND EXISTS (SELECT 1 FROM cloud_head WHERE id = 1 AND generation = ?) RETURNING encrypted_size"
      ).bind(id, cutoff, generation).first();
      if (!removed) {
        if (generation !== void 0) {
          const current = await env.DB.prepare(
            "SELECT generation FROM cloud_head WHERE id = 1"
          ).first();
          if (current?.generation !== generation) conflict = true;
        }
        continue;
      }
      await vaultDelete(env, "objects/" + id).catch(() => {
      });
      deleted++;
      freedBytes += Number(removed.encrypted_size);
    }
  };
  await Promise.all(Array.from(
    { length: Math.min(10, ids.length) },
    worker
  ));
  if (conflict) {
    return failure(
      409,
      "REVISION_CONFLICT",
      "\u0425\u0440\u0430\u043D\u0438\u043B\u0438\u0449\u0435 \u0438\u0437\u043C\u0435\u043D\u0435\u043D\u043E \u043D\u0430 \u0434\u0440\u0443\u0433\u043E\u043C \u0443\u0441\u0442\u0440\u043E\u0439\u0441\u0442\u0432\u0435. \u0421\u0431\u043E\u0440\u043A\u0430 \u043C\u0443\u0441\u043E\u0440\u0430 \u043E\u0441\u0442\u0430\u043D\u043E\u0432\u043B\u0435\u043D\u0430."
    );
  }
  return json({
    ok: true,
    deleted,
    skipped: deleteIds.length - deleted,
    freedBytes
  });
}
async function registerDevice(request, env) {
  let body;
  try {
    body = await request.json();
  } catch {
    return failure(400, "INVALID_JSON", "\u041D\u0435\u043A\u043E\u0440\u0440\u0435\u043A\u0442\u043D\u044B\u0435 \u0434\u0430\u043D\u043D\u044B\u0435.");
  }
  const { id, name } = body ?? {};
  if (!UUID_PATTERN.test(id || "") || typeof name !== "string" || !name.trim() || name.trim().length > 80) {
    return failure(400, "INVALID_DEVICE", "\u041F\u0440\u043E\u0432\u0435\u0440\u044C\u0442\u0435 \u0438\u043C\u044F \u0438 ID \u0443\u0441\u0442\u0440\u043E\u0439\u0441\u0442\u0432\u0430.");
  }
  const now = Date.now();
  await env.DB.prepare(
    "INSERT INTO devices (id, name, created, last_seen) VALUES (?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET name = excluded.name, last_seen = excluded.last_seen"
  ).bind(id, name.trim(), now, now).run();
  return json({ ok: true });
}
async function listDevices(env) {
  const { results } = await env.DB.prepare(
    "SELECT id, name, created, last_seen, (SELECT scope FROM device_tokens t WHERE t.device_id = devices.id LIMIT 1) AS scope FROM devices ORDER BY last_seen DESC"
  ).all();
  return json({
    ok: true,
    devices: (results ?? []).map((row) => ({
      id: row.id,
      name: row.name,
      created: Number(row.created),
      lastSeen: Number(row.last_seen),
      access: row.scope ?? null
    }))
  });
}
async function deleteDevice(env, id) {
  if (!UUID_PATTERN.test(id || ""))
    return failure(400, "INVALID_DEVICE", "\u041D\u0435\u043A\u043E\u0440\u0440\u0435\u043A\u0442\u043D\u044B\u0439 ID \u0443\u0441\u0442\u0440\u043E\u0439\u0441\u0442\u0432\u0430.");
  await revokeDeviceTokens(env, id);
  await env.DB.prepare(
    "DELETE FROM devices WHERE id = ?"
  ).bind(id).run();
  return json({ ok: true });
}
async function trustDevice(request, env) {
  let body;
  try {
    body = await request.json();
  } catch {
    return failure(400, "INVALID_JSON", "\u041D\u0435\u043A\u043E\u0440\u0440\u0435\u043A\u0442\u043D\u044B\u0435 \u0434\u0430\u043D\u043D\u044B\u0435.");
  }
  const { id, name, scope = "full" } = body ?? {};
  if (!UUID_PATTERN.test(id || "") || typeof name !== "string" || !name.trim() || name.trim().length > 80 || !["full", "inbox"].includes(scope)) {
    return failure(400, "INVALID_DEVICE", "\u041F\u0440\u043E\u0432\u0435\u0440\u044C\u0442\u0435 \u0438\u043C\u044F, ID \u0438 \u043E\u0431\u043B\u0430\u0441\u0442\u044C \u0434\u043E\u0441\u0442\u0443\u043F\u0430.");
  }
  const issued = await issueDeviceToken(
    env,
    { deviceId: id, name: name.trim(), scope }
  );
  return json({ ok: true, token: issued.token, expiresAt: issued.expiresAt });
}
function backendsInfo(env) {
  try {
    return json({ ok: true, backends: createBlobStore(env).describe() });
  } catch (error) {
    return failure(500, "BACKEND_CONFIG", String(error.message || error));
  }
}
var MIRROR_BATCH = 100;
async function syncMirror(request, env) {
  let body;
  try {
    body = await request.json();
  } catch {
    body = {};
  }
  const offset = Number.isSafeInteger(body?.offset) && body.offset >= 0 ? body.offset : 0;
  const totalRow = await env.DB.prepare(
    "SELECT COUNT(*) AS total FROM cloud_objects"
  ).first().catch(() => null);
  const total = Number(totalRow?.total ?? 0);
  const { results } = await env.DB.prepare(`
    SELECT object_id, kind, content_sha256
    FROM cloud_objects ORDER BY object_id LIMIT ? OFFSET ?`).bind(MIRROR_BATCH, offset).all();
  const rows = results ?? [];
  const blobs = createBlobStore(env);
  const entries = rows.map((row) => ({
    key: "objects/" + row.object_id,
    kind: row.kind,
    sha: row.content_sha256
  }));
  const result = await blobs.syncMirror(
    entries,
    (sha) => async (bytes) => await sha256(bytes) === sha
  );
  return json({
    ok: true,
    ...result,
    total,
    nextOffset: offset + rows.length,
    done: rows.length < MIRROR_BATCH
  });
}
var INBOX_MAX_ITEMS = 200;
var INBOX_MAX_TEXT = 64e3;
async function ensureInboxTable(env) {
  await env.DB.prepare(
    "CREATE TABLE IF NOT EXISTS inbox_items (id TEXT PRIMARY KEY, device_id TEXT, kind TEXT NOT NULL, title TEXT NOT NULL, body TEXT NOT NULL, folder TEXT NOT NULL, tags TEXT NOT NULL, created_at INTEGER NOT NULL)"
  ).run();
}
async function addInboxItem(request, env, access) {
  let payload;
  try {
    payload = await request.json();
  } catch {
    return failure(400, "INVALID_JSON", "\u041E\u0436\u0438\u0434\u0430\u043B\u0441\u044F JSON.");
  }
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    return failure(400, "INVALID_JSON", "\u041E\u0436\u0438\u0434\u0430\u043B\u0441\u044F JSON-\u043E\u0431\u044A\u0435\u043A\u0442.");
  }
  const mode = ["note", "task", "checklist"].includes(payload.mode) ? payload.mode : "note";
  const rawText = typeof payload.text === "string" ? payload.text : "";
  const title = typeof payload.title === "string" ? payload.title.trim().slice(0, 300) : "";
  const body = (typeof payload.body === "string" ? payload.body : rawText).trim();
  const folder = typeof payload.folder === "string" ? payload.folder.trim().slice(0, 100) : "";
  const tags = Array.isArray(payload.tags) ? payload.tags.filter((t) => typeof t === "string" && t.trim()).map((t) => t.trim().replace(/^#/, "").slice(0, 60)).slice(0, 30) : [];
  if (!title && !body) {
    return failure(400, "EMPTY_ITEM", "\u0423\u043A\u0430\u0436\u0438\u0442\u0435 text, title \u0438\u043B\u0438 body.");
  }
  if (body.length > INBOX_MAX_TEXT) {
    return failure(413, "TOO_LARGE", "\u0422\u0435\u043A\u0441\u0442 \u043F\u0440\u0435\u0432\u044B\u0448\u0430\u0435\u0442 \u043B\u0438\u043C\u0438\u0442 64 \u041A\u0411.");
  }
  await ensureInboxTable(env);
  const countRow = await env.DB.prepare(
    "SELECT COUNT(*) AS cnt FROM inbox_items"
  ).first();
  if (Number(countRow?.cnt ?? 0) >= INBOX_MAX_ITEMS) {
    return failure(
      429,
      "INBOX_FULL",
      "\u041E\u0447\u0435\u0440\u0435\u0434\u044C \u0432\u0445\u043E\u0434\u044F\u0449\u0438\u0445 \u0437\u0430\u043F\u043E\u043B\u043D\u0435\u043D\u0430 (200). \u041E\u0442\u043A\u0440\u043E\u0439\u0442\u0435 Muninn \u0434\u043B\u044F \u0441\u0438\u043D\u0445\u0440\u043E\u043D\u0438\u0437\u0430\u0446\u0438\u0438."
    );
  }
  const id = crypto.randomUUID();
  const now = Date.now();
  await env.DB.prepare(
    "INSERT INTO inbox_items (id, device_id, kind, title, body, folder, tags, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)"
  ).bind(
    id,
    access.deviceId ?? null,
    mode,
    title,
    body,
    folder,
    JSON.stringify(tags),
    now
  ).run();
  return json({ ok: true, id, mode, createdAt: now }, 201);
}
async function listInboxItems(env) {
  await ensureInboxTable(env);
  const { results } = await env.DB.prepare(
    "SELECT id, device_id, kind, title, body, folder, tags, created_at FROM inbox_items ORDER BY created_at ASC LIMIT 200"
  ).all();
  return json({
    ok: true,
    items: (results ?? []).map((row) => {
      let parsedTags = [];
      try {
        const raw = JSON.parse(row.tags || "[]");
        if (Array.isArray(raw)) parsedTags = raw.filter((t) => typeof t === "string");
      } catch {
        parsedTags = [];
      }
      return {
        id: row.id,
        deviceId: row.device_id ?? null,
        mode: ["note", "task", "checklist"].includes(row.kind) ? row.kind : "note",
        title: String(row.title ?? ""),
        body: String(row.body ?? ""),
        folder: String(row.folder ?? ""),
        tags: parsedTags,
        createdAt: Number(row.created_at)
      };
    })
  });
}
async function ackInboxItems(request, env) {
  let payload;
  try {
    payload = await request.json();
  } catch {
    return failure(400, "INVALID_JSON", "\u041E\u0436\u0438\u0434\u0430\u043B\u0441\u044F JSON.");
  }
  const ids = Array.isArray(payload?.ids) ? payload.ids.filter((id) => typeof id === "string" && UUID_PATTERN.test(id)) : [];
  if (!ids.length) {
    return json({ ok: true, deleted: 0 });
  }
  await ensureInboxTable(env);
  let deleted = 0;
  for (const id of ids.slice(0, 200)) {
    const res = await env.DB.prepare(
      "DELETE FROM inbox_items WHERE id = ?"
    ).bind(id).run();
    deleted += Number(res?.meta?.changes ?? 0);
  }
  return json({ ok: true, deleted });
}
async function api(request, env, ctx) {
  const url = new URL(request.url);
  const origin = request.headers.get("Origin");
  if (origin && origin !== url.origin) {
    return failure(
      403,
      "ORIGIN_DENIED",
      "\u0417\u0430\u043F\u0440\u043E\u0441 \u043E\u0442\u043A\u043B\u043E\u043D\u0451\u043D."
    );
  }
  if (request.headers.get("Sec-Fetch-Site") === "cross-site") {
    return failure(
      403,
      "CROSS_SITE_DENIED",
      "\u0417\u0430\u043F\u0440\u043E\u0441 \u043E\u0442\u043A\u043B\u043E\u043D\u0451\u043D."
    );
  }
  const access = await authorized(request, env) ? { scope: "full", deviceId: null } : await authenticateDevice(request, env);
  if (!access) {
    return failure(
      401,
      "UNAUTHORIZED",
      "\u041D\u0435\u0442 \u0434\u043E\u0441\u0442\u0443\u043F\u0430 \u043A \u0441\u0435\u0440\u0432\u0435\u0440\u0443."
    );
  }
  if (access.scope !== "full" && !(url.pathname === "/api/v1/inbox" && request.method === "POST")) {
    return failure(403, "SCOPE_DENIED", "\u042D\u0442\u043E\u043C\u0443 \u0434\u043E\u0441\u0442\u0443\u043F\u0443 \u0434\u0435\u0439\u0441\u0442\u0432\u0438\u0435 \u0437\u0430\u043F\u0440\u0435\u0449\u0435\u043D\u043E.");
  }
  if (url.pathname === "/api/v1/inbox" && request.method === "POST")
    return addInboxItem(request, env, access);
  if (url.pathname === "/api/v1/inbox" && request.method === "GET")
    return listInboxItems(env);
  if (url.pathname === "/api/v1/inbox/ack" && request.method === "POST")
    return ackInboxItems(request, env);
  if (url.pathname === "/api/v1/devices/trust" && request.method === "POST")
    return trustDevice(request, env);
  if (url.pathname === "/api/v1/head" && request.method === "GET") {
    return getHead(env);
  }
  if (url.pathname === "/api/v1/vault" && request.method === "GET") {
    return getVault(env);
  }
  if (url.pathname === "/api/v1/backends" && request.method === "GET")
    return backendsInfo(env);
  if (url.pathname === "/api/v1/mirror/sync" && request.method === "POST")
    return syncMirror(request, env);
  if (url.pathname === "/api/v1/head2" && request.method === "GET")
    return getHead2(env);
  if (url.pathname === "/api/v1/publish" && request.method === "POST")
    return publishHead(request, env);
  if (url.pathname === "/api/v1/objects" && request.method === "GET")
    return listObjects(env);
  if (url.pathname === "/api/v1/cleanup" && request.method === "POST")
    return cleanupObjects(request, env);
  if (url.pathname === "/api/v1/devices" && request.method === "POST")
    return registerDevice(request, env);
  if (url.pathname === "/api/v1/devices" && request.method === "GET")
    return listDevices(env);
  if (url.pathname.startsWith("/api/v1/devices/") && request.method === "DELETE")
    return deleteDevice(
      env,
      decodeURIComponent(url.pathname.slice(16))
    );
  if (url.pathname === "/api/v1/backends/test" && request.method === "POST")
    return testBackendConnection(env);
  if (url.pathname.startsWith("/api/v1/objects/")) {
    const id = decodeURIComponent(url.pathname.slice(16));
    if (request.method === "PUT") return putObject(request, env, id, ctx);
    if (request.method === "GET") return getObject(request, env, id, ctx);
  }
  if (url.pathname === "/api/v1/storage" && request.method === "GET") {
    return getStorageStats(env);
  }
  if (url.pathname === "/api/v1/vault" && request.method === "PUT") {
    return saveVault(request, env);
  }
  return failure(
    404,
    "NOT_FOUND",
    "\u041C\u0435\u0442\u043E\u0434 API \u043D\u0435 \u043D\u0430\u0439\u0434\u0435\u043D."
  );
}
var index_default = {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.pathname.startsWith("/api/")) {
      try {
        return await api(request, env, ctx);
      } catch {
        return failure(
          500,
          "SERVER_ERROR",
          "\u0412\u043D\u0443\u0442\u0440\u0435\u043D\u043D\u044F\u044F \u043E\u0448\u0438\u0431\u043A\u0430 \u043E\u0431\u043B\u0430\u0447\u043D\u043E\u0433\u043E \u0445\u0440\u0430\u043D\u0438\u043B\u0438\u0449\u0430."
        );
      }
    }
    return env.ASSETS.fetch(request);
  }
};
export {
  index_default as default
};
