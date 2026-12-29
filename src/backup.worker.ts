import { archiveReader, BackupLimit } from "./core/backup-archive"

const push = archiveReader()
self.onmessage = ({ data }: MessageEvent<{ bytes: Uint8Array; final: boolean }>) => {
  try {
    const entries = push(data.bytes, data.final)
    if (!data.final) { self.postMessage({ next: true }); return }
    self.postMessage({ entries }, { transfer: Object.values(entries).map(item => item.buffer) })
  } catch (e) {
    self.postMessage({ error: e instanceof BackupLimit ? e.message : "Ошибочный архив ZIP." })
  }
}
