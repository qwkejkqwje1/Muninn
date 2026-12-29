import { beforeEach, describe, expect, it } from "vitest"
import worker from "./index.js"

if (!crypto.subtle.timingSafeEqual) {
  Object.defineProperty(crypto.subtle, "timingSafeEqual", {
    value: (a, b) => {
      const l = new Uint8Array(a), r = new Uint8Array(b)
      if (l.length !== r.length) return false
      let d = 0
      for (let i = 0; i < l.length; i++) d |= l[i] ^ r[i]
      return d === 0
    }
  })
}

const TOKEN = "k".repeat(48)
const ID_A = "11111111-1111-4111-8111-111111111111"
const ID_B = "22222222-2222-4222-8222-222222222222"
const ID_MISSING = "33333333-3333-4333-8333-333333333333"

let objects, kvData, kvPutCount

function makeEnv() {
  return {
    MUNINN_ACCESS_TOKEN: TOKEN,
    VAULT: {
      async get(key) {
        return kvData.get(key) ?? null
      },
      async put(key, bytes) {
        kvPutCount++
        kvData.set(key, bytes instanceof Uint8Array ? bytes.slice().buffer : bytes)
      },
      async delete(key) {
        kvData.delete(key)
      }
    },
    DB: {
      prepare(sql) {
        const exec = (args) => ({
          async first() {
            if (sql.includes("FROM cloud_objects WHERE object_id = ?")) {
              return objects.get(args[0]) ?? null
            }
            return null
          },
          async all() {
            if (sql.includes("FROM cloud_objects WHERE object_id IN")) {
              const results = args
                .filter(id => objects.has(id))
                .map(id => ({ object_id: id, kind: objects.get(id).kind,
                  created_at: objects.get(id).created_at }))
              return { results }
            }
            return { results: [] }
          },
          async run() {
            // 1.0.15: claim/confirm/rollback реестра — честно, как D1.
            if (sql.includes("INSERT INTO cloud_objects")) {
              const [object_id, kind, encrypted_size, content_sha256, created_at] = args
              if (sql.includes("DO NOTHING") && objects.has(object_id))
                return { meta: { changes: 0 } }
              objects.set(object_id, {
                object_id,
                kind,
                encrypted_size,
                content_sha256,
                created_at
              })
              return { meta: { changes: 1 } }
            }
            if (sql.startsWith("UPDATE cloud_objects SET encrypted_size")) {
              const [encrypted_size, content_sha256, created_at,
                object_id, oldSha, oldCreated] = args
              const row = objects.get(object_id)
              if (!row || row.content_sha256 !== oldSha ||
                  row.created_at !== oldCreated)
                return { meta: { changes: 0 } }
              Object.assign(row, { encrypted_size, content_sha256, created_at })
              return { meta: { changes: 1 } }
            }
            if (sql.startsWith("UPDATE cloud_objects SET created_at = ? WHERE object_id = ? AND content_sha256")) {
              const [created_at, object_id, sha, lease] = args
              const row = objects.get(object_id)
              if (!row || row.content_sha256 !== sha ||
                  row.created_at !== lease)
                return { meta: { changes: 0 } }
              row.created_at = created_at
              return { meta: { changes: 1 } }
            }
            if (sql.startsWith("UPDATE cloud_objects SET created_at")) {
              const [created_at, object_id, before] = args
              const row = objects.get(object_id)
              if (!row || !(row.created_at < before))
                return { meta: { changes: 0 } }
              row.created_at = created_at
              return { meta: { changes: 1 } }
            }
            if (sql.startsWith("DELETE FROM cloud_objects")) {
              const [object_id, sha, lease] = args
              const row = objects.get(object_id)
              if (!row || row.content_sha256 !== sha ||
                  row.created_at !== lease)
                return { meta: { changes: 0 } }
              objects.delete(object_id)
              return { meta: { changes: 1 } }
            }
            return { meta: { changes: 1 } }
          }
        })
        return { bind: (...args) => exec(args), ...exec([]) }
      }
    }
  }
}

function authHeaders(extra = {}) {
  return {
    Authorization: "Bearer " + TOKEN,
    ...extra
  }
}

beforeEach(() => {
  objects = new Map()
  kvData = new Map()
  kvPutCount = 0
})

