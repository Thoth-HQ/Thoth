import { createReadStream } from 'node:fs'
import { realpath, stat } from 'node:fs/promises'
import type { RequestListener } from 'node:http'
import path from 'node:path'
import { pipeline } from 'node:stream/promises'

export function servePacks(root: string): RequestListener {
  return async (req, res) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { Allow: 'GET, HEAD' }).end()
      return
    }

    try {
      const name = decodeURIComponent((req.url ?? '').split('?')[0].slice(1))
      if (path.isAbsolute(name) || name.includes('\\') || name.split('/').includes('..') ||
          path.extname(name) !== '.json') {
        res.writeHead(404).end()
        return
      }
      const base = await realpath(root)
      const file = await realpath(path.resolve(base, name))
      if (!file.startsWith(base + path.sep) || path.extname(file) !== '.json') {
        res.writeHead(404).end()
        return
      }
      const info = await stat(file)
      if (!info.isFile()) {
        res.writeHead(404).end()
        return
      }

      res.setHeader('Content-Type', 'application/json; charset=utf-8')
      res.setHeader('Content-Length', info.size)
      res.setHeader('Cache-Control', path.basename(name) === 'manifest.json'
        ? 'no-cache' : 'public, max-age=31536000, immutable')
      if (req.method === 'HEAD') {
        res.end()
        return
      }
      await pipeline(createReadStream(file), res)
    } catch {
      if (!res.headersSent && !res.destroyed) res.writeHead(404).end()
    }
  }
}
