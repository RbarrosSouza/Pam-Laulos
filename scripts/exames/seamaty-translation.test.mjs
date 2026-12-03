import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib'
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs'
import { planTranslation, looksLikeSeamatyReport, SEAMATY_BROWN, WHITE } from '../../src/lib/seamaty-translation/plan.ts'
import { renderTranslation } from '../../src/lib/seamaty-translation/render.ts'
import { extractTextRuns } from '../../src/lib/seamaty-translation/extract.ts'
import { TABLE_LABELS } from '../../src/lib/seamaty-translation/dictionary.ts'

const require = createRequire(import.meta.url)
const fontBytes = readFileSync(require.resolve('@fontsource/noto-serif/files/noto-serif-latin-700-normal.woff'))

const run = (page, str, x, y, size = 9) => ({ page, str, x, y, size, width: str.length * size * 0.55 })

// Coordenadas reais do laudo Seamaty "Teste de sangue" (A4, pontos PDF).
const tablePage = [
  run(0, 'Teste de sangue', 28.4, 606.3, 20),
  run(0, 'Ensaio', 95.8, 576.5, 10),
  run(0, 'WBC', 28.7, 554.2, 10),
  run(0, '15.41', 211.1, 554.7),
  run(0, 'Neu#', 39.2, 535.1),
  run(0, 'Seg-N%(WBC)', 39.2, 344.1),
  run(0, 'RDW-CV', 39.2, 426.8),
  run(0, 'Endereço do hospital', 39, 32.4, 5.5),
]
const cellPage = [
  run(1, 'Teste de sangue', 28.4, 606.3, 20),
  run(1, 'Nst#', 47.5, 321.5),
  run(1, 'Concentração:0.03', 89, 321.5),
  run(1, 'Percentual:0.19 Nst#/WBC', 301.9, 321.5),
  run(1, 'PLT', 48.9, 456.7),
  run(1, 'Clumps', 40.2, 446.7),
  run(1, 'Concentração:0.59', 89, 451.7),
  run(1, 'Percentual:0.29 PLT Clumps/PLT', 301.9, 451.7),
]

test('traduz a coluna Ensaio e ignora valores, cabeçalho e rodapé', () => {
  const plan = planTranslation(tablePage)
  const sources = plan.ops.map(op => op.source)
  assert.deepEqual(sources, ['WBC', 'Neu#', 'Seg-N%(WBC)'])
  assert.deepEqual(plan.unknown, [])
  const wbc = plan.ops[0]
  assert.equal(wbc.lines[0].text, 'Leucócitos (WBC)')
  assert.equal(wbc.lines[0].x, 28.7)
  assert.equal(wbc.lines[0].y, 554.2)
  assert.equal(wbc.lines[0].size, 10)
  assert.deepEqual(wbc.covers[0].color, WHITE)
  // A cobertura nunca invade a coluna Resultado (~200 pt).
  for (const op of plan.ops) for (const c of op.covers) assert.ok(c.x + c.w < 200)
})

test('parâmetro desconhecido é sinalizado, não descartado em silêncio', () => {
  const plan = planTranslation([...tablePage, run(0, 'XYZ', 39.2, 300)])
  assert.deepEqual(plan.unknown, [{ page: 0, label: 'XYZ' }])
})

test('páginas de células: rótulo de 2 linhas e barra marrom', () => {
  const plan = planTranslation(cellPage)
  assert.deepEqual(plan.unknown, [])
  const clumps = plan.ops.find(op => op.source === 'PLT Clumps')
  assert.ok(clumps, 'PLT + Clumps devem formar um único rótulo')
  assert.deepEqual(clumps.lines.map(l => l.text), ['Agregados', 'plaquetários'])
  assert.equal(clumps.covers.length, 1)
  assert.ok(clumps.covers[0].y <= 446.7 - 2 && clumps.covers[0].y + clumps.covers[0].h >= 456.7 + 8, 'cobre as duas linhas')
  const pct = plan.ops.find(op => op.source === 'Percentual:0.19 Nst#/WBC')
  assert.equal(pct.lines[0].text, 'Percentual:0.19 Bastonetes/Leucócitos')
  assert.deepEqual(pct.covers[0].color, SEAMATY_BROWN)
  assert.deepEqual(pct.lines[0].color, WHITE)
  assert.ok(plan.ops.every(op => !op.source.startsWith('Concentração')))
})

test('PDF já traduzido por outra ferramenta: camada antiga é coberta, não vira "sem tradução"', () => {
  const layered = [
    ...tablePage,
    run(0, 'Leucócitos Totais (WBC)', 28.7, 554.2, 10),
    run(0, 'Segmentados/Leuc. (Seg-N%)', 39.2, 344.1),
    ...cellPage,
    run(1, 'Bastonetes', 39, 325.7, 7.8),
    run(1, '(Nst#)', 46, 317.4, 7.8),
    run(1, 'Percentual: 0.19% Bastonetes / Leucócitos', 301.9, 321.5),
    run(1, 'Corp. Heinz', 36.9, 452, 7.8),
  ]
  const plan = planTranslation(layered)
  assert.deepEqual(plan.unknown, [])
  const wbc = plan.ops.find(op => op.source === 'WBC')
  // Cobre a coluna inteira do nome, apagando o texto antigo mais comprido.
  assert.ok(wbc.covers[0].x <= 28.7 && wbc.covers[0].x + wbc.covers[0].w >= 195)
  const nst = plan.ops.find(op => op.source === 'Nst#')
  assert.ok(nst.covers[0].y <= 317.4 - 2 && nst.covers[0].y + nst.covers[0].h >= 325.7 + 7)
  const pct = plan.ops.find(op => op.source === 'Percentual:0.19 Nst#/WBC')
  assert.ok(pct.covers[0].x + pct.covers[0].w >= 565, 'a barra é coberta até o fim')
})

