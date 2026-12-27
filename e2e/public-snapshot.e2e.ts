import { expect, test } from "@playwright/test"

// Публичная ссылка у получателя: чистый браузер без ключа сервера
// и доверенного устройства открывает снимок. Аудит 1.0.0 нашёл,
// что маршрут стоял внутри CloudAccess/SingleTabGate и получатель
// видел экран «Ключ доступа к серверу».
test("чистый браузер открывает публичный снимок без ключа сервера",
  async ({ page }) => {
    const id = "AbCdEfGhIjKlMnOpQrStUv"
    const keyBytes = crypto.getRandomValues(new Uint8Array(32))
    const b64url = (bytes: Uint8Array) => btoa(
      String.fromCharCode(...bytes))
      .replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")
    const keyText = b64url(keyBytes)
    const key = await crypto.subtle.importKey(
      "raw", keyBytes, "AES-GCM", false, ["encrypt"])
    const iv = crypto.getRandomValues(new Uint8Array(12))
    const plain = new TextEncoder().encode(JSON.stringify({
      v: 1,
      title: "Снимок для получателя",
      body: "Текст публичной заметки.",
      createdAt: Date.now(),
      images: []
    }))
    const cipher = new Uint8Array(await crypto.subtle.encrypt(
      {
        name: "AES-GCM",
        iv,
        additionalData: new TextEncoder().encode(
          "muninn-public-v1:" + id)
      },
      key,
      plain
    ))
    const packed = new Uint8Array(iv.length + cipher.length)
    packed.set(iv)
    packed.set(cipher, iv.length)
    const payload = b64url(packed)

    let apiHits = 0
    await page.route("**/api/v1/public/" + id, async route => {
      apiHits++
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          ok: true,
          payload,
          createdAt: Date.now(),
          expiresAt: Date.now() + 86_400_000
        })
      })
    })

    await page.goto("/?public=" + id + "#" + keyText)
    await expect(
      page.getByRole("heading", { name: "Снимок для получателя" })
    ).toBeVisible()
    await expect(page.getByText("Текст публичной заметки."))
      .toBeVisible()
    await expect(page.getByPlaceholder("Ключ доступа к серверу"))
      .toHaveCount(0)
    expect(apiHits).toBeGreaterThan(0)
    // 1.0.3: публичный маршрут регистрирует service worker и
    // проверяет обновление, иначе старый precache отдаёт древнюю
    // оболочку вместо снимка.
    const hasRegistration = await page.evaluate(async () => {
      if (!("serviceWorker" in navigator)) return false
      const registration = await navigator.serviceWorker.getRegistration()
      return Boolean(registration)
    })
    expect(hasRegistration).toBe(true)
  })
