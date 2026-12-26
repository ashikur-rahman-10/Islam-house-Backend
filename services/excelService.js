// exceljs is loaded lazily so the API starts (and tests run) even before it is installed
export async function reportToXlsx(title, report) {
  const ExcelJS = (await import('exceljs')).default;
  const wb = new ExcelJS.Workbook();
  const sum = wb.addWorksheet('Summary');
  sum.columns = [{ header: title, key: 'k', width: 34 }, { header: 'Value', key: 'v', width: 20 }];
  for (const [k, v] of Object.entries(report.summary || {})) sum.addRow({ k, v });
  (report.notes || []).forEach((n) => sum.addRow({ k: n }));
  sum.getRow(1).font = { bold: true };
  for (const [name, rows] of Object.entries(report.tables || {})) {
    const ws = wb.addWorksheet(name.slice(0, 30));
    if (!rows.length) continue;
    // database ids mean nothing to a reader and would show as objects
    const keys = Object.keys(rows[0]).filter((k) => !/(^_id$|Id$)/.test(k));
    ws.columns = keys.map((key) => ({ header: key, key, width: 18 }));
    rows.forEach((r) => ws.addRow(Object.fromEntries(keys.map((k) => [k, r[k]]))));
    ws.getRow(1).font = { bold: true };
  }
  return wb.xlsx.writeBuffer();
}
