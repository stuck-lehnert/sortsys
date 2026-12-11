const unitKey = (value: string) =>
  value.normalize("NFKC").toLocaleLowerCase("de-DE").replace(/\s+/gu, " ");

// GAEB DA XML 3.4 (2026-09), Abschnitt 12.1, empfiehlt die STLB-Bau-Einheiten:
// https://www.gaeb.de/wp-content/uploads/2026/12/Fachdokumentation_GAEB-DA-XML_3.4_2026-09.pdf#page=89
// Tabelle der Abrechnungseinheiten und kombinierten Einheiten (STLB-Bau, Mai 2024):
// https://www.gaeb.de/wp-content/uploads/2024/05/2024-05_AE_in_STLB-Bau.pdf
// Der Editor und neu geschriebene GAEB-Felder verwenden hochgestellte Exponenten.
const unitGroups: Record<string, string[]> = {
  h: ["std.", "stunde", "stunden", "hour", "hours", "hr", "hrs"],
  d: ["tag", "tage", "day", "days"],
  Wo: ["woche", "wochen", "week", "weeks"],
  Mt: ["monat", "monate", "month", "months"],
  a: ["jahr", "jahre", "year", "years"],
  kg: ["kilogramm", "kilogram", "kilograms"],
  t: ["tonne", "tonnen", "tonnes"],
  cm: ["zentimeter", "centimeter", "centimetre"],
  "cm²": ["cm^2", "cm 2", "qcm", "quadratzentimeter"],
  m: ["lfm", "lfdm", "lfd.m", "lfd. m", "lfd m", "mtr", "mtr.", "meter", "metre", "metres", "meters", "laufender meter", "laufende meter"],
  "m²": ["m^2", "m 2", "qm", "quadratmeter"],
  "m³": ["m^3", "m 3", "cbm", "kubikmeter"],
  l: ["liter", "litre", "litres", "liters"],
  St: ["stück", "stueck", "stücke", "stuecke", "st.", "stck", "stck.", "stk", "stk.", "pc", "pcs", "piece", "pieces"],
  psch: ["pausch.", "pauschal", "pauschale"],
};

const compositeUnits = [
  "mh", "md", "mWo", "mMt", "ma", "m²d", "m²Wo", "m²Mt",
  "m³d", "m³Wo", "m³Mt", "Sth", "Std", "StWo", "StMt", "td", "tWo", "tMt",
];
const aliases = new Map(
  Object.entries(unitGroups).flatMap(([unit, spellings]) =>
    [unit, ...spellings].map((spelling) => [unitKey(spelling), unit] as const),
  ).concat(compositeUnits.map((unit) => [unitKey(unit), unit] as const)),
);

export function normalizeGaebUnit(input: string): string {
  const value = input.trim();
  return aliases.get(unitKey(value)) ?? value;
}

/** QU allows four Unicode characters. Unknown units are never truncated. */
export function gaebUnit(input: string): string {
  const unit = normalizeGaebUnit(input);
  if (Array.from(unit).length > 4) throw new Error("unit-too-long");
  return unit;
}
