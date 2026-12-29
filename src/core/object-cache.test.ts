import "fake-indexeddb/auto"
import { describe, expect, it } from "vitest"
import {
  decryptCachedBlob,
  deleteCachedObject,
  getCachedObject,
  pruneObjectCache,
  putCachedObject
} from "./object-cache"

describe("encrypted v2 object cache", () => {
  it("stores, reads, deletes, and prunes immutable ciphertext blobs", async () => {
    const a = new Uint8Array([1, 2, 3, 4])
    const b = new Uint8Array([5, 6, 7, 8])

    await putCachedObject("obj-a", a)
    await putCachedObject("obj-b", b)

    expect(Array.from((await getCachedObject("obj-a"))!)).toEqual([1, 2, 3, 4])
    expect(Array.from((await getCachedObject("obj-b"))!)).toEqual([5, 6, 7, 8])

    await pruneObjectCache(new Set(["obj-a"]))
    expect(await getCachedObject("obj-a")).not.toBeNull()
    expect(await getCachedObject("obj-b")).toBeNull()

    await deleteCachedObject("obj-a")
    expect(await getCachedObject("obj-a")).toBeNull()
  })
})

describe("пакет C: битое вложение в кэше перечитывается из сети", () => {
  it("расшифровка кэша упала — кэш сброшен, второй fetch даёт свежие байты", async () => {
    await putCachedObject("att-1", new Uint8Array([9, 9, 9]))
    let fetches = 0
    // Как getObject: сначала кэш, после сброса — сеть.
    const fetchBytes = async () => {
      fetches++
      return (await getCachedObject("att-1")) ??
        new Uint8Array([1, 2, 3])
    }
    const plain = await decryptCachedBlob("att-1", fetchBytes,
      async bytes => {
        if (bytes[0] === 9) throw new Error("corrupt")
        return bytes
      })
    expect(Array.from(plain)).toEqual([1, 2, 3])
    expect(fetches).toBe(2)
    expect(await getCachedObject("att-1")).toBeNull()
  })

  it("свежие байты тоже битые — ошибка пробрасывается, повторов нет", async () => {
    let fetches = 0
    await expect(decryptCachedBlob("att-2",
      async () => { fetches++; return new Uint8Array([9]) },
      async () => { throw new Error("corrupt") }))
      .rejects.toThrow("corrupt")
    expect(fetches).toBe(2)
  })

  it("сбой загрузки не маскируется повтором", async () => {
    let fetches = 0
    await expect(decryptCachedBlob("att-3",
      async () => { fetches++; throw new Error("offline") },
      async bytes => bytes))
      .rejects.toThrow("offline")
    expect(fetches).toBe(1)
  })
})
