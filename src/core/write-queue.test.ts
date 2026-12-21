import { expect, it } from "vitest"
import { createWriteQueue } from "./write-queue"

it("не теряет действие, пришедшее во время записи, и переживает ошибку", async () => {
  const log: string[] = []
  const busy: boolean[] = []
  const run = createWriteQueue(b => busy.push(b))
  const a = run(async () => { await new Promise(r => setTimeout(r, 10)); log.push("A"); throw new Error("x") })
  const b = run(async () => { log.push("B") })
  await expect(a).rejects.toThrow("x")
  await b
  expect(log).toEqual(["A", "B"])
  expect(busy).toEqual([true, false])
})
