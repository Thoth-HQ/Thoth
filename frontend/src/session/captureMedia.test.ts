import { afterEach, expect, it, vi } from 'vitest'
import type { CaptureWord } from '../types/api'
import {
  compressCaptureImage, formatCaptureCategory, MAX_CAPTURE_INPUT_BYTES, MAX_CAPTURE_UPLOAD_BYTES,
  normalizeOcrText, runLocalDutchOcr, selectDefaultCaptureWordIds,
} from './captureMedia'

const photo = new Blob(['photo'], { type: 'image/jpeg' })
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks() })

it.each([[2560, 1440, 1280, 720], [900, 1800, 640, 1280], [300, 200, 300, 200]])(
  'scales %ix%i proportionally and releases the bitmap', async (width, height, w, h) => {
    const bitmap = { width, height, close: vi.fn() }
    vi.stubGlobal('createImageBitmap', async () => bitmap)
    const render = vi.fn().mockResolvedValue(photo)
    expect(await compressCaptureImage(photo, { render })).toBe(photo)
    expect(render).toHaveBeenCalledWith(expect.objectContaining({ source: bitmap }), w, h, 0.82)
    expect(bitmap.close).toHaveBeenCalledOnce()
  })

it('validates input sizes and checks signatures only for missing MIME types', async () => {
  const decode = vi.fn().mockResolvedValue({ width: 10, height: 10 })
  const render = vi.fn().mockResolvedValue(photo)
  for (const file of [new Blob(), new Blob(['text']), new Blob(['x'], { type: 'text/plain' }),
    new Blob([new Uint8Array(MAX_CAPTURE_INPUT_BYTES + 1)], { type: 'image/png' }),
    new Blob([new Uint8Array([1, 2, 3, 4])])]) {
    await expect(compressCaptureImage(file, { decode, render })).rejects.toThrow()
  }
  expect(decode).not.toHaveBeenCalled()
  for (const bytes of [[255, 216, 255], [137, 80, 78, 71, 13, 10, 26, 10]]) {
    await compressCaptureImage(new Blob([new Uint8Array(bytes)]), { decode, render })
  }
  expect(decode).toHaveBeenCalledTimes(2)
})

it('accepts WebP without a MIME type and rejects other RIFF containers', async () => {
  const decode = vi.fn().mockResolvedValue({ width: 10, height: 10 })
  const render = vi.fn().mockResolvedValue(photo)
  await expect(compressCaptureImage(new Blob(['RIFF1234WAVE']), { decode, render })).rejects.toThrow('Invalid image type')
  expect(await compressCaptureImage(new Blob(['RIFF1234WEBP']), { decode, render })).toBe(photo)
  expect(decode).toHaveBeenCalledOnce()
})

it('rejects invalid compression settings before decoding', async () => {
  const decode = vi.fn().mockResolvedValue({ width: 10, height: 10 })
  const render = vi.fn().mockResolvedValue(photo)
  for (const options of [{ maxDimension: 0 }, { maxDimension: 1.5 }, { quality: 0 }, { quality: 1.1 }, { quality: Number.NaN }]) {
    await expect(compressCaptureImage(photo, { decode, render, ...options })).rejects.toThrow('Invalid compression settings')
  }
  expect(decode).not.toHaveBeenCalled()
})

it.each([true, false])('retries oversized JPEG once and closes on success or failure (%s)', async success => {
  const large = new Blob([new Uint8Array(MAX_CAPTURE_UPLOAD_BYTES + 1)])
  const image = { width: 20, height: 40, close: vi.fn() }
  const render = vi.fn().mockResolvedValueOnce(large).mockResolvedValueOnce(success ? photo : large)
  const result = compressCaptureImage(photo, { decode: async () => image, render, maxDimension: 20, quality: 0.9 })
  if (success) expect(await result).toBe(photo)
  else await expect(result).rejects.toThrow('5 MB')
  expect(render.mock.calls).toEqual([[image, 10, 20, 0.9], [image, 10, 20, 0.65]])
  expect(image.close).toHaveBeenCalledOnce()
})

it('closes the bitmap when rendering fails', async () => {
  const bitmap = { width: 20, height: 40, close: vi.fn() }
  vi.stubGlobal('createImageBitmap', async () => bitmap)
  await expect(compressCaptureImage(photo, { render: async () => { throw new Error('render failed') } })).rejects.toThrow('render failed')
  expect(bitmap.close).toHaveBeenCalledOnce()
})

it('revokes fallback object URLs even if decoding fails', async () => {
  vi.stubGlobal('createImageBitmap', undefined)
  vi.stubGlobal('Image', class { async decode() { throw new Error('decode failed') } })
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:test')
  const revoke = vi.spyOn(URL, 'revokeObjectURL')
  await expect(compressCaptureImage(photo)).rejects.toThrow('decode failed')
  expect(revoke).toHaveBeenCalledWith('blob:test')
})

