// Dicionário fixo dos parâmetros do analisador Seamaty (laudo "Teste de sangue").
// Tradução determinística: nenhum valor do exame passa por IA ou é reescrito.
// Para incluir um parâmetro novo (ex.: bioquímica), adicione a chave exatamente
// como aparece no PDF original.

/** Coluna "Ensaio" das páginas de tabela. */
export const TABLE_LABELS: Readonly<Record<string, string>> = {
  // Leucograma
  'WBC': 'Leucócitos (WBC)',
  'Neu#': 'Neutrófilos #',
  'Nst#': 'Bastonetes #',
  'Seg-N#': 'Segmentados #',
  'Lym#': 'Linfócitos #',
  'Mon#': 'Monócitos #',
  'Eos#': 'Eosinófilos #',
  'Bas#': 'Basófilos #',
  'Neu%': 'Neutrófilos %',
  'Nst%(WBC)': 'Bastonetes % (leucócitos)',
  'Seg-N%(WBC)': 'Segmentados % (leucócitos)',
  'Lym%': 'Linfócitos %',
  'Mon%': 'Monócitos %',
  'Eos%': 'Eosinófilos %',
  'Bas%': 'Basófilos %',
  'Nst%(Neu)': 'Bastonetes % (neutrófilos)',
  'Seg-N%(Neu)': 'Segmentados % (neutrófilos)',

  // Eritrograma
  'RBC': 'Hemácias (RBC)',
  'Reti#': 'Reticulócitos #',
  'Macro#': 'Macrócitos #',
  'Micro#': 'Micrócitos #',
  'Heinz Body#': 'Corpúsculos de Heinz #',
  'Reti%': 'Reticulócitos %',
  'Macro%': 'Macrócitos %',
  'Micro%': 'Micrócitos %',
  'Heinz Body%': 'Corpúsculos de Heinz %',
  'NRBC#': 'Eritroblastos #',
  'NRBC%': 'Eritroblastos %',
  'Hb': 'Hemoglobina (Hb)',
  'HGB': 'Hemoglobina (HGB)',
  'MCV': 'VCM',
  'HCT': 'Hematócrito',
  'RDW-CV': 'RDW-CV',
  'RDW-SD': 'RDW-SD',
  'MCH': 'HCM',
  'MCHC': 'CHCM',

  // Plaquetograma
  'PLT': 'Plaquetas (PLT)',
  'MPV': 'VPM',
  'PCT': 'Plaquetócrito',
  'PDW': 'PDW',
  'P-LCC': 'Plaquetas grandes # (P-LCC)',
  'P-LCR': 'Plaquetas grandes % (P-LCR)',
  'PLT Clumps': 'Agregados plaquetários',
}

/** Rótulos curtos das páginas de imagens de células (quadro estreito, até 2 linhas). */
export const CELL_LABELS: Readonly<Record<string, readonly string[]>> = {
  'WBC': ['Leucócitos'],
  'Neu#': ['Neutrófilos'],
  'Nst#': ['Bastonetes'],
  'Seg-N#': ['Segmentados'],
  'Lym#': ['Linfócitos'],
  'Mon#': ['Monócitos'],
  'Eos#': ['Eosinófilos'],
  'Bas#': ['Basófilos'],
  'RBC': ['Hemácias'],
  'Reti#': ['Reticulócitos'],
  'Macro#': ['Macrócitos'],
  'Micro#': ['Micrócitos'],
  'Heinz Body#': ['Corpúsculos', 'de Heinz'],
  'NRBC#': ['Eritroblastos'],
  'PLT': ['Plaquetas'],
  'P-LCC': ['Plaquetas', 'grandes'],
  'PLT Clumps': ['Agregados', 'plaquetários'],
}

/** Nome do rótulo de célula em uma linha (usado no texto "Percentual: x A/B"). */
export function cellLabelInline(key: string): string | undefined {
  const lines = CELL_LABELS[key]
  return lines ? lines.join(' ') : undefined
}
