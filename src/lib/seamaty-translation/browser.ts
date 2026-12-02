import fontUrl from '@fontsource/noto-serif/files/noto-serif-latin-700-normal.woff?url'
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
import { extractTextRuns } from './extract.ts'
import { looksLikeSeamatyReport, planTranslation, type TranslationPlan } from './plan.ts'

export interface TranslatedReport {
  file: File
  bytes: Uint8Array
  plan: TranslationPlan
}

export class NotSeamatyReportError extends Error {
  constructor() { super('Este PDF não parece um laudo da Seamaty.') }
}

let pdfjsPromise: Promise<typeof import('pdfjs-dist')> | null = null
export function loadPdfJs() {
  pdfjsPromise ??= import('pdfjs-dist').then(pdfjs => {
    pdfjs.GlobalWorkerOptions.workerSrc = workerUrl
    return pdfjs
  })
  return pdfjsPromise
}

let fontPromise: Promise<ArrayBuffer> | null = null
function loadFont() {
  fontPromise ??= fetch(fontUrl).then(r => {
    if (!r.ok) throw new Error('Fonte do laudo indisponível')
    return r.arrayBuffer()
  }).catch(err => { fontPromise = null; throw err })
  return fontPromise
}

export function translatedName(name: string) {
  // Reenvio de um PDF já traduzido não acumula sufixos ("- PT - PT").
  const base = name.replace(/\.pdf$/i, '').replace(/(\s*-\s*PT)+$/i, '').replace(/_traduzido$/i, '')
  return `${base} - PT.pdf`
}

export class TranslatorUnavailableError extends Error {
  constructor() { super('Não foi possível carregar o tradutor. Atualize a página e tente de novo.') }
}

export async function translateSeamatyFile(file: File): Promise<TranslatedReport> {
  const original = new Uint8Array(await file.arrayBuffer())
  let runs
  let font: ArrayBuffer
  let renderTranslation: typeof import('./render.ts').renderTranslation
  try {
    const [pdfjs, fontBytes, render] = await Promise.all([loadPdfJs(), loadFont(), import('./render.ts')])
    font = fontBytes
    renderTranslation = render.renderTranslation
    runs = await extractTextRuns(pdfjs, original)
  } catch (err) {
    console.warn('SEAMATY_TRANSLATOR_LOAD_FAILURE', err)
    // Falha de rede/worker: libera o cache para a próxima tentativa recarregar tudo.
    pdfjsPromise = null
    if (err instanceof Error && /password|invalid pdf|corrupt/i.test(err.message)) throw new Error('Não foi possível ler este PDF.')
    throw new TranslatorUnavailableError()
  }
  if (!looksLikeSeamatyReport(runs)) throw new NotSeamatyReportError()
  const plan = planTranslation(runs)
  const bytes = await renderTranslation(original, plan, font)
  const out = new File([bytes as BlobPart], translatedName(file.name), { type: 'application/pdf' })
  return { file: out, bytes, plan }
}
