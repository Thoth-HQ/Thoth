import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { pwaOptions } from '../vite.config.ts'

const { manifest, workbox } = pwaOptions

function routeFor(path: string) {
  const url = new URL(path, 'https://thoth.test')
  return workbox.runtimeCaching.find(route => route.urlPattern({ url }))
}

describe('Thoth PWA', () => {
  it('installs as a standalone app with regular and maskable icons', () => {
    expect(manifest.short_name).toBe('Thoth')
    expect(manifest.display).toBe('standalone')
    expect(manifest.icons.map(icon => [icon.src, icon.sizes, icon.purpose])).toEqual([
      ['icons/icon-192.png', '192x192', 'any'],
      ['icons/icon-512.png', '512x512', 'any'],
      ['icons/icon-512-maskable.png', '512x512', 'maskable'],
    ])
  })

  it.each([
    ['apple-touch-icon-180.png', 180],
    ['icon-192.png', 192],
    ['icon-512.png', 512],
    ['icon-512-maskable.png', 512],
  ] as const)('checks the PNG signature and dimensions of %s', (file, size) => {
    const png = readFileSync(`public/icons/${file}`)
    expect(png.toString('hex', 0, 8)).toBe('89504e470d0a1a0a')
    expect(png.readUInt32BE(16)).toBe(size)
    expect(png.readUInt32BE(20)).toBe(size)
  })

  it('keeps private responses out of the service worker cache', () => {
    expect(routeFor('/api/home')).toMatchObject({
      handler: 'NetworkOnly',
      options: { fetchOptions: { cache: 'no-store' } },
    })
    expect(routeFor('/api/words?filter=favorites')?.handler).toBe('NetworkOnly')
  })

  it('serves ranges from cached complete audio responses', () => {
    expect(routeFor('/audio/words/test.mp3')).toMatchObject({
      handler: 'CacheFirst',
      options: {
        cacheName: 'thoth-audio',
        rangeRequests: true,
        cacheableResponse: { statuses: [200] },
        expiration: { maxEntries: 500, maxAgeSeconds: 2592000 },
      },
    })
  })

  it('limits the app shell fallback to frontend navigation and keeps static packs out of Workbox', () => {
    const excluded = (path: string) => workbox.navigateFallbackDenylist.some(rule => rule.test(path))
    for (const path of ['/studio', '/studio/watch', '/api', '/api/home', '/audio', '/audio/words/test.mp3', '/packs', '/packs/manifest.json', '/packs/dutch-general.v1.json']) {
      expect(excluded(path)).toBe(true)
    }
    expect(routeFor('/packs/dutch-general.v1.json')).toBeUndefined()
    expect(excluded('/learn')).toBe(false)
  })
})
