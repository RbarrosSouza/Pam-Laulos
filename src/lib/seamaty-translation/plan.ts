import { CELL_LABELS, TABLE_LABELS, cellLabelInline } from './dictionary.ts'

// Coordenadas em pontos PDF (origem no canto inferior esquerdo), y = linha de base.
export interface TextRun {
  page: number // índice 0
  str: string
  x: number
  y: number
  width: number
  size: number
}

export type Rgb = readonly [number, number, number]

export interface DrawLine {
  text: string
  y: number
  size: number
  maxWidth: number
  color: Rgb
  x?: number // alinhado à esquerda
  centerX?: number // centralizado
}

export interface TranslationOp {
  page: number
  covers: { x: number; y: number; w: number; h: number; color: Rgb }[]
  lines: DrawLine[]
  source: string
}

export interface TranslationPlan {
  ops: TranslationOp[]
  unknown: { page: number; label: string }[]
}

export const WHITE: Rgb = [1, 1, 1]
export const BLACK: Rgb = [0, 0, 0]
// Cor exata das barras de "Concentração/Percentual" no laudo Seamaty.
export const SEAMATY_BROWN: Rgb = [0.462745098, 0.2, 0.0235294117]

const FOOTER_TOP = 50 // rodapé (endereço/telefone)
const TABLE_LABEL_MAX_X = 120 // coluna "Ensaio"
const TABLE_LABEL_COLUMN_END = 196 // a coluna "Resultado" começa em ~200
const CELL_BOX_LEFT = 29
const CELL_BOX_RIGHT = 86 // início da barra marrom
const CELL_LINE_GAP = 10
const PERCENT_BAR_RIGHT = 565

function coverOf(run: TextRun, color: Rgb) {
  return { x: run.x - 1, y: run.y - run.size * 0.3, w: run.width + 2, h: run.size * 1.3, color }
}

function isCellPage(runs: TextRun[]) {
  return runs.some(r => r.str.startsWith('Concentração:'))
}

function planTablePage(page: number, runs: TextRun[], plan: TranslationPlan) {
  const header = runs.find(r => r.str.trim() === 'Ensaio')
  if (!header) return
  for (const run of runs) {
    if (run.x >= TABLE_LABEL_MAX_X || run.y >= header.y - 5 || run.y <= FOOTER_TOP) continue
    const key = run.str.trim()
    if (!key || /^[\d.,:<>E+-]+$/.test(key)) continue
    const pt = TABLE_LABELS[key]
    if (pt === undefined) { plan.unknown.push({ page, label: key }); continue }
    if (pt === key) continue
    plan.ops.push({
      page, source: key,
      covers: [coverOf(run, WHITE)],
      lines: [{ text: pt, x: run.x, y: run.y, size: run.size, maxWidth: TABLE_LABEL_COLUMN_END - run.x, color: BLACK }],
    })
  }
}

function planCellPage(page: number, runs: TextRun[], plan: TranslationPlan) {
  // Rótulos no quadro à esquerda; alguns ocupam 2 linhas ("Heinz" / "Body#").
  const labels = runs
    .filter(r => r.x < CELL_BOX_RIGHT && r.y > FOOTER_TOP && r.str.trim() && !r.str.startsWith('Concentração:'))
    .filter(r => r.size <= 10 && r.y < 600)
    .sort((a, b) => b.y - a.y)
  const groups: TextRun[][] = []
  for (const run of labels) {
    const last = groups.at(-1)
    const prev = last?.at(-1)
    if (last && prev && prev.y - run.y <= CELL_LINE_GAP + 1.5) last.push(run)
    else groups.push([run])
  }
  for (const group of groups) {
    const key = group.map(r => r.str.trim()).join(' ')
    const pt = CELL_LABELS[key]
    if (!pt) { plan.unknown.push({ page, label: key }); continue }
    const midY = (group[0].y + group[group.length - 1].y) / 2
    const centerX = (CELL_BOX_LEFT + CELL_BOX_RIGHT) / 2
    const firstY = midY + ((pt.length - 1) * CELL_LINE_GAP) / 2
    plan.ops.push({
      page, source: key,
      covers: group.map(r => coverOf(r, WHITE)),
      lines: pt.map((text, i) => ({
        text, centerX, y: firstY - i * CELL_LINE_GAP, size: group[0].size,
        maxWidth: CELL_BOX_RIGHT - CELL_BOX_LEFT - 4, color: BLACK,
      })),
    })
  }

  // "Percentual:0.19 Nst#/WBC" na barra marrom.
  for (const run of runs) {
    const m = /^Percentual:\s*(\S+)\s+(.+)\/(.+)$/.exec(run.str.trim())
    if (!m) continue
    const a = cellLabelInline(m[2].trim())
    const b = cellLabelInline(m[3].trim())
    if (!a || !b) { plan.unknown.push({ page, label: `${m[2]}/${m[3]}` }); continue }
    plan.ops.push({
      page, source: run.str.trim(),
      covers: [coverOf(run, SEAMATY_BROWN)],
      lines: [{ text: `Percentual:${m[1]} ${a}/${b}`, x: run.x, y: run.y, size: run.size, maxWidth: PERCENT_BAR_RIGHT - run.x, color: WHITE }],
    })
  }
}

export function planTranslation(runs: TextRun[]): TranslationPlan {
  const plan: TranslationPlan = { ops: [], unknown: [] }
  const pages = new Map<number, TextRun[]>()
  for (const run of runs) pages.set(run.page, [...(pages.get(run.page) ?? []), run])
  for (const [page, pageRuns] of [...pages].sort((a, b) => a[0] - b[0])) {
    if (isCellPage(pageRuns)) planCellPage(page, pageRuns, plan)
    else planTablePage(page, pageRuns, plan)
  }
  return plan
}

/** Confere se o PDF parece um laudo Seamaty "Teste de sangue". */
export function looksLikeSeamatyReport(runs: TextRun[]): boolean {
  const text = new Set(runs.map(r => r.str.trim()))
  return text.has('Ensaio') && (text.has('Teste de sangue') || text.has('WBC'))
}
