import { createReadStream } from 'node:fs'
import { realpath, stat } from 'node:fs/promises'
import type { RequestListener } from 'node:http'
import path from 'node:path'
import { pipeline } from 'node:stream/promises'

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
}

export function serveStudio(root: string): RequestListener {
  return async (req, res) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { Allow: 'GET, HEAD' }).end()
      return
    }

    const original = (req as { originalUrl?: string }).originalUrl ?? req.url ?? ''
    const [origPath, origQuery = ''] = original.split('?')
    if (origPath === '/studio') {
      res.writeHead(308, { Location: `/studio/${origQuery ? '?' + origQuery : ''}` }).end()
      return
    }

    try {
      const base = await realpath(root)
      const rel = decodeURIComponent((req.url ?? '/').split('?')[0]).replace(/^\/+/, '')
      if (rel.includes('\\') || rel.includes('\0') || rel.split('/').includes('..')) {
        res.writeHead(404).end()
        return
      }

      let candidate = path.resolve(base, rel || 'index.html')
      let target = candidate
      let isFallback = false
      try {
        const resolved = await realpath(candidate)
        if (!resolved.startsWith(base + path.sep)) {
          res.writeHead(404).end()
          return
        }
        const info = await stat(resolved)
        if (info.isFile()) {
          target = resolved
        } else {
          isFallback = true
        }
      } catch {
        isFallback = true
      }

      if (isFallback) {
        if (path.extname(rel)) {
          res.writeHead(404).end()
          return
        }
        target = await realpath(path.join(base, 'index.html'))
        if (!target.startsWith(base + path.sep)) {
          res.writeHead(404).end()
          return
        }
      }

      const info = await stat(target)
      const ext = path.extname(target).toLowerCase()
      res.setHeader('Content-Type', MIME_TYPES[ext] ?? 'application/octet-stream')
      res.setHeader('Content-Length', info.size)
      const isImmutable = !isFallback && rel.startsWith('assets/')
      res.setHeader('Cache-Control', isImmutable ? 'public, max-age=31536000, immutable' : 'no-cache')
      if (req.method === 'HEAD') {
        res.end()
        return
      }
      await pipeline(createReadStream(target), res)
    } catch {
      if (!res.headersSent && !res.destroyed) res.writeHead(404).end()
    }
  }
}
