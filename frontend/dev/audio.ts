import { createReadStream } from 'node:fs'
import { realpath, stat } from 'node:fs/promises'
import type { RequestListener } from 'node:http'
import path from 'node:path'
import { pipeline } from 'node:stream/promises'

function byteRange(header: string, size: number) {
  const match = /^bytes=(\d*)-(\d*)$/i.exec(header)
  if (!match || (!match[1] && !match[2])) return

  const [, first, last] = match
  const start = first ? Number(first) : Math.max(0, size - Number(last))
  const end = first && last ? Math.min(Number(last), size - 1) : size - 1
  if (start <= end) return { start, end }
}

export function serveAudio(root: string): RequestListener {
  return async (req, res) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { Allow: 'GET, HEAD' }).end()
      return
    }

    try {
      const name = decodeURIComponent((req.url ?? '').split('?')[0].slice(1))
      if (path.isAbsolute(name) || name.includes('\\') || name.split('/').includes('..')) {
        res.writeHead(404).end()
        return
      }

      const file = await realpath(path.resolve(root, name))
      if (!file.startsWith(root + path.sep) || path.extname(file).toLowerCase() !== '.mp3') {
        res.writeHead(404).end()
        return
      }
      const info = await stat(file)
      if (!info.isFile()) {
        res.writeHead(404).end()
        return
      }

      const { size } = info
      res.setHeader('Accept-Ranges', 'bytes')
      const range = req.headers.range
      const part = range ? byteRange(range, size) : undefined
      if (range && !part) {
        res.writeHead(416, { 'Content-Range': `bytes */${size}` }).end()
        return
      }

      res.setHeader('Content-Type', 'audio/mpeg')
      res.setHeader('Content-Length', part ? part.end - part.start + 1 : size)
      if (part) {
        res.statusCode = 206
        res.setHeader('Content-Range', `bytes ${part.start}-${part.end}/${size}`)
      }
      if (req.method === 'HEAD') {
        res.end()
        return
      }
      await pipeline(createReadStream(file, part), res)
    } catch {
      if (!res.headersSent && !res.destroyed) res.writeHead(404).end()
    }
  }
}
