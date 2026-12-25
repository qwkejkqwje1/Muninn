import { expect, it } from "vitest"
import pkg from "../../package.json"
import lock from "../../package-lock.json"
import { APP_VERSION } from "./version"

it("версия одна в коде, package.json и lock", () => {
  expect([pkg.version, lock.version, lock.packages[""].version])
    .toEqual([APP_VERSION, APP_VERSION, APP_VERSION])
})
