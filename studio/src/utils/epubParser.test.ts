import { strToU8, zipSync } from 'fflate'
import { describe, expect, it } from 'vitest'
import { EpubDrmError, parseEpubBytes } from './epubParser.ts'

function buildSampleEpub(withDrm = false): Uint8Array {
  const files: Record<string, Uint8Array> = {
    'META-INF/container.xml': strToU8(`<?xml version="1.0"?>
      <container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
        <rootfiles>
          <rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/>
        </rootfiles>
      </container>`),
    'OEBPS/content.opf': strToU8(`<?xml version="1.0" encoding="utf-8"?>
      <package xmlns="http://www.idpf.org/2007/opf" version="3.0">
        <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
          <dc:title>Het Diner</dc:title>
          <dc:creator>Herman Koch</dc:creator>
        </metadata>
        <manifest>
          <item id="ch1" href="ch1.xhtml" media-type="application/xhtml+xml"/>
          <item id="ch2" href="ch2.xhtml" media-type="application/xhtml+xml"/>
        </manifest>
        <spine>
          <itemref idref="ch1"/>
          <itemref idref="ch2"/>
        </spine>
      </package>`),
    'OEBPS/ch1.xhtml': strToU8(`<html><body><h1>Aperitief</h1><p>Wij bestelden het voorgerecht in het restaurant.</p></body></html>`),
    'OEBPS/ch2.xhtml': strToU8(`<html><body><h1>Hoofdgerecht</h1><p>De ober bracht twee glazen water.</p></body></html>`),
  }

  if (withDrm) {
    files['META-INF/encryption.xml'] = strToU8(`<?xml version="1.0" encoding="UTF-8"?>
      <encryption xmlns="urn:oasis:names:tc:opendocument:xmlns:container"
                  xmlns:enc="http://www.w3.org/2001/04/xmlenc#">
        <enc:EncryptedData>
          <enc:EncryptionMethod Algorithm="http://www.w3.org/2001/04/xmlenc#aes128-cbc"/>
        </enc:EncryptedData>
      </encryption>`)
  }

  return zipSync(files)
}

describe('epubParser', () => {
  it('parses a DRM-free EPUB into title, author, and ordered chapters', () => {
    const parsed = parseEpubBytes(buildSampleEpub(false), 'het-diner.epub')
    expect(parsed.title).toBe('Het Diner')
    expect(parsed.author).toBe('Herman Koch')
    expect(parsed.chapters).toHaveLength(2)
    expect(parsed.chapters[0].title).toBe('Aperitief')
    expect(parsed.chapters[0].paragraphs).toEqual(['Wij bestelden het voorgerecht in het restaurant.'])
    expect(parsed.chapters[1].title).toBe('Hoofdgerecht')
  })

  it('rejects DRM-encrypted EPUB files with EpubDrmError', () => {
    expect(() => parseEpubBytes(buildSampleEpub(true), 'locked.epub')).toThrow(EpubDrmError)
  })
})
