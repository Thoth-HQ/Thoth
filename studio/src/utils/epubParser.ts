import { strFromU8, unzipSync } from 'fflate'
import type { LocalBookChapter } from '../types.ts'

export class EpubDrmError extends Error {
  constructor(message = 'This EPUB is DRM-protected and cannot be imported.') {
    super(message)
    this.name = 'EpubDrmError'
  }
}

export class EpubParseError extends Error {
  constructor(message = 'Invalid or unreadable EPUB archive.') {
    super(message)
    this.name = 'EpubParseError'
  }
}

export interface ParsedEpub {
  title: string
  author?: string
  chapters: LocalBookChapter[]
}

const FONT_OBFUSCATION_ALGORITHMS = new Set([
  'http://www.idpf.org/2008/embedding',
  'http://ns.adobe.com/pdf/enc#rc',
])

function resolvePath(basePath: string, relativeHref: string): string {
  const cleanHref = relativeHref.split('#')[0].split('?')[0]
  if (!basePath) return cleanHref.replace(/^\/+/, '')
  const baseParts = basePath.split('/').slice(0, -1)
  for (const part of cleanHref.split('/')) {
    if (!part || part === '.') continue
    if (part === '..') baseParts.pop()
    else baseParts.push(part)
  }
  return baseParts.join('/')
}

function findEntry(files: Record<string, Uint8Array>, targetPath: string): Uint8Array | undefined {
  if (files[targetPath]) return files[targetPath]
  const decoded = decodeURIComponent(targetPath)
  if (files[decoded]) return files[decoded]
  const lower = decoded.toLowerCase()
  for (const key of Object.keys(files)) {
    if (key.toLowerCase() === lower) return files[key]
  }
  return undefined
}

function hasDrmEncryption(encryptionXml: string): boolean {
  const parser = new DOMParser()
  const doc = parser.parseFromString(encryptionXml, 'application/xml')
  const encryptedNodes = Array.from(doc.getElementsByTagName('*')).filter(
    el => el.localName === 'EncryptedData',
  )
  if (encryptedNodes.length === 0) return false
  for (const node of encryptedNodes) {
    const methodEl = Array.from(node.getElementsByTagName('*')).find(
      el => el.localName === 'EncryptionMethod',
    )
    const algo = (methodEl?.getAttribute('Algorithm') || '').trim().toLowerCase()
    if (!algo || !FONT_OBFUSCATION_ALGORITHMS.has(algo)) {
      return true
    }
  }
  return false
}

function extractChapterFromXhtml(xhtml: string, fallbackTitle: string, id: string): LocalBookChapter | null {
  const parser = new DOMParser()
  let doc = parser.parseFromString(xhtml, 'application/xhtml+xml')
  if (doc.querySelector('parsererror')) {
    doc = parser.parseFromString(xhtml, 'text/html')
  }
  const body = doc.body ?? doc.documentElement
  if (!body) return null

  const headingEl = body.querySelector('h1, h2, h3')
  const titleText =
    headingEl?.textContent?.replace(/\s+/g, ' ').trim() ||
    doc.querySelector('title')?.textContent?.replace(/\s+/g, ' ').trim() ||
    fallbackTitle

  const blocks = Array.from(body.querySelectorAll('p, li, blockquote'))
  const paragraphs: string[] = []
  for (const el of blocks) {
    const text = (el.textContent || '').replace(/\s+/g, ' ').trim()
    if (text && text.length > 1) {
      paragraphs.push(text)
    }
  }

  if (paragraphs.length === 0) {
    const fallbackText = (body.textContent || '').replace(/\s+/g, ' ').trim()
    if (fallbackText) {
      paragraphs.push(fallbackText)
    }
  }

  if (paragraphs.length === 0) return null
  return {
    id,
    title: titleText,
    paragraphs,
  }
}

export function parseEpubBytes(bytes: Uint8Array, fallbackName = 'Untitled Book'): ParsedEpub {
  let files: Record<string, Uint8Array>
  try {
    files = unzipSync(bytes)
  } catch {
    throw new EpubParseError('Could not unzip EPUB archive.')
  }

  const encryptionEntry = findEntry(files, 'META-INF/encryption.xml')
  if (encryptionEntry) {
    const encryptionXml = strFromU8(encryptionEntry)
    if (hasDrmEncryption(encryptionXml)) {
      throw new EpubDrmError()
    }
  }

  const containerEntry = findEntry(files, 'META-INF/container.xml')
  if (!containerEntry) {
    throw new EpubParseError('Missing META-INF/container.xml')
  }

  const parser = new DOMParser()
  const containerDoc = parser.parseFromString(strFromU8(containerEntry), 'application/xml')
  const rootfile = Array.from(containerDoc.getElementsByTagName('*')).find(
    el => el.localName === 'rootfile',
  )
  const opfPath = rootfile?.getAttribute('full-path')?.trim()
  if (!opfPath) {
    throw new EpubParseError('Missing OPF package path')
  }

  const opfEntry = findEntry(files, opfPath)
  if (!opfEntry) {
    throw new EpubParseError('OPF package file not found')
  }

  const opfDoc = parser.parseFromString(strFromU8(opfEntry), 'application/xml')
  const allNodes = Array.from(opfDoc.getElementsByTagName('*'))

  const titleNode = allNodes.find(el => el.localName === 'title')
  const creatorNode = allNodes.find(el => el.localName === 'creator')
  const title = titleNode?.textContent?.trim() || fallbackName.replace(/\.epub$/i, '')
  const author = creatorNode?.textContent?.trim() || undefined

  const manifestMap = new Map<string, { href: string; mediaType: string }>()
  for (const item of allNodes.filter(el => el.localName === 'item')) {
    const id = item.getAttribute('id')
    const href = item.getAttribute('href')
    const mediaType = item.getAttribute('media-type') || ''
    if (id && href) {
      manifestMap.set(id, { href, mediaType })
    }
  }

  const spineIds = allNodes
    .filter(el => el.localName === 'itemref')
    .map(el => el.getAttribute('idref'))
    .filter((id): id is string => Boolean(id))

  const chapters: LocalBookChapter[] = []
  let chapterNum = 1

  for (const idref of spineIds) {
    const manifestItem = manifestMap.get(idref)
    if (!manifestItem) continue
    const lowerType = manifestItem.mediaType.toLowerCase()
    const isHtml =
      lowerType.includes('xhtml') ||
      lowerType.includes('html') ||
      /\.(xhtml|html|htm)$/i.test(manifestItem.href)
    if (!isHtml) continue

    const resolved = resolvePath(opfPath, manifestItem.href)
    const chapterBytes = findEntry(files, resolved)
    if (!chapterBytes) continue

    const chapter = extractChapterFromXhtml(
      strFromU8(chapterBytes),
      `Chapter ${chapterNum}`,
      `ch-${chapterNum}`,
    )
    if (chapter) {
      chapters.push(chapter)
      chapterNum++
    }
  }

  if (chapters.length === 0) {
    throw new EpubParseError('No readable text chapters found in EPUB.')
  }

  return { title, author, chapters }
}
