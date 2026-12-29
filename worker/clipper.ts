import type { Env } from "./env.js"

// GET — клипперу: зашифрованный список папок и число ждущих записей.
// PUT — только приложению с полным доступом (отсекается в index.ts).
export async function clipperTargets(request: Request, env: Env): Promise<Response> {
  const reply = (data: unknown, status = 200) => new Response(JSON.stringify(data), {
    status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" }
  })
  if (request.method === "PUT") {
    const payload = await request.text()
    if (payload.length > 500_000) return reply({ ok: false }, 413)
    await env.DB.prepare(
      "INSERT INTO clipper_targets (id, payload) VALUES (1, ?) " +
      "ON CONFLICT(id) DO UPDATE SET payload = excluded.payload"
    ).bind(payload).run()
    return reply({ ok: true })
  }
  const row = await env.DB.prepare("SELECT payload FROM clipper_targets WHERE id = 1")
    .first<{ payload: string }>()
  const count = await env.DB.prepare("SELECT COUNT(*) AS n FROM inbox_items")
    .first<{ n: number }>()
  return reply({ ok: true, payload: row?.payload ?? "", pending: Number(count?.n ?? 0) })
}
