import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { createServer, get } from 'node:http'
import path from 'node:path'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { serveAudio } from './audio'

const fixture = await mkdtemp(path.resolve('.audio-test-'))
const root = path.join(fixture, 'audio')
const server = createServer(serveAudio(root))

beforeAll(async () => {
  await mkdir(root)
  await writeFile(path.join(root, 'word.mp3'), '0123456789')
  await writeFile(path.join(fixture, 'outside.mp3'), 'outside')
  await symlink('../outside.mp3', path.join(root, 'link.mp3'))
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
})

afterAll(async () => {
  server.close()
  await rm(fixture, { recursive: true })
})

async function request(url: string, range?: string) {
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Missing test port')
  return new Promise<{ status: number | undefined, body: string, contentRange?: string }>((resolve, reject) => {
    const headers = range ? { Range: range } : {}
    get({ host: '127.0.0.1', port: address.port, path: url, headers }, res => {
      let body = ''
      res.on('data', chunk => body += chunk)
      res.on('end', () => resolve({
        status: res.statusCode,
        body,
        contentRange: res.headers['content-range'],
      }))
    }).on('error', reject)
  })
}

it.each(['/missing.mp3', '/', '/%2e%2e/outside.mp3', '/link.mp3', '/%ZZ'])('rejects %s', async url => {
  expect(await request(url)).toMatchObject({ status: 404, body: '' })
})

it.each([
  ['bytes=1-3', '123', 'bytes 1-3/10'],
  ['bytes=8-', '89', 'bytes 8-9/10'],
  ['bytes=-3', '789', 'bytes 7-9/10'],
  ['bytes=7-20', '789', 'bytes 7-9/10'],
])('streams %s', async (range, body, contentRange) => {
  expect(await request('/word.mp3?play', range)).toEqual({ status: 206, body, contentRange })
})

it('rejects an unsatisfiable range', async () => {
  expect(await request('/word.mp3', 'bytes=10-')).toEqual({ status: 416, body: '', contentRange: 'bytes */10' })
})
