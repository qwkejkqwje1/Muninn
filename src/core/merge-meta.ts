// Трёхстороннее слияние настроек хранилища: что здесь не меняли,
// берётся с другого устройства.
import type { Vault } from "./models"
import { mergeFolderMeta } from "./organization/folder-ops"

type Meta = Pick<Vault,
  "searches" | "sectionPrefs" | "widgetKey" | "inboxKey"> & {
  folders?: Vault["folders"]
}

const equal = (a: unknown, b: unknown) =>
  JSON.stringify(a ?? null) === JSON.stringify(b ?? null)

const pick = <T>(base: T, local: T, remote: T): T =>
  equal(local, base) ? remote : local

export const metaOf = (v: Meta): Meta => structuredClone({
  searches: v.searches, sectionPrefs: v.sectionPrefs, widgetKey: v.widgetKey,
  inboxKey: v.inboxKey, folders: v.folders ?? []
})

// Запись словаря (значки, ярлыки разделов, цвета): по ключам,
// удаление на одной стороне не воскресает от другой.
function mergeRecord(
  base: Record<string, string> | undefined,
  local: Record<string, string> | undefined,
  remote: Record<string, string> | undefined
): Record<string, string> {
  const out: Record<string, string> = {}
  for (const key of new Set([
    ...Object.keys(local ?? {}),
    ...Object.keys(remote ?? {})
  ])) {
    const value = pick(base?.[key], local?.[key], remote?.[key])
    if (value !== undefined) out[key] = value
  }
  return out
}

// Список-множество (поиски, пустые разделы): без предка ничего
// не удаляем, объединяем.
function mergeSet(
  base: string[] | undefined,
  local: string[] | undefined,
  remote: string[] | undefined,
  limit: number
): string[] {
  const was = local ?? [], now = remote ?? [], old = base ?? []
  return [...new Set([...was, ...now])]
    .filter(s => !old.includes(s) || (was.includes(s) && now.includes(s)))
    .slice(0, limit)
}

export function mergeMeta(base: Meta | undefined, local: Meta, remote: Meta): Meta {
  const searches = mergeSet(base?.searches, local.searches, remote.searches, 30)

  const prefs = (m?: Meta) => m?.sectionPrefs ?? {}
  const icons = mergeRecord(prefs(base).icons, prefs(local).icons, prefs(remote).icons)
  // 1.0.12: пустые разделы, ярлыки внутри папок, цвета разделов.
  const empty = mergeSet(prefs(base).empty, prefs(local).empty, prefs(remote).empty, 3000)
  const parents = mergeRecord(
    prefs(base).parents, prefs(local).parents, prefs(remote).parents)
  const colors = mergeRecord(
    prefs(base).colors, prefs(local).colors, prefs(remote).colors)
  const order = pick(prefs(base).order, prefs(local).order, prefs(remote).order)
  const sort = pick(prefs(base).sort, prefs(local).sort, prefs(remote).sort)

  return {
    folders: mergeFolderMeta(
      base?.folders, local.folders ?? [], remote.folders ?? []),
    searches: searches.length ? searches : undefined,
    sectionPrefs: local.sectionPrefs || remote.sectionPrefs
      ? {
          ...(order ? { order } : {}),
          ...(sort ? { sort } : {}),
          icons,
          ...(empty.length ? { empty } : {}),
          ...(Object.keys(parents).length ? { parents } : {}),
          ...(Object.keys(colors).length ? { colors } : {})
        }
      : undefined,
    inboxKey: pick(base?.inboxKey,
      local.inboxKey, remote.inboxKey) ?? (base ? undefined : remote.inboxKey),
    widgetKey: pick(base?.widgetKey,
      local.widgetKey, remote.widgetKey) ?? (base ? undefined : remote.widgetKey)
  }
}
