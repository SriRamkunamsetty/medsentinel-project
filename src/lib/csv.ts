/**
 * Escapes one CSV field. Cells that start with a formula trigger (= + - @ tab CR) are prefixed
 * with an apostrophe so spreadsheet apps never execute them (CSV/formula injection).
 */
export function csvCell(value: string | number): string {
  let text = String(value);
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export function toCsv(rows: readonly (readonly (string | number)[])[]): string {
  return rows.map((row) => row.map(csvCell).join(',')).join('\r\n');
}
