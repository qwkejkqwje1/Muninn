// QR-рендер для сопряжения: qrcode-generator (MIT, Kazuhiko Arase),
// уровень коррекции M, версия подбирается автоматически.
import qrcode from "qrcode-generator"

export interface QrMatrix {
  size: number
  modules: boolean[][]
}

export function qrMatrix(text: string): QrMatrix {
  const qr = qrcode(0, "M")
  qr.addData(text, "Byte")
  qr.make()
  const size = qr.getModuleCount()
  const modules = Array.from({ length: size }, (_, row) =>
    Array.from({ length: size }, (_, col) => qr.isDark(row, col)))
  return { size, modules }
}

// SVG path тёмных модулей с тихой зоной в 4 модуля: один path вместо
// тысяч rect, масштабируется без потери чёткости.
export function qrSvgPath(text: string): { viewBox: string; path: string } {
  const { size, modules } = qrMatrix(text)
  const quiet = 4
  let path = ""
  for (let row = 0; row < size; row++) {
    for (let col = 0; col < size; col++) {
      if (modules[row][col]) {
        path += `M${col + quiet} ${row + quiet}h1v1h-1z`
      }
    }
  }
  const total = size + quiet * 2
  return { viewBox: `0 0 ${total} ${total}`, path }
}