test('reenviar o próprio PDF traduzido gera o mesmo resultado, sem duplicar', () => {
  const ours = [...tablePage, run(0, 'Leucócitos (WBC)', 28.7, 554.2, 10), run(0, 'Neutrófilos #', 39.2, 535.1)]
  const plan = planTranslation(ours)
  assert.deepEqual(plan.unknown, [])
  assert.equal(plan.ops.filter(op => op.source === 'WBC').length, 1)
})

test('todo rótulo do dicionário cabe na coluna sem fonte menor que 7 pt', async () => {
  const doc = await PDFDocument.create()
  const { default: fontkit } = await import('@pdf-lib/fontkit')
  doc.registerFontkit(fontkit)
  const font = await doc.embedFont(fontBytes)
  for (const text of Object.values(TABLE_LABELS)) {
    assert.ok(font.widthOfTextAtSize(text, 7) <= 196 - 39.2, `"${text}" não cabe`)
  }
})

test('PDF sintético: valores preservados e rótulos em português', async () => {
  const doc = await PDFDocument.create()
  const helv = await doc.embedFont(StandardFonts.HelveticaBold)
  for (const pageRuns of [tablePage, cellPage]) {
    const page = doc.addPage([595.3, 841.9])
    if (pageRuns === cellPage) page.drawRectangle({ x: 298.9, y: 314.5, width: 266.45, height: 19.85, color: rgb(...SEAMATY_BROWN) })
    for (const r of pageRuns) page.drawText(r.str, { x: r.x, y: r.y, size: r.size, font: helv })
  }
  const original = await doc.save()

  const runs = await extractTextRuns(pdfjs, original)
  assert.ok(looksLikeSeamatyReport(runs))
  const plan = planTranslation(runs)
  assert.deepEqual(plan.unknown, [])
  const translated = await renderTranslation(original, plan, fontBytes)

  const after = (await extractTextRuns(pdfjs, translated)).map(r => r.str)
  for (const expected of ['Leucócitos (WBC)', 'Neutrófilos #', 'Segmentados % (leucócitos)', 'Bastonetes', 'Agregados', 'plaquetários', 'Percentual:0.19 Bastonetes/Leucócitos']) {
    assert.ok(after.includes(expected), `faltou "${expected}"`)
  }
  // Valores e textos já em português continuam no documento.
  for (const kept of ['15.41', 'Concentração:0.03', 'Concentração:0.59', 'RDW-CV']) assert.ok(after.includes(kept), `sumiu "${kept}"`)
  const out = await PDFDocument.load(translated)
  assert.equal(out.getPageCount(), 2)
})

// Coordenadas reais do laudo Seamaty de bioquímica ("RESULTADO").
const bioPage = [
  run(0, 'RESULTADO', 244.8, 758.2, 18),
  run(0, 'Nome animal:Nine', 38, 732.1),
  run(0, 'Ensaio', 38, 645.3, 10),
  run(0, 'Resultado', 168.1, 645.3, 10),
  run(0, 'Órgão', 479.8, 645.3, 10),
  ...['ALB', 'TP', 'GLOB', 'A/G', 'TB', 'ALT', 'ALP', 'CHE', 'AMY', 'Crea', 'UA', 'UREA', 'U/C', 'GLU', 'K'].map((s, i) => run(0, s, 38, 630.3 - i * 14.8)),
  run(0, 'Na', 38, 397.5),
  run(0, '2.8 g/dL', 168.1, 630.3),
  run(0, 'Interpretação relatório', 38, 369.9, 10),
  run(0, 'Ensaio', 38, 352.9, 10),
  run(0, '*Este relatório é responsável apenas pela amostra de teste.', 38, 333.9, 10),
  run(0, 'Endereço hospital:Rua X', 38, 317.9, 10),
]

test('bioquímica: reconhece o laudo, traduz os 16 parâmetros e respeita a coluna Resultado', () => {
  assert.ok(looksLikeSeamatyReport(bioPage))
  const plan = planTranslation(bioPage)
  assert.deepEqual(plan.unknown, [], 'rodapé e "Interpretação relatório" não são parâmetros')
  assert.equal(plan.ops.length, 16)
  assert.equal(plan.ops.find(op => op.source === 'ALT').lines[0].text, 'ALT (TGP)')
  for (const op of plan.ops) assert.ok(op.covers[0].x + op.covers[0].w < 168, `${op.source} invade Resultado`)
})

test('rótulos da bioquímica cabem na coluna estreita sem fonte menor que 7 pt', async () => {
  const doc = await PDFDocument.create()
  const { default: fontkit } = await import('@pdf-lib/fontkit')
  doc.registerFontkit(fontkit)
  const font = await doc.embedFont(fontBytes)
  for (const key of ['ALB', 'TP', 'GLOB', 'A/G', 'TB', 'ALT', 'ALP', 'CHE', 'AMY', 'Crea', 'UA', 'UREA', 'U/C', 'GLU', 'K', 'Na']) {
    assert.ok(font.widthOfTextAtSize(TABLE_LABELS[key], 7) <= 164 - 38, `"${TABLE_LABELS[key]}" não cabe`)
  }
})
