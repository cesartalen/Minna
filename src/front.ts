type Value = string | number | boolean | string[] | null | undefined;

/** In quotes only when it would be read as something else without them, by Minna or by other programs that read YAML. */
function quoted(value: unknown, listed = false): string {
  const s = String(value).replace(/\s*[\r\n]\s*/g, " ");
  if (s && s === s.trim() && !/^[-?:]( |$)|^[[\]{}&*!|>%@`"'#,]|: |:$| #/.test(s) && !(listed && /[,[\]{}]/.test(s))) return s;
  return s.includes("'") && !/["\\]/.test(s) ? `"${s}"` : `'${s.replaceAll("'", "''")}'`;
}

/** The text of a note with this in its front matter, and every other byte as it was. null, undefined: without it. */
export function set(text: string, key: string, value: Value): string {
  if (!/^[\p{L}\p{N}_][\p{L}\p{N}_ -]*$/u.test(key) || key !== key.trim()) throw { code: "name", message: `“${key}” cannot be a name in front matter` };
  const line = value == null ? null : `: ${Array.isArray(value) ? `[${value.map((v) => quoted(v, true)).join(", ")}]` : quoted(value)}`;
  const [all = "", mark = "", first, inside = "", last] = /^(\ufeff?)(---[ \t]*\r?\n)((?:[^]*?\r?\n)??)(---[ \t]*(?:\r?\n|$))/.exec(text) ?? [];
  if (!first) {
    const [bom] = /^\ufeff?/.exec(text)!;
    const nl = /\r?\n/.exec(text)?.[0] ?? "\n";
    return line === null ? text : `${bom}---${nl}${key}${line}${nl}---${nl}${text.slice(bom.length)}`;
  }
  let there = false;
  // In any letters, in quotes or not, with all the lines that belong to it, and each time it is there.
  const now = inside.replace(new RegExp(`^(?:(${key})|(["'])${key}\\2)[ \\t]*:[^\\r\\n]*((?:(?:\\r?\\n[ \\t]*)*\\r?\\n(?:[ \\t]+\\S|-[ \\t])[^\\r\\n]*)*)(\\r?\\n)`, "gimu"), (_, own, _quote, _more, nl) => {
    if (line === null || there) return (there = true) && "";
    there = true;
    return `${own ?? key}${line}${nl}`;
  });
  const rest = text.slice(all.length);
  if (there) return now || line !== null ? mark + first + now + last + rest : mark + rest;
  return line === null ? text : `${mark}${first}${inside}${key}${line}${first.endsWith("\r\n") ? "\r\n" : "\n"}${last}${rest}`;
}
