import path from 'node:path'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import type { PreviewServer, ViteDevServer } from 'vite'
import { VitePWA, type VitePWAOptions } from 'vite-plugin-pwa'
import { defineConfig } from 'vitest/config'
import { serveAudio } from './dev/audio.ts'
import { servePacks } from './dev/packs.ts'
import { serveStudio } from './dev/studio.ts'

function configureStaticData(server: ViteDevServer | PreviewServer) {
  const root = process.env.THOTH_STATIC_DIR || path.resolve(import.meta.dirname, '../data')
  const studioDir = process.env.THOTH_STUDIO_DIST || path.resolve(import.meta.dirname, '../studio/dist')
  server.middlewares.use('/packs', servePacks(path.join(root, 'packs')))
  server.middlewares.use('/audio', serveAudio(path.join(root, 'audio')))
  server.middlewares.use('/studio', serveStudio(studioDir))
}

export const pwaOptions = {
  registerType: 'autoUpdate',
  injectRegister: 'auto',
  includeAssets: ['icons/apple-touch-icon-180.png', 'icons/favicon.svg', 'icons/thoth-mark.svg', 'wallpapers/dutch-dawn.png'],
  manifest: {
    name: 'Thoth — Dutch Vocabulary',
    short_name: 'Thoth',
    description: 'Dutch B1-B2 vocabulary trainer',
    theme_color: '#f2dfe3',
    background_color: '#f2dfe3',
    display: 'standalone',
    scope: '/',
    start_url: '/',
    icons: [
      { src: 'icons/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
      { src: 'icons/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
      { src: 'icons/icon-512-maskable.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
    ],
  },
  workbox: {
    cleanupOutdatedCaches: true,
    clientsClaim: true,
    skipWaiting: true,
    globPatterns: ['**/*.{js,css,html,ico,png,svg,woff2}'],
    navigateFallback: '/index.html',
    navigateFallbackDenylist: [/^\/studio(?:\/|$)/, /^\/api(?:\/|$)/, /^\/audio(?:\/|$)/, /^\/packs(?:\/|$)/],
    runtimeCaching: [
      {
        urlPattern: ({ url }: { url: URL }) => url.pathname.startsWith('/api/'),
        handler: 'NetworkOnly',
        options: { fetchOptions: { cache: 'no-store' } },
      },
      {
        urlPattern: ({ url }: { url: URL }) => url.pathname.startsWith('/audio/'),
        handler: 'CacheFirst',
        options: {
          cacheName: 'thoth-audio',
          rangeRequests: true,
          cacheableResponse: { statuses: [200] },
          expiration: { maxEntries: 500, maxAgeSeconds: 60 * 60 * 24 * 30 },
        },
      },
    ],
  },
  devOptions: { enabled: false },
} satisfies Partial<VitePWAOptions>

const apiProxyTarget = process.env.VITE_API_PROXY_TARGET || 'http://127.0.0.1:8080'

export default defineConfig({
  plugins: [
    react(),
    tailwindcss(),
    VitePWA(pwaOptions),
    {
      name: 'thoth-static-data',
      configureServer: configureStaticData,
      configurePreviewServer: configureStaticData,
    },
  ],
  server: {
    host: true,
    port: 5173,
    strictPort: true,
    proxy: {
      '/api': { target: apiProxyTarget, changeOrigin: true },
    },
  },
  preview: {
    host: true,
    port: Number(process.env.VITE_PREVIEW_PORT) || 4173,
    strictPort: true,
    proxy: {
      '/api': { target: apiProxyTarget, changeOrigin: true },
    },
  },
  test: {
    environment: 'jsdom',
    globals: true,
    include: ['src/**/*.{test,spec}.{ts,tsx}', 'dev/**/*.{test,spec}.{ts,tsx}'],
  },
})
