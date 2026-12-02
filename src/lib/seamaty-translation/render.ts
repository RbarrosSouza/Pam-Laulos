import { PDFDocument, rgb, type PDFFont } from 'pdf-lib'
import fontkit from '@pdf-lib/fontkit'
import type { TranslationPlan } from './plan.ts'

const MIN_FONT_SIZE = 6

function fitSize(font: PDFFont, text: string, size: number, maxWidth: number) {
  let s = size
  while (s > MIN_FONT_SIZE && font.widthOfTextAtSize(text, s) > maxWidth) s -= 0.25
  return s
}

/**
 * Aplica o plano sobre o PDF original: cobre o rótulo em inglês com a cor do fundo
 * e escreve o português na mesma posição. Nada mais da página é alterado.
 */
export async function renderTranslation(original: ArrayBuffer | Uint8Array, plan: TranslationPlan, fontBytes: ArrayBuffer | Uint8Array): Promise<Uint8Array> {
  const doc = await PDFDocument.load(original)
  doc.registerFontkit(fontkit)
  const font = await doc.embedFont(fontBytes, { subset: true })
  const pages = doc.getPages()
  for (const op of plan.ops) {
    const page = pages[op.page]
    if (!page) continue
    for (const c of op.covers) page.drawRectangle({ x: c.x, y: c.y, width: c.w, height: c.h, color: rgb(...c.color) })
    for (const line of op.lines) {
      const size = fitSize(font, line.text, line.size, line.maxWidth)
      const width = font.widthOfTextAtSize(line.text, size)
      const x = line.centerX !== undefined ? line.centerX - width / 2 : line.x ?? 0
      page.drawText(line.text, { x, y: line.y, size, font, color: rgb(...line.color) })
    }
  }
  return doc.save({ useObjectStreams: false })
}
