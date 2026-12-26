// Честный статус зеркала: реестр сервера сверяется со списком файлов,
// который вернуло само зеркало. Сравниваются наличие и размер;
// содержимое (SHA-256) проверяется только у копируемых объектов.
import {
  copyToMirror, getMirrorListPage, getMirrorRegistry
} from "./cloud-client"
import { logDiag } from "./diag-log"

export const MIRROR_COPY_BATCH = 6
const FULL_KEY = "muninn.mirror-full"
// Столько подряд пачек без единого успеха — дальше не долбим зеркало.
const DEAD_BATCHES = 3

export interface MirrorObject { id: string; kind: string; size: number }

export interface MirrorCopyResult {
  enabled: boolean
  copied: number
  present: number
  failed: number
  errors: { id: string; message: string }[]
}

export interface MirrorStatus {
  checkedAt: number
  total: number
  inMirror: number
  missing: MirrorObject[]
  sizeMismatch: MirrorObject[]
  extra: { id: string; size: number }[]
  hasHeader: boolean
}

export interface MirrorApi {
  registry: typeof getMirrorRegistry
  list: typeof getMirrorListPage
  copy: typeof copyToMirror
}

const serverApi = (): MirrorApi => ({
  registry: getMirrorRegistry,
  list: getMirrorListPage,
  copy: copyToMirror
})

function textOf(node: Element, name: string): string | null {
  return node.getElementsByTagNameNS("*", name)[0]?.textContent ?? null
}

function baseName(path: string): string {
  const name = path.replace(/\/+$/, "").split("/").pop() || ""
  try { return decodeURIComponent(name) } catch { return name }
}

export function parseMirrorList(
  provider: string, xml: string
): { files: [string, number][]; next: string | null } {
  const doc = new DOMParser().parseFromString(xml, "application/xml")
  const root = doc.documentElement?.localName
  const expected = provider === "s3" ? "ListBucketResult" : "multistatus"
  // Обрезанный или чужой ответ нельзя принять за пустое зеркало.
  if (root !== expected || doc.getElementsByTagName("parsererror").length) {
    throw new Error("Зеркало вернуло непонятный список файлов.")
  }
  const files: [string, number][] = []
  if (provider === "s3") {
    for (const item of doc.getElementsByTagNameNS("*", "Contents")) {
      files.push([baseName(textOf(item, "Key") ?? ""),
        Number(textOf(item, "Size") ?? -1)])
    }
    return { files, next: textOf(doc.documentElement, "NextContinuationToken") }
  }
  for (const item of doc.getElementsByTagNameNS("*", "response")) {
    if (item.getElementsByTagNameNS("*", "collection").length) continue
    const size = textOf(item, "getcontentlength")
    files.push([baseName(textOf(item, "href") ?? ""),
      size === null || size === "" ? -1 : Number(size)])
  }
  return { files, next: null }
}

export function compareMirror(
  registry: MirrorObject[], files: Map<string, number>
): MirrorStatus {
  const missing: MirrorObject[] = []
  const sizeMismatch: MirrorObject[] = []
  const known = new Set<string>()
  let inMirror = 0
  for (const object of registry) {
    known.add(object.id)
    const size = files.get(object.id)
    if (size === undefined) missing.push(object)
    // Размер заголовка в реестре после смены пароля может быть старым.
    else if (object.id !== "header" && size !== object.size) {
      sizeMismatch.push(object)
    } else inMirror++
  }
  const extra = [...files]
    .filter(([id]) => !known.has(id))
    .map(([id, size]) => ({ id, size }))
  return {
    checkedAt: Date.now(), total: registry.length, inMirror,
    missing, sizeMismatch, extra, hasHeader: known.has("header")
  }
}

export function lagOf(status: MirrorStatus): number {
  return status.missing.length + status.sizeMismatch.length
}

export function lastFullMirror(): { at: number; total: number } | null {
  try {
    const value = JSON.parse(localStorage.getItem(FULL_KEY) || "null")
    return typeof value?.at === "number" ? value : null
  } catch { return null }
}

export function describeStatus(status: MirrorStatus): string {
  return `в зеркале ${status.inMirror} из ${status.total}, ` +
    `нет в зеркале ${status.missing.length}, ` +
    `размер не совпал ${status.sizeMismatch.length}, ` +
    `лишних ${status.extra.length}`
}

