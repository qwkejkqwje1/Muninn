// Значки разделов: тот же тонкий линейный стиль, что у всего интерфейса.
import {
  Apple, Banknote, Bike, BookOpen, Briefcase, Camera, Car, Code, Coffee, Cpu,
  Database, Dumbbell, Film, Flag, Gamepad2, Gift, Globe, GraduationCap, Heart,
  Home, Image, Info, Key, Leaf, Lightbulb, Link, Music, Palette, PawPrint,
  Plane, Quote, Shirt, ShoppingCart, Star, Stethoscope, Tag, Users, Utensils,
  Wallet, Wrench, type LucideIcon
} from "lucide-react"

export const SECTION_ICONS: Record<string, LucideIcon> = {
  tag: Tag, idea: Lightbulb, star: Star, heart: Heart, flag: Flag,
  film: Film, music: Music, book: BookOpen, quote: Quote, game: Gamepad2,
  image: Image, camera: Camera, palette: Palette, shirt: Shirt,
  bike: Bike, car: Car, plane: Plane, sport: Dumbbell, health: Stethoscope,
  food: Utensils, coffee: Coffee, fruit: Apple, plant: Leaf, pet: PawPrint,
  home: Home, shop: ShoppingCart, gift: Gift, money: Wallet, cash: Banknote,
  work: Briefcase, study: GraduationCap, code: Code, tech: Cpu, tool: Wrench,
  data: Database, link: Link, web: Globe, info: Info, people: Users, key: Key
}

// Значок по названию, пока пользователь не выбрал свой.
const HINTS: [RegExp, string][] = [
  [/кино|фильм|сериал/, "film"], [/музык|песн/, "music"],
  [/книг|литерат|чтени/, "book"], [/поэз|стих|цитат/, "quote"],
  [/игр/, "game"], [/картин|фото/, "image"], [/дизайн|арт|рисун/, "palette"],
  [/одежд/, "shirt"], [/вело/, "bike"], [/авто|машин/, "car"],
  [/путеш|поезд/, "plane"], [/спорт|трен/, "sport"], [/здоров|врач/, "health"],
  [/еда|рецепт|кухн/, "food"], [/идеи|идея/, "idea"], [/ссылк/, "link"],
  [/баз.*дан/, "data"], [/люд|контакт/, "people"], [/информ/, "info"],
  [/работ/, "work"], [/уч[её]б/, "study"], [/код|программ/, "code"],
  [/деньг|финанс/, "money"], [/покуп/, "shop"], [/дом/, "home"],
  [/парол|ключ/, "key"], [/пк|компьют|техник/, "tech"]
]

export const iconFor = (name: string, chosen?: string): LucideIcon =>
  SECTION_ICONS[chosen ?? HINTS.find(([re]) => re.test(name.toLowerCase()))?.[1] ?? "tag"]
    ?? Tag

export type SectionSort = "alpha" | "count" | "custom"

export interface SectionPrefs {
  order?: string[]
  icons?: Record<string, string>
  // Сортировка разделов (0.6.45): по алфавиту, по количеству
  // заметок или пользовательская перетаскиванием. Хранится в
  // манифесте вместе с порядком и значками — синхронизируется.
  sort?: SectionSort
  // 1.0.12: пустые разделы без меток, ярлыки разделов внутри
  // папок (раздел в нижнем регистре -> путь папки) и цвета.
  empty?: string[]
  parents?: Record<string, string>
  colors?: Record<string, string>
}

// Порядок действует среди соседей: подразделы остаются под родителем.
export function orderSections<T extends { path: string }>(list: T[], order: string[] = []): T[] {
  if (!order.length) return list
  const original = new Map(list.map((n, i) => [n.path.toLowerCase(), i]))
  const rank = (path: string) => {
    const at = order.indexOf(path)
    return at >= 0 ? at : order.length + (original.get(path) ?? 0)
  }
  const parts = (path: string) => path.toLowerCase().split("/")
  return [...list].sort((a, b) => {
    const x = parts(a.path), y = parts(b.path)
    let i = 0
    while (i < x.length && x[i] === y[i]) i++
    if (i === x.length || i === y.length) return x.length - y.length
    return rank(x.slice(0, i + 1).join("/")) - rank(y.slice(0, i + 1).join("/"))
  })
}

// Сортировка разделов (0.6.45). Как и свой порядок, действует
// среди соседей: подразделы остаются под родителем.
// Закреплённые всегда наверху, как было до сортировки.
export function sortSections<
  T extends { path: string; name: string; count: number; pinned: boolean }
>(list: T[], prefs: SectionPrefs = {}): T[] {
  const mode = prefs.sort ?? (prefs.order?.length ? "custom" : "alpha")
  if (mode === "custom") return orderSections(list, prefs.order)
  const byPath = new Map(list.map(n => [n.path.toLowerCase(), n]))
  const alpha = (a: T, b: T) =>
    a.name.localeCompare(b.name, "ru", { sensitivity: "base", numeric: true })
  const sibling = (a: T, b: T) => {
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1
    if (mode === "count" && a.count !== b.count) return b.count - a.count
    return alpha(a, b)
  }
  const parts = (path: string) => path.toLowerCase().split("/")
  return [...list].sort((a, b) => {
    const x = parts(a.path), y = parts(b.path)
    let i = 0
    while (i < x.length && x[i] === y[i]) i++
    if (i === x.length || i === y.length) return x.length - y.length
    const left = byPath.get(x.slice(0, i + 1).join("/")) ?? a
    const right = byPath.get(y.slice(0, i + 1).join("/")) ?? b
    return sibling(left, right)
  })
}
