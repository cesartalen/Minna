// A task is a line in any note:   - [ ] Pay the rent 2026-12-31
// Its day is the last word on the line, written as in the names of the diary, or there is none. Anybody can read that, and write it.

const TASK = /^((?:[ \t]*>)*[ \t]*(?:[-*+]|\d{1,9}[.)])[ \t]+\[)([ xX])(\][ \t]+)(\S.*)$/;
/** The sign that Obsidian's plugins put before the day it is due, which others may follow. */
const DUE = /(?:^|\s)📅\uFE0F?\s*(\d{4}-\d\d-\d\d)(?:\s+\^[\w-]+$|(?=\s|$))/u;
/** Without it, the last word, but for a mark for links. Not the day it was made, begins, is planned for, was done or was given up: ➕ 🛫 ⏳ ✅ ❌ */
const DAY = /(?:^|\s)(?<![➕🛫⏳✅❌]\uFE0F?\s*)(\d{4}-\d\d-\d\d)(?:\s+\^[\w-]+)?$/u;
const isDay = (day) => { const at = new Date(`${day}T00:00:00Z`); return !isNaN(at) && at.toISOString().startsWith(day); };

/** `[{ line, raw, text, day, done }]`. What is in code is no task. */
export function tasksIn(text) {
  if (!/\[[ xX]\]/.test(text)) return [];
  const found = [];
  const lines = text.split("\n");
  let i = 0;
  if (/^---\r?$/.test(lines[0])) i = lines.findIndex((l, j) => j && /^---\s*$/.test(l)) + 1;
  let [fence, deep] = ["", 0]; // a block of code, and how many ">" it is within
  for (; i < lines.length; i++) {
    const raw = lines[i].replace(/\r$/, "");
    const within = /^(?:[ \t]*>)*/.exec(raw)[0].split(">").length - 1;
    if (fence && within < deep) fence = ""; // the quote has ended, and what was in it
    const mark = /^[ \t>]*(`{3,}(?!.*`)|~{3,})[ \t]*(.*)/.exec(raw);
    if (fence) {
      if (mark?.[1].startsWith(fence) && !mark[2]) fence = "";
      continue;
    }
    if (mark) [fence, deep] = [mark[1], within];
    const [, , box, , words] = TASK.exec(raw) ?? [];
    if (!box) continue;
    const due = DUE.exec(words.trimEnd());
    const day = due ?? DAY.exec(words.trimEnd());
    const good = day && isDay(day[1]);
    found.push({ line: i, raw, text: (good ? words.slice(0, day.index) + (due ? words.slice(day.index + day[0].length) : "") : words).trim() || words.trim(), day: good ? day[1] : "", done: box !== " " });
  }
  return found;
}

/** Ticks a task, or takes the tick away, in the text as it is now: one letter in the nearest line that is the same. undefined if there is none. */
export function tick(text, { line, raw, done }) {
  const near = tasksIn(text).filter((t) => t.raw === raw).sort((a, b) => Math.abs(a.line - line) - Math.abs(b.line - line))[0];
  if (!near) return;
  const lines = text.split("\n");
  lines[near.line] = lines[near.line].replace(/\[[ xX]\]/, done ? "[ ]" : "[x]");
  return lines.join("\n");
}
