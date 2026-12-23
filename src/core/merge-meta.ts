// Трёхстороннее слияние настроек хранилища: что здесь не меняли,
// берётся с другого устройства.
import type { Vault } from "./models"

type Meta = Pick<Vault, "searches" | "sectionPrefs" | "widgetKey">

const equal = (a: unknown, b: unknown) =>
  JSON.stringify(a ?? null) === JSON.stringify(b ?? null)

const pick = <T>(base: T, local: T, remote: T): T =>
  equal(local, base) ? remote : local

export const metaOf = (v: Meta): Meta => structuredClone({
  searches: v.searches, sectionPrefs: v.sectionPrefs, widgetKey: v.widgetKey
})

export function mergeMeta(base: Meta | undefined, local: Meta, remote: Meta): Meta {
  const was = local.searches ?? [], now = remote.searches ?? []
  const old = base?.searches ?? []
  // Без предка ничего не удаляем: объединяем.
  const searches = [...new Set([...was, ...now])]
    .filter(s => !old.includes(s) || (was.includes(s) && now.includes(s)))
    .slice(0, 30)

  const prefs = (m?: Meta) => m?.sectionPrefs ?? {}
  const icons: Record<string, string> = {}
  for (const key of new Set([
    ...Object.keys(prefs(local).icons ?? {}),
    ...Object.keys(prefs(remote).icons ?? {})
  ])) {
    const value = pick(prefs(base).icons?.[key],
      prefs(local).icons?.[key], prefs(remote).icons?.[key])
    if (value !== undefined) icons[key] = value
  }
  const order = pick(prefs(base).order, prefs(local).order, prefs(remote).order)
  const sort = pick(prefs(base).sort, prefs(local).sort, prefs(remote).sort)

  return {
    searches: searches.length ? searches : undefined,
    sectionPrefs: local.sectionPrefs || remote.sectionPrefs
      ? { ...(order ? { order } : {}), ...(sort ? { sort } : {}), icons }
      : undefined,
    widgetKey: pick(base?.widgetKey,
      local.widgetKey, remote.widgetKey) ?? (base ? undefined : remote.widgetKey)
  }
}
