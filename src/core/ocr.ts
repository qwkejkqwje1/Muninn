// Распознавание текста на устройстве. Картинка никуда не отправляется.
export const ocrEnabled = () => {
  try { return localStorage.getItem("muninn.ocr") === "1" } catch { return false }
}

export const setOcrEnabled = (on: boolean) => {
  try { localStorage.setItem("muninn.ocr", on ? "1" : "0") } catch { /* нет хранилища */ }
}

let worker: Promise<import("tesseract.js").Worker> | null = null
let tail: Promise<unknown> = Promise.resolve()

export function recognizeText(image: string): Promise<string> {
  const result = tail.then(async () => {
    worker ??= import("tesseract.js").then(t => t.createWorker(["rus", "eng"], 1, {
      workerPath: "/ocr/worker.min.js", corePath: "/ocr", langPath: "/ocr",
      workerBlobURL: false, cacheMethod: "none"
    }))
    try {
      const { data } = await (await worker).recognize(image)
      return data.text.trim().slice(0, 20000)
    } catch (error) {
      worker = null
      throw error
    }
  })
  tail = result.catch(() => {})
  return result
}

// Освободить память, когда очередь пуста.
export function releaseOcr() {
  const current = worker
  worker = null
  tail = tail.then(async () => (await current)?.terminate()).catch(() => {})
}
