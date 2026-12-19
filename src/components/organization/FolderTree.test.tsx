import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"

import {
  buildFullTree,
  createFolder,
  type FolderVault
} from "../../core/organization/folder-ops"
import { FolderTree } from "./FolderTree"

describe("список папок в сайдбаре", () => {
  it("созданная папка показывает своё имя, вложенная — своё", () => {
    let vault: FolderVault = { notes: [], folders: [] }
    vault = createFolder(vault, "Личное")
    vault = createFolder(vault, "Личное/Документы")
    const html = renderToStaticMarkup(
      <FolderTree
        nodes={buildFullTree(vault)}
        selected={null}
        onSelect={() => {}}
        onAction={() => {}}
      />
    )
    expect(html).toContain("<span>Личное</span>")
    expect(html).toContain("<span>Документы</span>")
  })

  // Регрессия 0.6.4: глобальное `aside nav button { width: 100% }`
  // растягивало невидимую кнопку «⋯» на всю строку и сжимало кнопку
  // с именем до иконки — имена папок не было видно.
  it("кнопки строки папки не растягиваются на всю ширину", async () => {
    // @ts-expect-error: типов Node в проекте нет, тест крутится в vitest
    const { readFileSync } = await import("node:fs")
    const css = readFileSync(new URL("../../style.css", import.meta.url), "utf8")
    expect(css).toMatch(/\n\.folder-row \.folder-name \{[^}]*width: auto/)
    expect(css).toMatch(/\n\.folder-row \.folder-more \{[^}]*width: auto/)
  })
})
