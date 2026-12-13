// A strict reader for the Anki text-import files the workbench writes. It is the
// test's independent check: it accepts only what the writer promises, and throws
// on anything else (a raw tab or newline in a field, an unquoted field that
// starts with = or #, a stray quote, markup other than <br> and three entities).
export interface ParsedAnki {
  headers: Record<string, string>;
  rows: string[][]; // decoded: <br> is "\n", entities are text
}

const decode = (f: string): string => {
  if (/[<&]/.test(f.replace(/<br>/g, "").replace(/&(amp|lt|gt);/g, ""))) throw new Error(`markup in field: ${f}`);
  return f.replace(/<br>/g, "\n").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
};

function readLine(line: string): string[] {
  const out: string[] = [];
  let i = 0;
  for (;;) {
    let field = "";
    if (line[i] === '"') {
      i++;
      for (;;) {
        if (i >= line.length) throw new Error(`unterminated quote: ${line}`);
        if (line[i] === '"') {
          if (line[i + 1] === '"') { field += '"'; i += 2; continue; }
          i++;
          break;
        }
        field += line[i++];
      }
      if (i < line.length && line[i] !== "\t") throw new Error(`text after closing quote: ${line}`);
    } else {
      const end = line.indexOf("\t", i);
      field = line.slice(i, end === -1 ? line.length : end);
      i += field.length;
      if (field.includes('"')) throw new Error(`stray quote in unquoted field: ${line}`);
      if (/^[=#]/.test(field)) throw new Error(`unquoted field starts with = or #: ${line}`);
    }
    if (/[\t\r\n]/.test(field)) throw new Error("raw tab or newline inside a field");
    out.push(decode(field));
    if (i >= line.length) return out;
    i++; // the tab
  }
}

export function parseAnki(text: string): ParsedAnki {
  if (text.charCodeAt(0) === 0xfeff) throw new Error("byte order mark");
  if (text.includes("\r")) throw new Error("carriage return");
  if (!text.endsWith("\n")) throw new Error("no final newline");
  const lines = text.slice(0, -1).split("\n");
  const headers: Record<string, string> = {};
  let n = 0;
  for (; n < lines.length && lines[n].startsWith("#"); n++) {
    const m = /^#([a-z ]+):(.*)$/.exec(lines[n]);
    if (!m) throw new Error(`bad header: ${lines[n]}`);
    headers[m[1]] = m[2];
  }
  for (const k of ["separator", "html", "columns", "notetype", "deck"]) if (!(k in headers)) throw new Error(`missing #${k}`);
  if (headers.separator !== "tab") throw new Error("separator must be tab");
  const columns = headers.columns.split("\t").length;
  const rows = lines.slice(n).map((l) => {
    if (l === "") throw new Error("blank line");
    const r = readLine(l);
    if (r.length !== columns) throw new Error(`expected ${columns} fields, got ${r.length}: ${l}`);
    return r;
  });
  return { headers, rows };
}
