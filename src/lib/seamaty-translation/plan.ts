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
const PERCENT_BAR_LEFT = 298.9 // início da barra marrom da direita
const PERCENT_BAR_RIGHT = 565.35

/** Retângulo que envolve todos os textos, de xFrom até xTo. */
function bandOf(group: TextRun[], xFrom: number, xTo: number, color: Rgb) {
  const bottom = Math.min(...group.map(r => r.y - r.size * 0.3))
  const top = Math.max(...group.map(r => r.y + r.size))
  return { x: xFrom, y: bottom, w: xTo - xFrom, h: top - bottom, color }
}

function isCellPage(runs: TextRun[]) {
  return runs.some(r => r.str.startsWith('Concentração:'))
}

const isNumeric = (s: string) => /^[\d.,:<>E+-]+$/.test(s)

// Partes dos rótulos em inglês das páginas de células ("Heinz", "Body#", "PLT", "Clumps"...).
const CELL_KEY_PARTS = new Set(Object.keys(CELL_LABELS).flatMap(k => k.split(' ')))

function planTablePage(page: number, runs: TextRun[], plan: TranslationPlan) {
  const header = runs.find(r => r.str.trim() === 'Ensaio')
  if (!header) return
  // A coluna "Resultado" começa em ~200 no hemograma e em ~168 na bioquímica.
  const resultHeader = runs.find(r => r.str.trim() === 'Resultado' && Math.abs(r.y - header.y) <= 3)
  const columnEnd = resultHeader ? resultHeader.x - 4 : TABLE_LABEL_COLUMN_END
  // Na bioquímica, "Interpretação relatório" e o rodapé ficam logo abaixo da tabela.
  const tableEnd = runs.find(r => r.str.trim() === 'Interpretação relatório' && r.y < header.y)
  const bottom = Math.max(FOOTER_TOP, tableEnd ? tableEnd.y + 5 : 0)
  const column = runs.filter(r => r.x < TABLE_LABEL_MAX_X && r.y < header.y - 5 && r.y > bottom && r.str.trim() && !isNumeric(r.str.trim()))
  const known = column.filter(r => TABLE_LABELS[r.str.trim()] !== undefined)
  // Textos na mesma linha de um rótulo conhecido são camadas de outra tradução: serão cobertos.
  const sameRow = (a: TextRun, b: TextRun) => Math.abs(a.y - b.y) <= 3
  for (const run of column) {
    if (known.includes(run)) continue
    if (!known.some(k => sameRow(k, run))) plan.unknown.push({ page, label: run.str.trim() })
  }
  for (const run of known) {
    const key = run.str.trim()
    const pt = TABLE_LABELS[key]
    const layered = column.filter(r => r !== run && sameRow(r, run))
    if (pt === key && !layered.length) continue
    plan.ops.push({
      page, source: key,
      covers: [bandOf([run, ...layered], run.x - 1, columnEnd, WHITE)],
      lines: [{ text: pt, x: run.x, y: run.y, size: run.size, maxWidth: columnEnd - run.x, color: BLACK }],
    })
  }
}

function planCellPage(page: number, runs: TextRun[], plan: TranslationPlan) {
  // Rótulos no quadro à esquerda; alguns ocupam 2 linhas ("Heinz" / "Body#").
  const box = runs
    .filter(r => r.x < CELL_BOX_RIGHT && r.y > FOOTER_TOP && r.y < 600 && r.size <= 10 && r.str.trim() && !r.str.startsWith('Concentração:'))
    .sort((a, b) => b.y - a.y)
  const keyRuns = box.filter(r => CELL_KEY_PARTS.has(r.str.trim()))
  const groups: TextRun[][] = []
  for (const run of keyRuns) {
    const last = groups.at(-1)
    const prev = last?.at(-1)
    if (last && prev && prev.y - run.y <= CELL_LINE_GAP + 1.5) last.push(run)
    else groups.push([run])
  }
  const near = (group: TextRun[], r: TextRun) => r.y <= group[0].y + 8 && r.y >= group[group.length - 1].y - 8
  for (const run of box) {
    if (!keyRuns.includes(run) && !groups.some(g => near(g, run))) plan.unknown.push({ page, label: run.str.trim() })
  }
  for (const group of groups) {
    const key = group.map(r => r.str.trim()).join(' ')
    const pt = CELL_LABELS[key]
    if (!pt) { plan.unknown.push({ page, label: key }); continue }
    const layered = box.filter(r => !group.includes(r) && near(group, r))
    const midY = (group[0].y + group[group.length - 1].y) / 2
    const centerX = (CELL_BOX_LEFT + CELL_BOX_RIGHT) / 2
    const firstY = midY + ((pt.length - 1) * CELL_LINE_GAP) / 2
    plan.ops.push({
      page, source: key,
      covers: [bandOf([...group, ...layered], CELL_BOX_LEFT + 0.5, CELL_BOX_RIGHT - 0.3, WHITE)],
      lines: pt.map((text, i) => ({
        text, centerX, y: firstY - i * CELL_LINE_GAP, size: group[0].size,
        maxWidth: CELL_BOX_RIGHT - CELL_BOX_LEFT - 4, color: BLACK,
      })),
    })
  }

  // "Percentual:0.19 Nst#/WBC" na barra marrom; a barra é coberta até o fim.
  const bar = runs.filter(r => r.x >= PERCENT_BAR_LEFT - 1 && r.y > FOOTER_TOP && r.str.trim())
  const parse = (run: TextRun) => {
    const m = /^Percentual:\s*(\S+)\s+(.+)\/(.+)$/.exec(run.str.trim())
    if (!m) return null
    return { value: m[1], raw: `${m[2].trim()}/${m[3].trim()}`, a: cellLabelInline(m[2].trim()), b: cellLabelInline(m[3].trim()) }
  }
  for (const run of bar) {
    const p = parse(run)
    if (!p) continue
    const { a, b } = p
    if (!a || !b) {
      // Outra tradução já aplicada na mesma barra não é parâmetro desconhecido.
      const original = bar.some(o => o !== run && Math.abs(o.y - run.y) <= 6 && !!parse(o)?.a && !!parse(o)?.b)
      if (!original) plan.unknown.push({ page, label: p.raw })
      continue
    }
    plan.ops.push({
      page, source: run.str.trim(),
      covers: [{ x: PERCENT_BAR_LEFT + 0.5, y: run.y - 6.4, w: PERCENT_BAR_RIGHT - PERCENT_BAR_LEFT - 0.5, h: 18.8, color: SEAMATY_BROWN }],
      lines: [{ text: `Percentual:${p.value} ${a}/${b}`, x: run.x, y: run.y, size: run.size, maxWidth: PERCENT_BAR_RIGHT - run.x, color: WHITE }],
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

/** Confere se o PDF parece um laudo Seamaty ("Teste de sangue" ou bioquímica "RESULTADO"). */
export function looksLikeSeamatyReport(runs: TextRun[]): boolean {
  const text = new Set(runs.map(r => r.str.trim()))
  return text.has('Ensaio') && (text.has('Teste de sangue') || text.has('WBC') || text.has('RESULTADO'))
}