describe("Keyed-CAS worker PUT idempotency and batch /objects/exists", () => {
  it("returns 200 without overwriting original ciphertext on repeat dedup PUT with a new random IV", async () => {
    const env = makeEnv()
    const firstCipher = new Uint8Array([10, 20, 30, 40])
    const secondCipherNewIv = new Uint8Array([99, 88, 77, 66])

    const r1 = await worker.fetch(
      new Request("https://muninn.test/api/v1/objects/" + ID_A, {
        method: "PUT",
        headers: authHeaders({
          "Content-Type": "application/octet-stream",
          "X-Muninn-Kind": "note",
          "X-Muninn-Dedup": "1"
        }),
        body: firstCipher
      }),
      env
    )
    expect(r1.status).toBe(201)
    expect(kvPutCount).toBe(1)

    // Повторная заливка того же Keyed-CAS ID с другим случайным IV:
    // сервер обязан вернуть 200 и НЕ перезаписывать исходный шифротекст.
    const r2 = await worker.fetch(
      new Request("https://muninn.test/api/v1/objects/" + ID_A, {
        method: "PUT",
        headers: authHeaders({
          "Content-Type": "application/octet-stream",
          "X-Muninn-Kind": "note",
          "X-Muninn-Dedup": "1"
        }),
        body: secondCipherNewIv
      }),
      env
    )
    expect(r2.status).toBe(200)
    const body2 = await r2.json()
    expect(body2.deduplicated).toBe(true)
    expect(kvPutCount).toBe(1)

    // Исходный шифротекст в хранилище остался нетронутым
    const getResp = await worker.fetch(
      new Request("https://muninn.test/api/v1/objects/" + ID_A, {
        method: "GET",
        headers: authHeaders()
      }),
      env
    )
    expect(getResp.status).toBe(200)
    expect([...new Uint8Array(await getResp.arrayBuffer())]).toEqual([10, 20, 30, 40])
  })

  it("still rejects non-dedup PUT of existing ID with different bytes with 409", async () => {
    const env = makeEnv()
    await worker.fetch(
      new Request("https://muninn.test/api/v1/objects/" + ID_B, {
        method: "PUT",
        headers: authHeaders({ "X-Muninn-Kind": "note" }),
        body: new Uint8Array([1, 2, 3])
      }),
      env
    )
    const conflict = await worker.fetch(
      new Request("https://muninn.test/api/v1/objects/" + ID_B, {
        method: "PUT",
        headers: authHeaders({ "X-Muninn-Kind": "note" }),
        body: new Uint8Array([4, 5, 6])
      }),
      env
    )
    expect(conflict.status).toBe(409)
  })

  it("POST /api/v1/objects/exists returns only already-stored IDs", async () => {
    const env = makeEnv()
    await worker.fetch(
      new Request("https://muninn.test/api/v1/objects/" + ID_A, {
        method: "PUT",
        headers: authHeaders({ "X-Muninn-Kind": "note", "X-Muninn-Dedup": "1" }),
        body: new Uint8Array([7, 8, 9])
      }),
      env
    )

    const res = await worker.fetch(
      new Request("https://muninn.test/api/v1/objects/exists", {
        method: "POST",
        headers: authHeaders({ "Content-Type": "application/json" }),
        body: JSON.stringify({ ids: [ID_A, ID_MISSING, "not-a-uuid"] })
      }),
      env
    )
    expect(res.status).toBe(200)
    const json = await res.json()
    expect(json.present).toEqual([ID_A])
  })
})

describe("Dedup не подтверждает то, чего нет (0.4)", () => {
  const put = (env, kind, body) => worker.fetch(
    new Request("https://muninn.test/api/v1/objects/" + ID_A, {
      method: "PUT",
      headers: authHeaders({ "X-Muninn-Kind": kind, "X-Muninn-Dedup": "1" }),
      body
    }), env)

  it("исчезнувший объект записывается заново и отвечает не 200", async () => {
    const env = makeEnv()
    await put(env, "note", new Uint8Array([1, 2, 3]))
    kvData.clear()
    const res = await put(env, "note", new Uint8Array([4, 5, 6]))
    expect(res.status).toBe(201)
    expect(kvData.size).toBe(1)
  })

  it("объект другого размера перезаписывается, а не подтверждается", async () => {
    const env = makeEnv()
    await put(env, "note", new Uint8Array([1, 2, 3]))
    expect((await put(env, "note", new Uint8Array([1, 2]))).status).toBe(201)
    expect(objects.get(ID_A).encrypted_size).toBe(2)
  })

  it("чужой kind — 409", async () => {
    const env = makeEnv()
    await put(env, "note", new Uint8Array([1, 2, 3]))
    expect((await put(env, "attachment", new Uint8Array([1, 2, 3]))).status).toBe(409)
  })
})

describe("1.0.6: kind=header не перезаписывает чужие объекты", () => {
  const putId = (env, id, kind, body, extra = {}) => worker.fetch(
    new Request("https://muninn.test/api/v1/objects/" + id, {
      method: "PUT",
      headers: authHeaders({ "X-Muninn-Kind": kind, ...extra }),
      body
    }), env)

  it("PUT заметки с kind=header — 400, содержимое цело", async () => {
    const env = makeEnv()
    expect((await putId(env, ID_A, "note",
      new Uint8Array([1, 2, 3]))).status).toBe(201)
    const attack = await putId(env, ID_A, "header",
      new Uint8Array([9, 9, 9]))
    expect(attack.status).toBe(400)
    expect((await attack.json()).code).toBe("INVALID_OBJECT")
    const getResp = await worker.fetch(
      new Request("https://muninn.test/api/v1/objects/" + ID_A, {
        method: "GET", headers: authHeaders()
      }), env)
    expect([...new Uint8Array(await getResp.arrayBuffer())])
      .toEqual([1, 2, 3])
  })

  it("PUT header с чужим kind — 400; легитимный header — 201", async () => {
    const env = makeEnv()
    expect((await putId(env, "header", "note",
      new Uint8Array([1]))).status).toBe(400)
    expect((await putId(env, "header", "header",
      new TextEncoder().encode(JSON.stringify({ format: "muninn-v1",
        vaultId: "11111111-1111-4111-8111-111111111111",
        passwordBox: { iv: "AAAAAAAAAAAAAAAA", cipher: "x" },
        recoveryBox: { iv: "AAAAAAAAAAAAAAAA", cipher: "x" },
        dataBox: { iv: "AAAAAAAAAAAAAAAA", cipher: "x" } })))).status)
      .toBe(201)
  })

  it("смена kind существующего объекта без dedup — 409", async () => {
    const env = makeEnv()
    await putId(env, ID_A, "note", new Uint8Array([1, 2, 3]))
    const res = await putId(env, ID_A, "attachment",
      new Uint8Array([1, 2, 3]))
    expect(res.status).toBe(409)
    expect(objects.get(ID_A).kind).toBe("note")
  })
})
