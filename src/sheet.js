import * as XLSX from 'xlsx';

onmessage = ({ data }) => {
  try {
    const csv = /\.(csv|tsv|tab)$/i.test(data.name);
    const bytes = new Uint8Array(data.buf);
    const book = csv
      ? XLSX.read(new TextDecoder().decode(bytes).replace(/^\uFEFF/, ''), { type: 'string', raw: true })
      : XLSX.read(bytes, { type: 'array', cellFormula: false, cellHTML: false });
    const max = 3000;
    const sheets = book.SheetNames.map((name) => {
      const all = XLSX.utils.sheet_to_json(book.Sheets[name], { header: 1, raw: false, defval: '', blankrows: true });
      const rows = all.slice(0, max).map((r) => r.slice(0, 80).map(String));
      return { name, rows, cols: rows.reduce((n, r) => Math.max(n, r.length), 1), total: all.length, more: all.length > max };
    });
    postMessage({ sheets });
  } catch (e) { postMessage({ error: `This spreadsheet could not be read: ${e.message}` }); }
};