export async function checkMirror(
  onProgress: (text: string) => void = () => {},
  api: MirrorApi = serverApi()
): Promise<MirrorStatus> {
  logDiag("info", "Зеркало: проверка начата")
  try {
    // Сначала список, потом реестр: только что сохранённый объект
    // покажется отстающим, а не потерянным из виду.
    const files = new Map<string, number>()
    let token: string | null = null
    do {
      onProgress(`Получаю список зеркала… ${files.size}`)
      const page: { provider: string; xml: string } = await api.list(token)
      const parsed = parseMirrorList(page.provider, page.xml)
      for (const [id, size] of parsed.files) files.set(id, size)
      token = parsed.next
    } while (token)

    const registry: MirrorObject[] = []
    let after: string | null = null
    do {
      onProgress(`Читаю реестр… ${registry.length}`)
      const page: { rows: MirrorObject[]; next: string | null } =
        await api.registry(after)
      registry.push(...page.rows)
      after = page.next
    } while (after)

    const status = compareMirror(registry, files)
    logDiag("info", "Зеркало: проверка окончена — " + describeStatus(status))
    if (!lagOf(status)) {
      try {
        localStorage.setItem(FULL_KEY, JSON.stringify(
          { at: status.checkedAt, total: status.total }))
      } catch { /* дата — только удобство */ }
    }
    return status
  } catch (error) {
    logDiag("error", "Зеркало: проверка прервана — " +
      (error as Error).message)
    throw error
  }
}

export interface CatchUpReport {
  done: number
  total: number
  copied: number
  present: number
  failed: number
  perMinute: number
  firstError: string
  stopped: boolean
}

export async function catchUpMirror(
  status: MirrorStatus,
  onProgress: (report: CatchUpReport) => void = () => {},
  api: MirrorApi = serverApi()
): Promise<CatchUpReport> {
  const queue: { id: string; replace?: boolean }[] = [
    ...status.missing
      .filter(object => object.id !== "header")
      .map(object => ({ id: object.id })),
    ...status.sizeMismatch.map(object => ({ id: object.id, replace: true }))
  ]
  // Заголовок переписывается всегда: по размеру не понять, старый ли он.
  if (status.hasHeader) queue.unshift({ id: "header", replace: true })

  const report: CatchUpReport = {
    done: 0, total: queue.length, copied: 0, present: 0, failed: 0,
    perMinute: 0, firstError: "", stopped: false
  }
  const started = Date.now()
  let dead = 0, logged = 0
  logDiag("info", `Зеркало: догон начат, объектов ${report.total}`)

  for (let i = 0; i < queue.length; i += MIRROR_COPY_BATCH) {
    const batch = queue.slice(i, i + MIRROR_COPY_BATCH)
    let ok = 0
    try {
      const part = await api.copy(batch)
      if (!part.enabled) throw new Error("Зеркало не подключено.")
      report.copied += part.copied
      report.present += part.present
      report.failed += part.failed
      ok = part.copied + part.present
      report.firstError ||= part.errors[0]?.message ?? ""
    } catch (error) {
      report.failed += batch.length
      report.firstError ||= (error as Error).message
    }
    report.done += batch.length
    report.perMinute = Math.round(
      report.copied / Math.max(Date.now() - started, 1000) * 60000)
    onProgress({ ...report })
    if (report.done - logged >= 60) {
      logged = report.done
      logDiag("info", `Зеркало: ${report.done} / ${report.total}, ` +
        `${report.perMinute} объектов/мин`)
    }
    dead = ok ? 0 : dead + 1
    if (dead >= DEAD_BATCHES) { report.stopped = true; break }
  }

  logDiag(report.failed ? "error" : "info",
    `Зеркало: догон ${report.stopped ? "остановлен" : "окончен"} — ` +
    `${report.done} / ${report.total}, скопировано ${report.copied}, ` +
    `уже было ${report.present}, не удалось ${report.failed}, ` +
    `${report.perMinute} объектов/мин` +
    (report.firstError ? `. Первая ошибка: ${report.firstError}` : ""))
  return report
}
