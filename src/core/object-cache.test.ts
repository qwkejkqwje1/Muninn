import "fake-indexeddb/auto"
import { describe, expect, it } from "vitest"
import {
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
