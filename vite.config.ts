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
        // Чтобы чанки первого же визита попали в runtime-кэш.
        clientsClaim: true,
        navigateFallback: "/index.html",
        // Редкие подмножества Manrope браузер скачает сам, если
        // встретит такие буквы; заранее всем их качать незачем.
        globIgnores: [
          "ocr/**",
          "**/manrope-{greek,vietnamese,latin-ext}-*.woff2",
          // 0.7: тяжёлые ленивые чанки не качаем всем при установке;
          // после первого онлайн-открытия их держит runtime-кэш ниже.
          "**/cm-*.js",
          "**/Editor-*.js",
          "**/Workspace-*.js",
          "**/SettingsView-*.js",
          "**/ImportPanel-*.js",
          "**/import.worker-*.js",
          "**/Graph-*.js",
          "**/InkEditor-*.js",
          "**/argon2-*.js",
          // 1.0: публичный снимок и внешний контур нужны только онлайн.
          "**/PublicNote-*.js",
          "**/external-*.js"
        ],
        runtimeCaching: [{
          urlPattern: /\/assets\/manrope-.*\.woff2$/,
          handler: "CacheFirst",
          options: { cacheName: "muninn-fonts" }
        }, {
          // Ленивые чанки вне precache: первый онлайн-визит кладёт
          // их сюда, дальше офлайн работает как раньше.
          urlPattern: /\/assets\/.*\.js$/,
          handler: "CacheFirst",
          options: {
            cacheName: "muninn-assets",
            expiration: { maxEntries: 64 }
          }
        }],
        globPatterns: [
          "**/*.{js,css,html,png,svg,webmanifest,woff2}"
        ],
        maximumFileSizeToCacheInBytes: 5000000
      }
    })
  ],
  build: {
    target: "es2020",
    sourcemap: false,
    chunkSizeWarningLimit: 1200,
    // Шрифт, вшитый в CSS как data:, блокирует CSP (font-src 'self').
    assetsInlineLimit: (file: string) =>
      file.endsWith(".woff2") ? false : undefined
  }
})
