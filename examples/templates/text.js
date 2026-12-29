// A template is an ordinary note with fields in its text:
//
//   {{title}}                          the name of the new note
//   {{date}}  {{date +7}}              2026-12-31, and a week later
//   {{date: long}}  {{time}}           in the language of the computer
//   {{ask: Who was there?}}            is asked for. The same question twice is asked once
//   {{choose: How was it? | Good | Bad}}
//
// At its top it may say `template: Meeting`, its name in the list, and `folder: Work/Meetings`, where its notes go. These two are not
// in the new note. Other fields are left as they are. What is filled in is text, and is not looked through for fields again.

const FIELD = /\{\{([^{}\n]+)\}\}/g;
const FRONT = /^\ufeff?---[ \t]*\r?\n([^]*?)(?:^|\n)---[ \t]*(?:\r?\n|$)/;
const DAY = /^\d{4}-\d\d-\d\d$/;

/** `{ kind, question?, options?, plus?, long? }`, or undefined for what is no field here. */
function fieldOf(inside, more) {
  const [, word, rest = ""] = /^([\p{L}\p{N}]+)\s*(.*)$/u.exec(inside.trim()) ?? [];
  const name = word?.toLowerCase();
  if ((name === "title" || name === "time") && !rest) return { kind: name };
  if (name === "date") {
    if (/^:\s*long$/i.test(rest)) return { kind: name, plus: 0, long: true };
    const [, plus = 0, long] = /^(?:([+-]\s*\d{1,5})\s*)?(:\s*long)?$/i.exec(rest) ?? [];
    return rest && !plus ? undefined : { kind: name, plus: Number(`${plus}`.replace(/\s/g, "")), long: !!long };
  }
  if (name === "ask" && /^:\s*\S/.test(rest)) return { kind: name, question: rest.slice(1).trim() };
  if (name === "choose" && rest.startsWith(":")) {
    const [question, ...options] = rest.slice(1).split("|").map((s) => s.trim());
    if (question && options.filter(Boolean).length) return { kind: name, question, options: options.filter(Boolean) };
  }
  if (!rest && Object.hasOwn(more, name)) return { kind: "word", text: `${more[name]}` };
}

const lineOf = (front, name) => new RegExp(`^${name}:(.*)$`, "im").exec(front)?.[1].trim().replace(/^(["'])(.*)\1$/, "$2");
const cut = (text) => { const front = FRONT.exec(text); return { front: front?.[1].replace(/\r$/, "") ?? "", body: text.slice(front?.[0].length ?? 0) }; };

/** What has to be answered: `[{ kind, question, options }]`. A title is one of them. */
export function asks(text) {
  const found = new Map();
  for (const [, inside] of text.matchAll(FIELD)) {
    const field = fieldOf(inside, {});
    if (["title", "ask", "choose"].includes(field?.kind)) found.set(field.question ?? "", found.get(field.question ?? "") ?? field);
  }
  return [...found.values()].sort((a, b) => (b.kind === "title") - (a.kind === "title"));
}
/** Its name in the list. */
export const nameOf = (note) => {
  const own = note.meta.template;
  return (typeof own === "string" && own) || (/\{\{/.test(note.title) ? note.id.split("/").pop() : note.title);
};

/** A value in the front matter that would be read as something else has quotes around it. */
const odd = (s) => /^[\s\-?:,[\]{}#&*!|>'"%@`]|: |:$| #/.test(s) && !/^\[\[[^\]]*\]\]$/.test(s) && !/^-\d[\d.]*$/.test(s);
const quoted = (s) => (/["\\]/.test(s) ? `'${s.replaceAll("'", "''")}'` : `"${s}"`);

/**
 * `{ text, folder }`: the text with everything filled in. `answers` are by question, and that of "" is the title. `day` is "2026-12-31",
 * and `now` the moment it is made. `more` are other fields and their texts. `here`: it is put in a note that there is, so what is at the
 * top of the template is left out, and a heading that is only the title too.
 */
export function fill(text, { answers = {}, day, now = new Date(), more = {}, here = false }) {
  const say = (field) => {
    if (field.kind === "title") return answers[""] ?? "";
    if (field.kind === "word") return field.text;
    if (field.kind === "time") return new Intl.DateTimeFormat(undefined, { timeStyle: "short" }).format(now);
    if (field.kind !== "date") return answers[field.question] ?? "";
    const at = new Date(Date.parse(day) + field.plus * 864e5); // days are counted in a zone without summer time
    return field.long ? new Intl.DateTimeFormat(undefined, { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }).format(at) : at.toISOString().slice(0, 10);
  };
  const into = (part, change = (s) => s) =>
    part.replace(FIELD, (all, inside) => {
      const field = fieldOf(inside, more);
      return field ? change(say(field).split(/[\r\n]+/).map((s, i, all) => (all.length > 1 ? s.trim() : s)).join(" ")) : all;
    });
  const { front, body } = cut(text);
  if (here) return { text: into(body.replace(/^\s*# +\{\{\s*title\s*\}\}[ \t]*(\r?\n)+/i, "")), folder: "" };

  const lines = front.split("\n").filter((line) => !/^(template|folder):/i.test(line) && !DAY.test(/^date:([^]*)$/i.exec(line)?.[1].trim() ?? ""));
  let block = false; // within "about: |", whose lines are text as they are
  const filled = lines.map((line) => {
    if (block && (!line.trim() || /^\s/.test(line))) return into(line);
    block = /:\s+[|>][-+\d]*\s*$/.test(line);
    const [, before, value] = /^(\s*(?:[-*+] |(?:\{\{[^{}]*\}\}|[^:{]|\{(?!\{))*:\s*))(.*?)\r?$/.exec(line) ?? [];
    if (value === undefined) return into(line);
    const lead = into(before, (s) => s.replace(/[^\p{L}\p{N}_-]+/gu, " ").trim() || "unnamed"); // the name of a property has no other signs
    if (into(value) === value) return lead + line.slice(before.length);
    const end = line.endsWith("\r") ? "\r" : "";
    // A "\" is a sign of its own between double quotes, and only itself between single ones.
    if (/^"[^\\]*"$/.test(value) && into(value).includes("\\")) return lead + quoted(into(value.slice(1, -1))) + end;
    if (value[0] === '"') return lead + into(value, (s) => s.replaceAll('"', '\\"')) + end;
    if (value[0] === "'") return lead + into(value, (s) => s.replaceAll("'", "''")) + end;
    if (/^\[(?!\[)/.test(value)) return lead + into(value, (s) => (odd(s) || /[,[\]"']/.test(s) ? quoted(s) : s)) + end;
    const now = into(value);
    return lead + (odd(now) ? quoted(now) : now) + end;
  });
  const eol = /\r?\n/.exec(text)?.[0] ?? "\n";
  const top = filled.some((line) => line.trim()) ? `---${eol}${filled.join("\n").replace(/\r$/, "")}${eol}---${eol}` : "";
  const rest = into(body);
  // Without anything at the top a first line "---" would begin it, and then it is text no more.
  return { text: (top || (/^\ufeff?---[ \t]*\r?\n/.test(rest) ? eol : "")) + rest, folder: into(lineOf(front, "folder") ?? "").replace(/^\/+|\/+$/g, "") };
}
