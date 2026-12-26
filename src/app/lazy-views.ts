import { deferred } from "../components/lazy"

// Всё тяжёлое грузится по требованию.
export const loadEditor = () => import("../components/Editor")
export const Editor = deferred(() => loadEditor().then(m => m.default))
export const Gallery = deferred(() => import("../components/Gallery").then(m => m.default))
export const Conflicts = deferred(() => import("../components/Conflicts").then(m => m.default))
export const CommandPalette = deferred(() => import("../components/CommandPalette").then(m => m.default))
export const TasksView = deferred(() => import("../components/TasksView").then(m => m.TasksView))
export const TaskInlineEditor = deferred(() => import("../components/TasksBoard").then(m => m.TaskInlineEditor))
export const SettingsView = deferred(() => import("../components/SettingsView").then(m => m.default))
export const ImportPanel = deferred(() => import("../components/ImportPanel").then(m => m.default))
export const Graph = deferred(() => import("../components/Graph").then(m => m.Graph))
export const BasesTable = deferred(() => import("../components/BasesTable").then(m => m.default))
export const DailyCalendar = deferred(() => import("../components/DailyCalendar").then(m => m.default))
export const ShortcutsHelp = deferred(() => import("../components/ShortcutsHelp").then(m => m.default))
