import { describe, expect, it } from "vitest"
import { createVault, encryptVault, headerMatchesKey, rekeyEnvelope } from "./crypto"
import { wrapsDiffer } from "./wraps"

// 1.0.19 (G): потерянный ответ смены пароля. Серверный заголовок
// отличается байтами (dataBox перешифрован со случайным IV), но
// обёртки те же и ключ подходит — именно так клиент теперь
// распознаёт состоявшуюся смену и возвращает recovery-фразу.
describe("1.0.19 G: rekey lost-response recognition", () => {
  it("same wraps + matching key despite different dataBox bytes", async () => {
    const { session } = await createVault("correct horse battery staple")
    const { envelope: next, recovery } = await rekeyEnvelope(
      session.envelope,
      "correct horse battery staple",
      "new correct horse battery",
      true
    )
    expect(recovery).toBeTruthy()
    // Имитация серверной записи: dataBox перешифрован.
    const resealed = await encryptVault(
      { ...session, envelope: next },
      session.vault
    )
    const onServer = resealed.envelope
    expect(JSON.stringify(onServer)).not.toBe(JSON.stringify(next))
    expect(wrapsDiffer(onServer, next)).toBe(false)
    expect(await headerMatchesKey(onServer, session.key)).toBe(true)
    // Чужие обёртки распознаются как чужие.
    expect(wrapsDiffer(session.envelope, next)).toBe(true)
  })
})
