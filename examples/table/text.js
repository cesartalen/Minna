// The properties of a note: the lines between two `---` at its top. A change is made in the lines of that property, and nowhere else.

const FIELD = /^([\p{L}\p{N}_][\p{L}\p{N}_ -]*):(?!\/\/)(.*)$/u;
const ITEM = /^(\s*[-*+] )(.*)$/;
export const isName = (name) => FIELD.test(`${name}:`);

/** Without quotes, and which they were. */
function bare(value) {
  const text = value.trim();
  const quote = /^(["'])(.*)\1$/s.exec(text);
  if (!quote) return { text, quote: "" };
  const [, sign, inside] = quote;
  const rest = inside.replaceAll(sign === '"' ? '\\"' : "''", "");
  if (rest.includes(sign)) return { text, quote: "" }; // `"One" and "two"` only begins and ends with them
  return { text: inside.replaceAll(sign === '"' ? '\\"' : "''", sign), quote: sign };
}
/** `a, "b, c", [[d, e]]` */
const parts = (list) => (list.match(/\s*(?:"(?:\\"|[^"])*"|'(?:''|[^'])*'|\[\[.*?\]\]|[^,])+/g) ?? []).map((s) => s.trim()).filter(Boolean);
const listed = (value) => /^\[(?!\[)(.*)\]$/s.exec(value)?.[1] ?? /^\[(\[\[.*\]\])\]$/s.exec(value)?.[1];

function quoted(text, quote, inList) {
  const odd = !text || /^[\s\-?:,[\]{}#&*!|>'"%@`]|: |:$| #|\s$/.test(text) || (inList && /[,[\]"']/.test(text));
  if (!quote && (!odd || /^-[\d.]+$/.test(text))) return text;
  const sign = quote || (/["\\]/.test(text) ? "'" : '"');
  if (sign === '"' && /\\/.test(text)) return quoted(text, "'", inList);
  return sign === '"' ? `"${text.replaceAll('"', '\\"')}"` : `'${text.replaceAll("'", "''")}'`;
}

/** Several values on one line, for a person to write in, and back again. Those with a comma or a quote in them have quotes around them. */
export const join = (list) => list.map((v) => (!/^\[\[[^\]"']*\]\]$/.test(v) && /[,"'\\]|^\[|^\s|\s$/.test(v) ? quoted(v, "", true) : v)).join(", ");
export const split = (text) => parts(text).map((s) => bare(s).text).filter(Boolean);

/** Where a property is: `{ lines, end, at, to, value, items }`. `at` is -1 if there is none, `end` the line that ends the properties, or -1. */
function seek(text, name) {
  const lines = text.match(/[^\n]*\n|[^\n]+$/g) ?? [];
  const line = (i) => lines[i].replace(/\r?\n$/, "");
  let end = -1;
  if (lines.length && line(0).replace("\ufeff", "").trimEnd() === "---") end = lines.findIndex((_, i) => i && line(i).trimEnd() === "---");
  const found = { lines, end, at: -1, to: -1, value: "", items: [], odd: false };
  let mine = false;
  for (let i = 1; i < end; i++) {
    const field = FIELD.exec(line(i));
    if (field) {
      mine = field[1].trim().toLowerCase() === name.toLowerCase();
      if (!mine) continue;
      if (found.at >= 0) found.odd = true; // twice
      Object.assign(found, { at: i, to: i + 1, value: field[2].trim() });
    } else if (mine && ITEM.test(line(i))) {
      found.items.push(i);
      if (found.to !== i) found.odd = true;
      found.to = i + 1;
    } else if (mine && line(i).trim()) found.odd = true; // over several lines, in a way that is not known here
  }
  return found;
}

/** What a property says, as somebody would write it: a text, or a list of them. undefined if the note has none. */
export function read(text, name) {
  const { at, value, items, lines } = seek(text, name);
  if (at < 0) return;
  if (items.length) return items.map((i) => bare(ITEM.exec(lines[i].trimEnd())[2]).text);
  const list = listed(value);
  return list === undefined ? bare(value).text : parts(list).map((s) => bare(s).text);
}

/** The note with another value of a property. "" or [] leaves its name with nothing after it. */
export function write(text, name, value) {
  const { lines, end, at, to, value: old, items, odd } = seek(text, name);
  if (odd) throw new Error(`“${name}” is written in a way that a table cannot change. Open the note`);
  if (/[\r\n]/.test(`${value}`)) throw new Error("a value is on one line");
  const eol = /\r?\n/.exec(text)?.[0] ?? "\n";
  const list = Array.isArray(value) && value.map((v) => v.trim()).filter(Boolean);
  const none = list ? !list.length : !value.trim();
  const inline = () => (list ? (list.length ? `[${list.map((v) => quoted(v, "", true)).join(", ")}]` : "") : none ? "" : quoted(value.trim(), old && !listed(old) ? bare(old).quote : ""));
  if (at < 0) {
    if (none) return text;
    const line = `${name}: ${inline()}${eol}`;
    if (end > 0) return lines.toSpliced(end, 0, line).join("");
    const mark = text.startsWith("\ufeff") ? "\ufeff" : "";
    return `${mark}---${eol}${line}---${eol}${text.slice(mark.length)}`;
  }
  const now = read(text, name);
  if (JSON.stringify(list || value.trim()) === JSON.stringify(now)) return text;
  const [, label, room] = /^([^:]*:)([ \t]*)/.exec(lines[at]);
  const own = /\r?\n$/.exec(lines[at])?.[0] ?? "";
  if (list && items.length) {
    // Below each other they stay so, and those that are kept stay as they were written.
    const left = items.map((i) => lines[i]);
    const lead = ITEM.exec(left[0].trimEnd())?.[1] ?? "- ";
    const next = list.map((v) => {
      const i = left.findIndex((l) => l !== undefined && bare(ITEM.exec(l.trimEnd())[2]).text === v);
      return i < 0 ? lead + quoted(v, "", true) + eol : left.splice(i, 1)[0];
    });
    return lines.toSpliced(at + 1, items.length, ...next).join("");
  }
  return lines.toSpliced(at, to - at, label + (none ? "" : (room || " ") + inline()) + own).join("");
}
