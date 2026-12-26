// @vitest-environment jsdom
import { describe, expect, it } from "vitest"
import {
  catchUpMirror, checkMirror, compareMirror, lagOf, parseMirrorList,
  type MirrorApi
} from "./mirror"

const dav = (files: Map<string, number>) =>
  '<d:multistatus xmlns:d="DAV:"><d:response>' +
  "<d:href>/dav/muninn/objects/</d:href><d:propstat><d:prop><d:resourcetype>" +
  "<d:collection/></d:resourcetype></d:prop></d:propstat></d:response>" +
  [...files].map(([id, size]) =>
    `<d:response><d:href>/dav/muninn/objects/${id}</d:href><d:propstat>` +
    `<d:prop><d:getcontentlength>${size}</d:getcontentlength></d:prop>` +
    "</d:propstat></d:response>").join("") + "</d:multistatus>"

describe("зеркало", () => {
  it("считает отставание по причинам", () => {
    const status = compareMirror(
      [{ id: "a", kind: "note", size: 1 }, { id: "b", kind: "note", size: 2 },
        { id: "c", kind: "note", size: 3 }],
      new Map([["a", 1], ["b", 9], ["z", 4]]))
    expect(status.missing.map(o => o.id)).toEqual(["c"])
    expect(status.sizeMismatch.map(o => o.id)).toEqual(["b"])
    expect(status.extra.map(o => o.id)).toEqual(["z"])
  })

  it("чужой ответ не принимается за пустое зеркало", () => {
    expect(() => parseMirrorList("webdav", "<html/>")).toThrow()
  })

  it("догон закрывает отставание до нуля пачками не больше 6", async () => {
    const rows = Array.from({ length: 20 },
      (_, i) => ({ id: "o" + i, kind: "note", size: 5 }))
    const files = new Map<string, number>()
    const batches: number[] = []
    const api: MirrorApi = {
      list: async () => ({ provider: "webdav", xml: dav(files) }),
      registry: async () => ({ rows, next: null }),
      copy: async items => {
        batches.push(items.length)
        for (const item of items) files.set(item.id, 5)
        return {
          enabled: true, copied: items.length, present: 0,
          failed: 0, errors: []
        }
      }
    }
    await catchUpMirror(await checkMirror(undefined, api), undefined, api)
    expect(lagOf(await checkMirror(undefined, api))).toBe(0)
    expect(Math.max(...batches)).toBe(6)
  })
})
