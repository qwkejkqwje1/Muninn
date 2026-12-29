import { useState, useRef, useMemo } from "react"
import { confirmDialog } from "../components/ConfirmDialog"
import type { FolderDialogState } from "../components/organization/FolderDialog"
import type { SectionDialogState } from "../components/organization/SectionDialog"
import {
  addSectionToFolder, conversionTarget, convertFolderToSection,
  createSection, deleteEmptySection, removeSectionFromFolder,
  renameSection, restoreConversion,
  snapshotConversion, snapshotSectionRename
} from "../core/organization/sections"
import { type Vault, type Note, newNote } from "../core/models"
import { moveFolderInto } from "../core/organization/folder-ops"
import { useNoteSelection, updateSelectedNotes } from "../core/organization/selection"
import { normalizeTag, isValidTag } from "../core/organization/tags"
import { placeForView } from "../core/navigation"
import { patchNoteById } from "../core/patch-note"
import { rebaseDraft } from "../core/reconcile"
import {
  findDaily, dailyName, dailyTemplate, fillTemplate, DAILY_FOLDER,
  TEMPLATES_FOLDER
} from "../core/templates"
import { useVaultStore } from "./sync/use-vault-store"
import { useEditorTabs } from "./use-editor-tabs"
import { useLayout } from "./use-layout"
import { useNavigation } from "./use-navigation"
import { useNotesIndex } from "./use-notes-index"
import { usePreferences } from "./use-preferences"
import { useToast } from "./use-toast"

// Всё, что пользователь делает с заметками и папками.
type Deps =
  Pick<ReturnType<typeof useNotesIndex>,
    "notesById" | "active"> &
  Pick<ReturnType<typeof useToast>,
    "setToast"> &
  Pick<ReturnType<typeof useVaultStore>,
    "sessionRef" | "run" | "change" | "setError" | "put" | "busy" | "vault" | "commit" | "removedIdsRef"> &
  Pick<ReturnType<typeof useNavigation>,
    "folder" | "setFolder"> &
  Pick<ReturnType<typeof useEditorTabs>,
    "editor" | "closeEditor" | "openEditor"> &
  Pick<ReturnType<typeof useLayout>,
    "setDrawer"> &
  Pick<ReturnType<typeof usePreferences>,
    "dailyFormat">

