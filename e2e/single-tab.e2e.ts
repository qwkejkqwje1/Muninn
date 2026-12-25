import { expect, test } from "@playwright/test"

// Одна активная вкладка: вторая ждёт на заглушке SingleTabGate и
// открывается сама после закрытия первой. Две страницы одного
// контекста делят origin, поэтому navigator.locks у них общий.
test("вторая вкладка ждёт и открывается после закрытия первой", async ({ context }) => {
  const first = await context.newPage()
  await first.goto("/")
  await expect(first.getByRole("heading", { name: "Muninn" }))
    .toBeVisible()

  const second = await context.newPage()
  await second.goto("/")
  await expect(second.getByRole("status"))
    .toContainText("Muninn уже открыт в другой вкладке")
  // Приложение во второй вкладке не смонтировано.
  await expect(second.getByRole("heading", { name: "Muninn" }))
    .toHaveCount(0)

  await first.close()
  await expect(second.getByRole("heading", { name: "Muninn" }))
    .toBeVisible()
  await expect(second.getByRole("status")).toHaveCount(0)
})
