import { defineConfig } from "vite"
import react from "@vitejs/plugin-react"
import { VitePWA } from "vite-plugin-pwa"

export default defineConfig({
  plugins: [
    react(),
    VitePWA({
      registerType: "prompt",
      injectRegister: false,
      manifest: {
        name: "Muninn — личное хранилище",
        short_name: "Muninn",
        description: "Заметки, знания и задачи",
        lang: "ru",
        display: "standalone",
        id: "/",
        start_url: "/",
        scope: "/",
        shortcuts: [
          { name: "Новая заметка", url: "/?action=new" },
          { name: "Заметка дня", url: "/?action=daily" },
          { name: "Задачи", url: "/?action=tasks" }
        ],
        share_target: {
          action: "/",
          method: "GET",
          params: {
            title: "title",
            text: "text",
            url: "url"
          }
        },
        theme_color: "#101116",
        background_color: "#101116",
        icons: [
          {
            src: "/icon-192.png",
            sizes: "192x192",
            type: "image/png"
          },
          {
            src: "/icon-512.png",
            sizes: "512x512",
            type: "image/png"
          }
        ]
      },
      workbox: {
        cleanupOutdatedCaches: true,
        navigateFallback: "/index.html",
        globIgnores: ["ocr/**"],
        globPatterns: [
          "**/*.{js,css,html,png,svg,webmanifest,woff2}"
        ],
        maximumFileSizeToCacheInBytes: 5000000
      }
    })
  ],
  build: {
    target: "es2022",
    sourcemap: false,
    chunkSizeWarningLimit: 1200
  }
})
