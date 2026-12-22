// Файлы распознавания раздаются со своего домена (CSP не пускает чужие).
import { copyFileSync, mkdirSync } from "node:fs"

mkdirSync("public/ocr", { recursive: true })
const core = ["", "-simd", "-relaxedsimd"].map(
  v => `tesseract.js-core/tesseract-core${v}-lstm.wasm.js`)
for (const file of [
  "tesseract.js/dist/worker.min.js", ...core,
  "@tesseract.js-data/rus/4.0.0_best_int/rus.traineddata.gz",
  "@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz"
]) copyFileSync("node_modules/" + file, "public/ocr/" + file.split("/").pop())
