// Shrinks a Jira "all fields" CSV export to only the columns the app reads, in the
// browser, before upload. A 100 MB export is mostly descriptions, custom fields and
// attachments the app never uses. Used by the Data page and by test/csv-trim.test.js.
(function (root) {
  class CsvTrimError extends Error {}

  // Yields one array of fields per CSV row: quotes, "" inside quotes, line breaks inside
  // quotes, CRLF and BOM. Uses indexOf/slice instead of char-by-char so big files are fast.
  function* rows(text) {
    const n = text.length;
    let i = text.charCodeAt(0) === 0xfeff ? 1 : 0;
    while (i < n) {
      const row = [];
      for (;;) {
        let field = "";
        if (text[i] === '"') {
          let j = i + 1;
          for (;;) {
            const q = text.indexOf('"', j);
            if (q === -1) throw new CsvTrimError("The CSV file ends inside a quoted value (file is cut off or broken)");
            field += text.slice(j, q);
            if (text[q + 1] === '"') { field += '"'; j = q + 2; } else { i = q + 1; break; }
          }
        }
        let j = i;
        while (j < n && text[j] !== "," && text[j] !== "\n" && text[j] !== "\r") j++;
        field += text.slice(i, j);
        i = j;
        row.push(field);
        if (text[i] === ",") { i++; continue; }
        if (text[i] === "\r") i++;
        if (text[i] === "\n") i++;
        break;
      }
      if (row.length > 1 || row[0] !== "") yield row;
    }
  }

  const cell = v => (/[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);

  // Keeps every column whose header matches one of `keep` (case-insensitive; repeated
  // columns like Comment are all kept). Returns the smaller CSV text and column counts.
  function trimCsv(text, keep) {
    const want = new Set(keep.map(k => k.toLowerCase()));
    const it = rows(text);
    const first = it.next();
    if (first.done) return { text: "", kept: 0, total: 0, rows: 0 };
    const header = first.value;
    const idx = header.map((h, i) => (want.has(h.trim().toLowerCase()) ? i : -1)).filter(i => i >= 0);
    const out = [idx.map(i => cell(header[i])).join(",")];
    for (const r of it) out.push(idx.map(i => cell(r[i] ?? "")).join(","));
    return { text: out.join("\r\n"), kept: idx.length, total: header.length, rows: out.length - 1 };
  }

  if (typeof module === "object" && module.exports) module.exports = { trimCsv, CsvTrimError };
  else root.trimCsv = trimCsv;
})(this);
