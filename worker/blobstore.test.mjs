import { expect, it, describe } from "vitest"
import {
  createBlobStore, signV4, s3Store, webdavStore
} from "./blobstore.js"

const EMPTY_SHA =
  "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"

function memoryBinding(initial = {}) {
  const data = new Map(Object.entries(initial))
  return {
    data,
    async get(key) {
      const v = data.get(key)
      return v ? v.slice(0).buffer ?? v : null
    },
    async put(key, bytes) { data.set(key, new Uint8Array(bytes)) },
    async delete(key) { data.delete(key) }
  }
}

// Фейковый WebDAV/S3-сервер поверх fetch.
function fakeRemote({ requireDirs = false } = {}) {
  const files = new Map()
  const dirs = new Set()
  const log = []
  async function fetcher(url, init = {}) {
    const method = init.method || "GET"
    const path = new URL(url).pathname
    log.push(method + " " + path)
    if (method === "MKCOL") {
      const dir = path.replace(/\/$/, "")
      if (dirs.has(dir)) return new Response(null, { status: 405 })
      dirs.add(dir)
      return new Response(null, { status: 201 })
    }
    if (method === "PUT") {
      const parent = path.slice(0, path.lastIndexOf("/"))
      if (requireDirs && !dirs.has(parent)) {
        return new Response(null, { status: 409 })
      }
      files.set(path, new Uint8Array(init.body))
      return new Response(null, { status: 201 })
    }
    if (method === "GET" || method === "HEAD") {
      const f = files.get(path)
      if (!f) return new Response(null, { status: 404 })
      return new Response(method === "GET" ? f : null, { status: 200 })
    }
    if (method === "DELETE") {
      files.delete(path)
      return new Response(null, { status: 204 })
    }
    return new Response(null, { status: 500 })
  }
  return { fetcher, files, dirs, log }
}

describe("AWS Signature V4", () => {
  it("совпадает с официальным тестовым вектором AWS (GET Object)", async () => {
    const headers = await signV4({
      method: "GET",
      url: "https://examplebucket.s3.amazonaws.com/test.txt",
      headers: { Range: "bytes=0-9" },
      payloadHash: EMPTY_SHA,
      accessKeyId: "AKIAIOSFODNN7EXAMPLE",
      secretAccessKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
      region: "us-east-1",
      now: new Date("2013-05-24T00:00:00Z")
    })
    expect(headers.Authorization).toContain(
      "Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41")
    expect(headers.Authorization).toContain(
      "SignedHeaders=host;range;x-amz-content-sha256;x-amz-date")
  })
})

