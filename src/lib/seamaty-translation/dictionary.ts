// Dicionário fixo dos parâmetros do analisador Seamaty (laudo "Teste de sangue").
// Tradução determinística: nenhum valor do exame passa por IA ou é reescrito.
// Para incluir um parâmetro novo, adicione a chave exatamente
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

  // Bioquímica (laudo "RESULTADO")
  'ALB': 'Albumina (ALB)',
  'TP': 'Proteínas totais (TP)',
  'GLOB': 'Globulinas (GLOB)',
  'A/G': 'Relação A/G',
  'TB': 'Bilirrubina total (TB)',
  'ALT': 'ALT (TGP)',
  'ALP': 'Fosfatase alcalina (ALP)',
  'CHE': 'Colinesterase (CHE)',
  'AMY': 'Amilase (AMY)',
  'Crea': 'Creatinina',
  'UA': 'Ácido úrico',
  'UREA': 'Ureia',
  'U/C': 'Relação ureia/creatinina',
  'GLU': 'Glicose',
  'K': 'Potássio (K)',
  'Na': 'Sódio (Na)',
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
