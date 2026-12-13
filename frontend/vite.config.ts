import path from 'node:path'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import type { PreviewServer, ViteDevServer } from 'vite'
import { defineConfig } from 'vitest/config'
import { serveAudio } from './dev/audio.ts'

function configureAudio(server: ViteDevServer | PreviewServer) {
  server.middlewares.use('/audio', serveAudio(path.resolve(import.meta.dirname, '../data/audio')))
}

export default defineConfig({
  plugins: [
    react(),
    tailwindcss(),
    {
      name: 'thoth-audio',
      configureServer: configureAudio,
      configurePreviewServer: configureAudio,
    },
  ],
  server: {
    host: true,
    port: 5173,
    strictPort: true,
    proxy: {
      '/api': { target: 'http://127.0.0.1:8080', changeOrigin: true },
    },
  },
  test: { environment: 'jsdom', globals: true },
})
