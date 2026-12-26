import { localizeLabel } from '../i18n/messages'
import type { CaptureCategory, CaptureWord } from '../types/api'

export const MAX_CAPTURE_INPUT_BYTES = 25 * 1024 * 1024
export const MAX_CAPTURE_UPLOAD_BYTES = 5 * 1024 * 1024

type DecodedImage = { width: number; height: number; source?: CanvasImageSource; close?: () => void }

async function decodeImage(file: Blob): Promise<DecodedImage> {
  if (typeof createImageBitmap === 'function') {
    const bitmap = await createImageBitmap(file)
    return { width: bitmap.width, height: bitmap.height, source: bitmap, close: () => bitmap.close() }
  }
  const image = new Image()
  const url = URL.createObjectURL(file)
  try {
    image.src = url
    await image.decode()
    return { width: image.naturalWidth, height: image.naturalHeight, source: image }
  } finally {
    URL.revokeObjectURL(url)
  }
}

async function renderJpeg(image: DecodedImage, width: number, height: number, quality: number): Promise<Blob> {
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const context = canvas.getContext('2d')
  if (!context || !image.source) throw new Error('Cannot render image')
  context.fillStyle = 'white'
  context.fillRect(0, 0, width, height)
  context.drawImage(image.source, 0, 0, width, height)
  return new Promise((resolve, reject) => {
    canvas.toBlob(blob => blob?.size ? resolve(blob) : reject(new Error('Cannot encode image')), 'image/jpeg', quality)
  })
}

async function hasImageSignature(file: Blob) {
  const bytes = new Uint8Array(await file.slice(0, 12).arrayBuffer())
  const matches = (signature: number[], offset = 0) =>
    signature.every((byte, index) => bytes[offset + index] === byte)
  return matches([255, 216, 255]) || matches([137, 80, 78, 71, 13, 10, 26, 10])
    || (matches([0x52, 0x49, 0x46, 0x46]) && matches([0x57, 0x45, 0x42, 0x50], 8))
}

export async function compressCaptureImage(file: Blob, {
  maxDimension = 1280, quality = 0.82, decode = decodeImage, render = renderJpeg,
}: {
  maxDimension?: number; quality?: number; decode?: typeof decodeImage; render?: typeof renderJpeg
} = {}): Promise<Blob> {
  if (!file.size) throw new Error('Image is empty')
  if (file.size > MAX_CAPTURE_INPUT_BYTES) throw new Error('Image exceeds 25 MB')
  if (!(file.type ? /^image\/.+/.test(file.type) : await hasImageSignature(file))) throw new Error('Invalid image type')
  if (!Number.isInteger(maxDimension) || maxDimension < 1 || !(quality > 0 && quality <= 1)) {
    throw new Error('Invalid compression settings')
  }
  const image = await decode(file)
  try {
    if (!(image.width > 0 && image.height > 0)) throw new Error('Invalid image dimensions')
    const scale = Math.min(1, maxDimension / Math.max(image.width, image.height))
    const width = Math.max(1, Math.round(image.width * scale))
    const height = Math.max(1, Math.round(image.height * scale))
    let result = await render(image, width, height, quality)
    if (result.size > MAX_CAPTURE_UPLOAD_BYTES) result = await render(image, width, height, Math.min(quality, 0.65))
    if (result.size > MAX_CAPTURE_UPLOAD_BYTES) throw new Error('Compressed image exceeds 5 MB')
    return result
  } finally {
    image.close?.()
  }
}

export function normalizeOcrText(raw: string): string {
  const clean = raw.split(/\r\n?|\n/).map(line => line.trim().replace(/\s+/g, ' '))
    .join('\n').trim().replace(/\n{3,}/g, '\n\n')
  return Array.from(clean).slice(0, 4000).join('').trimEnd()
}

type OcrModule = {
  createWorker(language: string, mode: undefined, options: { logger: (event: { progress: number }) => void }): Promise<{
    recognize(image: Blob): Promise<{ data: { text: string } }>
    terminate(): Promise<unknown>
  }>
}

export async function runLocalDutchOcr(
  image: Blob, onProgress?: (progress: number) => void,
  loadTesseract: () => Promise<OcrModule> = () => import('tesseract.js'),
  signal?: AbortSignal,
): Promise<string> {
  const abortError = () => new DOMException('Aborted', 'AbortError')
  if (signal?.aborted) throw abortError()
  const tesseract = await loadTesseract()
  if (signal?.aborted) throw abortError()
  const worker = await tesseract.createWorker('nld', undefined, {
    logger: ({ progress }) => {
      if (!signal?.aborted && Number.isFinite(progress)) onProgress?.(Math.min(1, Math.max(0, progress)))
    },
  })
  let onAbort: (() => void) | undefined
  try {
    if (signal?.aborted) throw abortError()
    // Terminating the worker can leave the recognition promise pending.
    const aborted = signal && new Promise<never>((_, reject) => {
      onAbort = () => {
        reject(abortError())
        void worker.terminate().catch(() => {})
      }
      signal.addEventListener('abort', onAbort, { once: true })
    })
    const recognition = worker.recognize(image)
    const result = await (aborted ? Promise.race([recognition, aborted]) : recognition)
    return normalizeOcrText(result.data.text)
  } finally {
    if (onAbort) signal?.removeEventListener('abort', onAbort)
    if (!onAbort || !signal?.aborted) await worker.terminate()
  }
}

export function selectDefaultCaptureWordIds(words: CaptureWord[]): number[] {
  const ids = new Set<number>()
  for (const word of words) {
    if (word.in_words && word.word_id !== null && word.status === 'new' && word.added_deck_id === null) {
      ids.add(word.word_id)
    }
  }
  return [...ids]
}

const categories: Record<CaptureCategory, string> = {
  packaging: 'Packaging', street_sign: 'Street sign', menu: 'Menu', document: 'Document', other: 'Other',
}

export const formatCaptureCategory = (category: CaptureCategory) => localizeLabel(categories[category])