describe("WebDAV", () => {
  const env = {
    WEBDAV_URL: "https://dav.example.com/remote.php/dav/files/me",
    WEBDAV_USER: "me", WEBDAV_PASSWORD: "p@ss"
  }

  it("создаёт каталоги при 409 и читает обратно", async () => {
    const remote = fakeRemote({ requireDirs: true })
    const dav = webdavStore(env, remote.fetcher)
    await dav.put("objects/abc", new Uint8Array([1, 2, 3]))
    expect(remote.log.filter(l => l.startsWith("MKCOL")).length).toBe(2)
    expect([...new Uint8Array(await dav.get("objects/abc"))]).toEqual([1, 2, 3])
    expect(await dav.has("objects/abc")).toBe(true)
    expect(await dav.get("objects/nope")).toBeNull()
    await dav.delete("objects/abc")
    expect(await dav.has("objects/abc")).toBe(false)
  })

  it("Koofr: путь /dav/Koofr/muninn/, Basic auth email:пароль приложения", async () => {
    const remote = fakeRemote({ requireDirs: true })
    const auths = []
    const fetcher = (url, init) => {
      auths.push(init.headers.Authorization)
      return remote.fetcher(url, init)
    }
    const koofrEnv = {
      WEBDAV_URL: "https://app.koofr.net/dav/Koofr",
      WEBDAV_USER: "me@example.com",
      WEBDAV_PASSWORD: "app-password",
      WEBDAV_PREFIX: "muninn/"
    }
    const dav = webdavStore(koofrEnv, fetcher)
    await dav.put("objects/abc", new Uint8Array([4, 5, 6]))
    // Папки muninn/ и muninn/objects/ созданы MKCOL под /dav/Koofr,
    // регистр «Koofr» в пути сохранён.
    expect(remote.log).toContain("MKCOL /dav/Koofr/muninn/")
    expect(remote.log).toContain("MKCOL /dav/Koofr/muninn/objects/")
    expect(remote.files.has("/dav/Koofr/muninn/objects/abc")).toBe(true)
    expect(auths.every(a =>
      a === "Basic " + btoa("me@example.com:app-password"))).toBe(true)
    expect([...new Uint8Array(await dav.get("objects/abc"))])
      .toEqual([4, 5, 6])
    expect(await dav.has("objects/abc")).toBe(true)

    // Новый экземпляр (холодный воркер): первый PUT получает 409,
    // MKCOL по существующим папкам отдаёт 405 — это не ошибка,
    // повторная запись проходит.
    let failPut = true
    const coldFetcher = (url, init) => {
      if (failPut && init.method === "PUT") {
        failPut = false
        return Promise.resolve(new Response(null, { status: 409 }))
      }
      return fetcher(url, init)
    }
    const cold = webdavStore(koofrEnv, coldFetcher)
    await cold.put("objects/def", new Uint8Array([7]))
    expect(remote.files.has("/dav/Koofr/muninn/objects/def")).toBe(true)
    await cold.delete("objects/abc")
    expect(await cold.has("objects/abc")).toBe(false)
  })

  it("отказывается работать по http", () => {
    expect(() => webdavStore({ ...env, WEBDAV_URL: "http://dav.example.com" }))
      .toThrow(/https/)
  })

  it("сообщает, каких настроек не хватает", () => {
    expect(() => webdavStore({ WEBDAV_URL: "https://x.example" }))
      .toThrow(/WEBDAV_USER/)
  })

  it("нормализует регистр /dav/koofr -> /dav/Koofr и повторяет при 429", async () => {
    const seen = []
    let calls = 0
    const dav = webdavStore(
      {
        WEBDAV_URL: "https://app.koofr.net/dav/koofr/",
        WEBDAV_USER: "u@example.com",
        WEBDAV_PASSWORD: "app-password"
      },
      async (url, init) => {
        seen.push({ url, method: init.method })
        calls++
        if (calls === 1) {
          return new Response("rate limited", {
            status: 429,
            headers: { "Retry-After": "0" }
          })
        }
        return new Response(new Uint8Array([42]), { status: 200 })
      }
    )
    const buf = await dav.get("objects/test")
    expect(calls).toBe(2)
    expect(seen[0].url).toBe("https://app.koofr.net/dav/Koofr/muninn/objects/test")
    expect([...new Uint8Array(buf)]).toEqual([42])
  })

  it("probe() подсказывает про пароль приложения Koofr при 401", async () => {
    const dav = webdavStore(
      {
        WEBDAV_URL: "https://app.koofr.net/dav/Koofr",
        WEBDAV_USER: "u@example.com",
        WEBDAV_PASSWORD: "wrong"
      },
      async () => new Response(null, { status: 401 })
    )
    const res = await dav.probe()
    expect(res.ok).toBe(false)
    expect(res.provider).toBe("koofr")
    expect(res.message).toMatch(/пароль приложения/i)
  })
})

