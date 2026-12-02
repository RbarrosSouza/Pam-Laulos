import type { TextRun } from './plan.ts'

// Interface mínima do pdf.js usada aqui (permite o mesmo código no navegador e nos testes).
interface PdfJsLike {
  getDocument(src: { data: Uint8Array }): { promise: Promise<{
    numPages: number
    getPage(n: number): Promise<{ getTextContent(): Promise<{ items: unknown[] }> }>
    destroy(): Promise<void>
  }> }
}

export async function extractTextRuns(pdfjs: PdfJsLike, bytes: Uint8Array): Promise<TextRun[]> {
  // pdf.js transfere o buffer para o worker; usa uma cópia para manter o original intacto.
  const doc = await pdfjs.getDocument({ data: bytes.slice() }).promise
  const runs: TextRun[] = []
  try {
    for (let p = 1; p <= doc.numPages; p++) {
      const page = await doc.getPage(p)
      const content = await page.getTextContent()
      for (const raw of content.items) {
        const item = raw as { str?: string; transform?: number[]; width?: number }
        if (!item.str || !item.transform) continue
        const [a, b, , , x, y] = item.transform
        runs.push({ page: p - 1, str: item.str, x, y, width: item.width ?? 0, size: Math.hypot(a, b) })
      }
    }
  } finally {
    await doc.destroy()
  }
  return runs
}