it('draws the decoded fallback image after revoking its object URL', async () => {
  vi.stubGlobal('createImageBitmap', undefined)
  class FakeImage {
    naturalWidth = 10
    naturalHeight = 20
    src = ''
    async decode() {}
  }
  vi.stubGlobal('Image', FakeImage)
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:test')
  const revoke = vi.spyOn(URL, 'revokeObjectURL')
  const render = vi.fn().mockResolvedValue(photo)
  expect(await compressCaptureImage(photo, { render })).toBe(photo)
  expect(revoke).toHaveBeenCalledWith('blob:test')
  expect(render.mock.calls[0][1]).toBe(10)
  expect(render.mock.calls[0][2]).toBe(20)
})

it.each([true, false])('loads Dutch OCR on demand and terminates after recognition (%s)', async success => {
  const terminate = vi.fn().mockResolvedValue(undefined)
  const recognize = vi.fn(async () => {
    if (!success) throw new Error('recognition failed')
    return { data: { text: '  Het   huis ' } }
  })
  const createWorker = vi.fn(async (_language, _mode, options) => {
    for (const progress of [-1, 0.4, 2]) options.logger({ progress })
    return { recognize, terminate }
  })
  const load = vi.fn(async () => ({ createWorker }))
  const progress = vi.fn()
  const controller = new AbortController()
  expect(load).not.toHaveBeenCalled()
  const result = runLocalDutchOcr(photo, progress, load, controller.signal)
  if (success) expect(await result).toBe('Het huis')
  else await expect(result).rejects.toThrow('recognition failed')
  controller.abort()
  expect(load).toHaveBeenCalledOnce()
  expect(createWorker).toHaveBeenCalledWith('nld', undefined, expect.anything())
  expect(progress.mock.calls).toEqual([[0], [0.4], [1]])
  expect(recognize).toHaveBeenCalledWith(photo)
  expect(terminate).toHaveBeenCalledOnce()
})

it('rejects an already aborted OCR request before loading Tesseract', async () => {
  const controller = new AbortController()
  controller.abort()
  const load = vi.fn()
  await expect(runLocalDutchOcr(photo, undefined, load, controller.signal))
    .rejects.toMatchObject({ name: 'AbortError', message: 'Aborted' })
  expect(load).not.toHaveBeenCalled()
})

it('terminates OCR and rejects on abort even if recognition never settles', async () => {
  const controller = new AbortController()
  const terminate = vi.fn().mockResolvedValue(undefined)
  let started!: () => void
  const recognizing = new Promise<void>(resolve => { started = resolve })
  const recognize = () => {
    started()
    return new Promise<never>(() => {})
  }
  const load = async () => ({ createWorker: async () => ({ recognize, terminate }) })
  const result = runLocalDutchOcr(photo, undefined, load, controller.signal)
  await recognizing
  controller.abort()
  await expect(result).rejects.toMatchObject({ name: 'AbortError', message: 'Aborted' })
  expect(terminate).toHaveBeenCalledOnce()
})

it('releases a worker created during cancellation without starting recognition', async () => {
  const controller = new AbortController()
  const worker = { recognize: vi.fn(), terminate: vi.fn().mockResolvedValue(undefined) }
  const createWorker = async () => {
    controller.abort()
    return worker
  }
  await expect(runLocalDutchOcr(photo, undefined, async () => ({ createWorker }), controller.signal))
    .rejects.toMatchObject({ name: 'AbortError' })
  expect(worker.recognize).not.toHaveBeenCalled()
  expect(worker.terminate).toHaveBeenCalledOnce()
})

it('propagates OCR worker creation failures', async () => {
  const load = vi.fn(async () => ({ createWorker: vi.fn().mockRejectedValue(new Error('worker unavailable')) }))
  await expect(runLocalDutchOcr(photo, undefined, load)).rejects.toThrow('worker unavailable')
  expect(load).toHaveBeenCalledOnce()
})

it('preserves paragraphs and caps normalized text at a Unicode character boundary', () => {
  expect(normalizeOcrText('  één\t  twee \r\n \n\n\n drie  \n vier ')).toBe('één twee\n\ndrie\nvier')
  expect(normalizeOcrText('a'.repeat(3999) + '🍎b')).toBe('a'.repeat(3999) + '🍎')
})

it('selects unique new dictionary words in encounter order', () => {
  const word: CaptureWord = { lemma: 'huis', in_words: true, word_id: 5, article: 'het', pos: 'noun',
    en: 'house', surface_form: 'huis', context_sentence: '', status: 'new', added_deck_id: null }
  expect(selectDefaultCaptureWordIds([word, word, { ...word, word_id: 2 }, { ...word, word_id: null },
    { ...word, word_id: 3, in_words: false }, { ...word, word_id: 4, status: 'learned' },
    { ...word, word_id: 6, status: 'mastered' }, { ...word, word_id: 7, added_deck_id: 1 }])).toEqual([5, 2])
})

it('formats all categories', () => {
  expect((['packaging', 'street_sign', 'menu', 'document', 'other'] as const).map(formatCaptureCategory))
    .toEqual(['Packaging', 'Street sign', 'Menu', 'Document', 'Other'])
})