describe("S3", () => {
  const env = {
    S3_ENDPOINT: "https://s3.example.com", S3_BUCKET: "vault",
    S3_ACCESS_KEY_ID: "id", S3_SECRET_ACCESS_KEY: "secret"
  }

  it("пишет подписанным запросом и читает обратно", async () => {
    const remote = fakeRemote()
    const seen = []
    const s3 = s3Store(env, (url, init) => {
      seen.push(init.headers)
      return remote.fetcher(url, init)
    })
    await s3.put("objects/x", new Uint8Array([9, 9]))
    expect(seen[0].Authorization).toMatch(/^AWS4-HMAC-SHA256 Credential=id\//)
    expect(seen[0]["x-amz-content-sha256"]).toHaveLength(64)
    expect([...new Uint8Array(await s3.get("objects/x"))]).toEqual([9, 9])
    expect(remote.files.has("/vault/muninn/objects/x")).toBe(true)
  })
})

describe("раскладка и зеркало", () => {
  const dav = {
    WEBDAV_URL: "https://dav.example.com/root",
    WEBDAV_USER: "u", WEBDAV_PASSWORD: "p"
  }

  it("без внешних хранилищ всё лежит в primary", async () => {
    const VAULT = memoryBinding()
    const blobs = createBlobStore({ VAULT })
    await blobs.put("objects/a", new Uint8Array([1]), "attachment")
    expect(VAULT.data.has("objects/a")).toBe(true)
    expect(blobs.describe()).toEqual({
      primary: "kv-or-r2", bulk: null, mirror: null
    })
  })

  it("вложения уходят в bulk, заметки остаются в primary", async () => {
    const VAULT = memoryBinding()
    const remote = fakeRemote()
    const blobs = createBlobStore(
      { VAULT, BLOB_BULK: "webdav", ...dav }, remote.fetcher)
    await blobs.put("objects/img", new Uint8Array([1]), "attachment")
    await blobs.put("objects/note", new Uint8Array([2]), "note")
    expect(VAULT.data.has("objects/img")).toBe(false)
    expect(remote.files.has("/root/muninn/objects/img")).toBe(true)
    expect(VAULT.data.has("objects/note")).toBe(true)
  })

  it("старый объект из primary находится после включения bulk", async () => {
    const VAULT = memoryBinding({ "objects/old": new Uint8Array([7]) })
    const blobs = createBlobStore(
      { VAULT, BLOB_BULK: "webdav", ...dav }, fakeRemote().fetcher)
    const found = await blobs.get("objects/old", "attachment")
    expect([...new Uint8Array(found.bytes)]).toEqual([7])
  })

  it("зеркало получает копию, сбой зеркала не ломает запись", async () => {
    const VAULT = memoryBinding()
    const remote = fakeRemote()
    const ok = createBlobStore(
      { VAULT, BLOB_MIRROR: "webdav", ...dav }, remote.fetcher)
    expect((await ok.put("objects/a", new Uint8Array([1]), "note")).mirrorOk)
      .toBe(true)
    expect(remote.files.size).toBe(1)

    const broken = createBlobStore(
      { VAULT, BLOB_MIRROR: "webdav", ...dav },
      async () => { throw new Error("сеть") })
    const result = await broken.put("objects/b", new Uint8Array([2]), "note")
    expect(result.mirrorOk).toBe(false)
    expect(VAULT.data.has("objects/b")).toBe(true)
  })

  it("повреждённая реплика пропускается, берётся целая из зеркала", async () => {
    const VAULT = memoryBinding({ "objects/a": new Uint8Array([6, 6, 6]) })
    const remote = fakeRemote()
    remote.files.set("/root/muninn/objects/a", new Uint8Array([1, 2, 3]))
    const blobs = createBlobStore(
      { VAULT, BLOB_MIRROR: "webdav", ...dav }, remote.fetcher)
    const found = await blobs.get("objects/a", "note",
      async bytes => new Uint8Array(bytes)[0] === 1)
    expect(found.from).toBe("webdav")
    expect([...new Uint8Array(found.bytes)]).toEqual([1, 2, 3])
  })

  it("если целой реплики нет нигде — сообщает о нарушении целостности", async () => {
    const VAULT = memoryBinding({ "objects/a": new Uint8Array([6]) })
    const blobs = createBlobStore({ VAULT })
    const found = await blobs.get("objects/a", "note", async () => false)
    expect(found.bytes).toBeNull()
    expect(found.failedIntegrity).toBe(true)
  })

  it("отказ primary (лимит KV) не валит запись: объект уходит в bulk", async () => {
    const VAULT = memoryBinding()
    VAULT.put = async () => {
      throw new Error("KV put() limit exceeded for the day.")
    }
    const remote = fakeRemote()
    const blobs = createBlobStore(
      { VAULT, BLOB_BULK: "webdav", BLOB_MIRROR: "webdav", ...dav },
      remote.fetcher)
    const result = await blobs.put(
      "objects/note", new Uint8Array([2]), "note")
    expect(result).toMatchObject({ wrote: "webdav", spilled: true })
    expect(remote.files.has("/root/muninn/objects/note")).toBe(true)
    const found = await blobs.get("objects/note", "note")
    expect([...new Uint8Array(found.bytes)]).toEqual([2])
  })

  it("bulk и зеркало одного провайдера не пишут объект дважды", async () => {
    const VAULT = memoryBinding()
    const remote = fakeRemote()
    const blobs = createBlobStore(
      { VAULT, BLOB_BULK: "webdav", BLOB_MIRROR: "webdav", ...dav },
      remote.fetcher)
    await blobs.put("objects/img", new Uint8Array([1]), "attachment")
    const puts = remote.log.filter(
      line => line === "PUT /root/muninn/objects/img")
    expect(puts).toHaveLength(1)
  })

  it("syncMirror копирует только недостающее", async () => {
    const VAULT = memoryBinding({
      "objects/a": new Uint8Array([1]),
      "objects/b": new Uint8Array([2])
    })
    const remote = fakeRemote()
    remote.files.set("/root/muninn/objects/a", new Uint8Array([1]))
    const blobs = createBlobStore(
      { VAULT, BLOB_MIRROR: "webdav", ...dav }, remote.fetcher)
    const result = await blobs.syncMirror([
      { key: "objects/a", kind: "note", sha: "x" },
      { key: "objects/b", kind: "note", sha: "y" }
    ], () => async () => true)
    expect(result).toMatchObject({ copied: 1, present: 1, failed: 0 })
    expect(remote.files.has("/root/muninn/objects/b")).toBe(true)
  })

  it("syncMirror показывает первую ошибку WebDAV", async () => {
    const VAULT = memoryBinding({ "objects/a": new Uint8Array([1]) })
    const fetcher = async () => new Response("no", { status: 401 })
    const blobs = createBlobStore(
      { VAULT, BLOB_MIRROR: "webdav", ...dav }, fetcher)
    const result = await blobs.syncMirror([
      { key: "objects/a", kind: "note", sha: "x" }
    ], () => async () => true)
    expect(result).toMatchObject({ copied: 0, present: 0, failed: 1 })
    expect(result.firstError).toMatch(/401/)
  })

  it("BLOB_PRIMARY=webdav: заметки мимо KV, старые из KV читаются", async () => {
    const VAULT = memoryBinding({ "objects/old": new Uint8Array([7]) })
    VAULT.put = async () => {
      throw new Error("KV put() limit exceeded for the day.")
    }
    const remote = fakeRemote()
    const blobs = createBlobStore(
      { VAULT, BLOB_BULK: "webdav", BLOB_MIRROR: "webdav",
        BLOB_PRIMARY: "webdav", ...dav }, remote.fetcher)
    const result = await blobs.put(
      "objects/note", new Uint8Array([2]), "note")
    expect(result).toMatchObject({ wrote: "webdav", spilled: false })
    expect(remote.files.has("/root/muninn/objects/note")).toBe(true)
    // bulk = зеркало = primary одного провайдера: одна запись, не три
    const puts = remote.log.filter(
      line => line === "PUT /root/muninn/objects/note")
    expect(puts).toHaveLength(1)
    expect(blobs.describe().primary).toBe("webdav")
    const fresh = await blobs.get("objects/note", "note")
    expect([...new Uint8Array(fresh.bytes)]).toEqual([2])
    const old = await blobs.get("objects/old", "note")
    expect([...new Uint8Array(old.bytes)]).toEqual([7])
  })

  it("неизвестный провайдер — понятная ошибка", () => {
    expect(() => createBlobStore({ VAULT: memoryBinding(), BLOB_MIRROR: "ftp" }))
      .toThrow(/ftp/)
  })
})

describe("заметки и манифесты в D1 (NOTES_DB=d1)", () => {
  function fakeD1({ failPut = false } = {}) {
    const blobs = new Map()
    return {
      blobs,
      prepare(sql) {
        return {
          bind(...args) {
            return {
              async run() {
                if (sql.startsWith("INSERT OR REPLACE INTO blobs")) {
                  if (failPut) throw new Error("D1 недоступна")
                  blobs.set(args[0], new Uint8Array(args[1]))
                } else if (sql.startsWith("DELETE FROM blobs")) {
                  blobs.delete(args[0])
                }
                return { meta: { changes: 1 } }
              },
              async first() {
                if (sql.startsWith("SELECT data FROM blobs")) {
                  const v = blobs.get(args[0])
                  return v ? { data: v.slice(0).buffer } : null
                }
                if (sql.startsWith("SELECT 1")) {
                  return blobs.has(args[0]) ? { present: 1 } : null
                }
                return null
              }
            }
          },
          async run() { return { meta: { changes: 0 } } }
        }
      }
    }
  }

  it("note и manifest пишутся в D1, attachment и header — нет", async () => {
    const VAULT = memoryBinding()
    const DB = fakeD1()
    const blobs = createBlobStore({ VAULT, DB, NOTES_DB: "d1" })
    expect((await blobs.put("objects/n", new Uint8Array([1]), "note")).wrote)
      .toBe("d1")
    expect((await blobs.put("objects/m", new Uint8Array([2]), "manifest")).wrote)
      .toBe("d1")
    await blobs.put("objects/img", new Uint8Array([3]), "attachment")
    await blobs.put("objects/header", new Uint8Array([4]), "header")
    expect(DB.blobs.has("objects/n")).toBe(true)
    expect(DB.blobs.has("objects/m")).toBe(true)
    expect(DB.blobs.has("objects/img")).toBe(false)
    expect(DB.blobs.has("objects/header")).toBe(false)
    expect(VAULT.data.has("objects/img")).toBe(true)
    expect(blobs.describe().primary).toBe("d1")
    const found = await blobs.get("objects/n", "note")
    expect(found.from).toBe("d1")
    expect([...new Uint8Array(found.bytes)]).toEqual([1])
  })

  it("старый объект из KV читается после включения D1", async () => {
    const VAULT = memoryBinding({ "objects/old": new Uint8Array([7]) })
    const blobs = createBlobStore(
      { VAULT, DB: fakeD1(), NOTES_DB: "d1" })
    const found = await blobs.get("objects/old", "note")
    expect([...new Uint8Array(found.bytes)]).toEqual([7])
  })

  it("отказ D1 не валит запись: объект уходит в запасное хранилище", async () => {
    const VAULT = memoryBinding()
    const blobs = createBlobStore(
      { VAULT, DB: fakeD1({ failPut: true }), NOTES_DB: "d1" })
    const result = await blobs.put("objects/n", new Uint8Array([5]), "note")
    expect(result.spilled).toBe(true)
    expect(VAULT.data.has("objects/n")).toBe(true)
    const found = await blobs.get("objects/n", "note")
    expect([...new Uint8Array(found.bytes)]).toEqual([5])
  })

  it("объект крупнее предела строки D1 уходит в запасное хранилище", async () => {
    const VAULT = memoryBinding()
    const DB = fakeD1()
    const blobs = createBlobStore({ VAULT, DB, NOTES_DB: "d1" })
    const big = new Uint8Array(1_900_001)
    const result = await blobs.put("objects/big", big, "note")
    expect(result.spilled).toBe(true)
    expect(DB.blobs.has("objects/big")).toBe(false)
    expect(VAULT.data.get("objects/big").byteLength).toBe(1_900_001)
  })
})