export function useNoteActions({
  notesById, setToast, sessionRef, run, change, commit, removedIdsRef, folder, setFolder, editor,
  setError, put, busy, closeEditor, setDrawer, openEditor, vault,
  dailyFormat, active
}: Deps) {
  const [templateMenu, setTemplateMenu] = useState(false)

  const bulk = useNoteSelection()
  const [selectMode, setSelectMode] = useState(false)
  const [folderDialog, setFolderDialog] =
    useState<FolderDialogState | null>(null)
  const [sectionDialog, setSectionDialog] =
    useState<SectionDialogState | null>(null)

  const [colorMenuId, setColorMenuId] = useState<string | null>(null)

  const [bulkTag, setBulkTag] = useState("")

  function assignNoteToSection(noteId: string, sectionPath: string) {
    const target = notesById.get(noteId)
    if (!target) return
    const clean = sectionPath.replace(/^#+/, "").trim()
    if (!clean) return
    patch(target, cur => ({
      tags: [...new Set([...cur.tags, clean])].slice(0, 100)
    }))
    setToast({ text: `Добавлено в раздел «${clean}»`, note: target })
  }

  // Операция над папками: сначала пробный прогон на текущем
  // хранилище (понятная ошибка прямо в диалоге), затем одно
  // атомарное сохранение.
  function folderOp(op: (v: Vault) => Vault) {
    op(sessionRef.current.vault)
    run(change(op))
  }

  // Выбранная папка переехала вместе с содержимым.
  function followFolder(from: string, to: string) {
    if (folder === from || folder.startsWith(from + "/")) {
      setFolder(to + folder.slice(from.length))
    }
  }

  // Версия заметки, которую видел открытый редактор.
  const editorBaseRef = useRef<Note | null>(null)
  if (editorBaseRef.current?.id !== editor?.id) {
    editorBaseRef.current = editor
  }

  function applyDraft(notes: Note[], draft: Note): Note[] {
    const base = editorBaseRef.current
    const { note, copy } = rebaseDraft(
      base?.id === draft.id ? base : undefined,
      draft,
      notes.find(x => x.id === draft.id),
      new Date().toLocaleDateString("ru-RU"))
    const next = notes.some(x => x.id === note.id)
      ? notes.map(x => x.id === note.id ? note : x)
      : [note, ...notes]
    return copy ? [copy, ...next] : next
  }

  async function putNow(n: Note) {
    if (removedIdsRef.current.has(n.id)) {
      // Отклоняем, а не резолвимся: редактор по ошибке покажет
      // «Ошибка сохранения», а не «Сохранено» рядом с баннером.
      const message = "Заметка удалена навсегда: эта правка не сохранена."
      setError(message)
      throw new Error(message)
    }
    const { stored, synced } = commit(v => {
      const notes = applyDraft(v.notes, n)
      if (editorBaseRef.current?.id === n.id) editorBaseRef.current = n
      return { ...v, notes }
    })
    run(synced)
    await stored
  }

  // Переименование и обновление [[ссылок]] одним атомарным изменением.
  async function renameNow(n: Note, renamed: { id: string; body: string }[]) {
    if (removedIdsRef.current.has(n.id)) {
      // Отклоняем, а не резолвимся: редактор по ошибке покажет
      // «Ошибка сохранения», а не «Сохранено» рядом с баннером.
      const message = "Заметка удалена навсегда: эта правка не сохранена."
      setError(message)
      throw new Error(message)
    }
    const bodies = new Map(renamed.map(item => [item.id, item.body]))
    const { stored, synced } = commit(v => ({
      ...v,
      notes: applyDraft(v.notes, n).map(x => {
        const body = bodies.get(x.id)
        return body === undefined
          ? x
          : { ...x, body, updated: Date.now() }
      })
    }))
    if (editorBaseRef.current?.id === n.id) editorBaseRef.current = n
    run(synced)
    await stored
  }

  function moveToFolder(ids: string[], target: string) {
    // Тянем выбранную заметку: переезжает всё выделение.
    const all = new Set(ids.some(id => bulk.selected.has(id)) ? [...bulk.selected] : ids)
    run(change(v => ({
      ...v,
      notes: v.notes.map(n => all.has(n.id)
        ? { ...n, folder: target, updated: Date.now() } : n)
    })))
    setToast({ text: `Перемещено в «${target}»: ${all.size}` })
  }

  // 1.0.12: превращение папки в раздел одной атомарной правкой,
  // с отменой из тоста на время сессии.
  function openConvertFolder(path: string, intoSection?: string) {
    setFolderDialog({ mode: "convert", path, intoSection })
  }

  function convertFolder(path: string, intoSection?: string) {
    const snapshot = snapshotConversion(sessionRef.current.vault, path)
    const target = conversionTarget(path, intoSection)
    const wasFolder = folder
    folderOp(v => convertFolderToSection(v, path, intoSection))
    followFolder(path, target)
    setToast({
      text: `Папка «${path}» теперь раздел «${target}»`,
      undo: () => {
        run(change(v => restoreConversion(v, snapshot)))
        if (wasFolder === path || wasFolder.startsWith(path + "/"))
          setFolder(wasFolder)
      }
    })
  }

  function createSectionByName(name: string) {
    folderOp(v => createSection(v, name))
    setToast({ text: `Раздел «${name.trim()}» создан` })
  }

  function addShortcut(section: string, targetFolder: string) {
    try {
      folderOp(v => addSectionToFolder(v, section, targetFolder))
      setToast({
        text: `Раздел «${section}» добавлен в папку «${targetFolder}»`
      })
    } catch (e) {
      setError(e instanceof Error ? e.message : "Не удалось добавить раздел.")
    }
  }

  function removeShortcut(section: string) {
    folderOp(v => removeSectionFromFolder(v, section))
    setToast({ text: `Ярлык раздела «${section}» убран из папки` })
  }

  // 1.0.13: переименование/перенос раздела в корень одной
  // правкой, с отменой из тоста на время сессии.
  function renameSectionByPath(section: string, target: string) {
    const snapshot = snapshotSectionRename(
      sessionRef.current.vault, section)
    const wasFolder = folder
    folderOp(v => renameSection(v, section, target))
    followFolder(section, target.trim())
    setToast({
      text: `Раздел «${section}» теперь «${target.trim()}»`,
      undo: () => {
        run(change(v => restoreConversion(v, snapshot)))
        if (wasFolder === section ||
            wasFolder.startsWith(section + "/"))
          setFolder(wasFolder)
      }
    })
  }

  function deleteEmptySectionByName(section: string) {
    folderOp(v => deleteEmptySection(v, section))
    // Открытый вид удалённого раздела (или его подраздела)
    // сбрасываем на все заметки.
    const view = folder.toLowerCase(), gone = section.toLowerCase()
    if (view === gone || view.startsWith(gone + "/")) setFolder("")
    setToast({ text: `Пустой раздел «${section}» удалён` })
  }

  function dropFolder(path: string, parent: string) {
    const target = parent + "/" + path.split("/").pop()!
    try {
      folderOp(v => moveFolderInto(v, path, parent))
      followFolder(path, target)
    } catch (e) {
      setError(e instanceof Error ? e.message : "Не удалось переместить папку.")
    }
  }

  // 1.0.15: трансформ по id поверх текущего vault. Устаревший
  // снимок n даёт только id: чужие правки после pull не
  // затираются, удалённая навсегда заметка не воскресает.
  function patch(
    n: Note,
    update: Partial<Note> | ((current: Note) => Partial<Note>)
  ) {
    if (!sessionRef.current.vault.notes.some(x => x.id === n.id)) {
      setError("Заметка удалена на другом устройстве: " +
        "это действие не применено.")
      return
    }
    run(change(v => ({
      ...v,
      notes: patchNoteById(v.notes, n.id, update)
    })))
  }

  // Массовые действия: одна операция сохранения на все выбранные
  // заметки, а не отдельная загрузка на каждую (план 0.1.5, §15).
  function bulkApply(update: (n: Note) => Partial<Note>) {
    if (!bulk.count || busy) return
    const ids = bulk.selected
    run((async () => {
      await change(v => ({
        ...v,
        notes: updateSelectedNotes(v.notes, ids, n => ({
          ...n,
          ...update(n),
          updated: Date.now()
        }))
      }))
      bulk.clear()
      setSelectMode(false)
      setBulkTag("")
    })())
  }

  async function bulkDeleteForever() {
    if (!bulk.count || busy) return
    if (!(await confirmDialog({
      title: "Удалить безвозвратно",
      message: `Удалить безвозвратно выбранные заметки (${bulk.count})? Восстановить их будет нельзя.`,
      confirmLabel: "Удалить навсегда",
      danger: true
    }))) return
    const ids = bulk.selected
    run((async () => {
      await change(v => ({
        ...v,
        notes: v.notes.filter(n => !ids.has(n.id))
      }))
      bulk.clear()
      setSelectMode(false)
    })())
  }

  function bulkAddTag() {
    const tag = normalizeTag(bulkTag)
    if (!isValidTag(tag)) {
      setError("Недопустимый тег. Пример: работа/проекты")
      return
    }
    bulkApply(n => ({
      tags: [...new Set([...n.tags, tag])].slice(0, 100)
    }))
  }

  function cleanImportFolders() {
    if (!importFolderCount) return
    run(
      change(v => ({
        ...v,
        notes: v.notes.map(n =>
          !n.deleted && !n.archived && (n.folder || "").startsWith("Импорт/")
            ? { ...n, folder: "Входящие" }
            : n
        ),
        folders: v.folders.filter(
          f => f.path !== "Импорт" && !f.path.startsWith("Импорт/")
        )
      }))
    )
    setToast({ text: `Очищена папка «Импорт/…» (${importFolderCount})` })
  }

  function trashEmptyNotes() {
    if (!emptyNoteCount) return
    run(
      change(v => ({
        ...v,
        notes: v.notes.map(n =>
          !n.deleted &&
          !n.archived &&
          !n.title.trim() &&
          !n.body.trim() &&
          n.images.length === 0 &&
          (n.files?.length ?? 0) === 0
            ? { ...n, deleted: true }
            : n
        )
      }))
    )
    setToast({ text: `Пустые заметки отправлены в корзину (${emptyNoteCount})` })
  }

  function deleteForever(id: string) {
    run(change(v => ({
      ...v,
      notes: v.notes.filter(item => item.id !== id)
    })))
    if (editor?.id === id) closeEditor()
  }

  function create() {
    setDrawer(false)
    setTemplateMenu(false)

    const n = newNote()
    Object.assign(n, placeForView(folder, vault.notes, vault.folders, vault.sectionPrefs?.empty ?? []))

    openEditor(n)
  }

  // Daily Notes: заметка дня в папке «Дневник». Существующая
  // открывается, новая создаётся из шаблона «Дневник», если он
  // есть в папке «Шаблоны».
  function openDaily(on?: Date) {
    setDrawer(false)
    setTemplateMenu(false)
    const today = on ?? new Date()
    const existing = findDaily(vault.notes, today, dailyFormat)
    if (existing) {
      openEditor(existing)
      return
    }
    const title = dailyName(today, dailyFormat)
    const template = dailyTemplate(vault.notes)
    const n = newNote(
      template
        ? fillTemplate(template.body, title, today, dailyFormat)
        : ""
    )
    n.title = title
    n.folder = DAILY_FOLDER
    if (template) n.tags = [...template.tags]
    openEditor(n)
  }

  function createFromTemplate(template: Note) {
    setDrawer(false)
    setTemplateMenu(false)
    const n = newNote(
      fillTemplate(template.body, "", new Date(), dailyFormat)
    )
    const place = placeForView(
      folder === TEMPLATES_FOLDER ? "" : folder, vault.notes, vault.folders,
      vault.sectionPrefs?.empty ?? [])
    n.folder = place.folder
    n.tags = [...new Set([...template.tags, ...place.tags])]
    openEditor(n)
  }

  // Новая заметка по несуществующей [[ссылке]]: заголовок уже
  // задан, сохранение — обычным автосейвом редактора.
  function createTitled(title: string) {
    const n = newNote()
    n.title = title
    Object.assign(n, placeForView(folder, vault.notes, vault.folders, vault.sectionPrefs?.empty ?? []))
    openEditor(n)
  }

  const importFolderCount = useMemo(
    () =>
      active.filter(n => (n.folder || "").startsWith("Импорт/")).length,
    [active]
  )

  const emptyNoteCount = useMemo(
    () =>
      active.filter(
        n =>
          !n.title.trim() &&
          !n.body.trim() &&
          n.images.length === 0 &&
          (n.files?.length ?? 0) === 0
      ).length,
    [active]
  )

  return {
    templateMenu,
    setTemplateMenu,
    bulk,
    selectMode,
    setSelectMode,
    folderDialog,
    setFolderDialog,
    sectionDialog,
    setSectionDialog,
    openConvertFolder,
    convertFolder,
    createSectionByName,
    addShortcut,
    removeShortcut,
    deleteEmptySectionByName,
    renameSectionByPath,
    colorMenuId,
    setColorMenuId,
    bulkTag,
    setBulkTag,
    assignNoteToSection,
    folderOp,
    followFolder,
    editorBaseRef,
    putNow,
    renameNow,
    moveToFolder,
    dropFolder,
    patch,
    bulkApply,
    bulkDeleteForever,
    bulkAddTag,
    cleanImportFolders,
    trashEmptyNotes,
    deleteForever,
    create,
    openDaily,
    createFromTemplate,
    createTitled,
    importFolderCount,
    emptyNoteCount
  }
}
