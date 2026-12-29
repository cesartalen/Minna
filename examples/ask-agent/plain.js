// Programs write for a terminal: colours, a line that is written over again and again, a title for the window. This makes plain text of it,
// also when a piece ends in the middle of such a sign.

const SIGNS = /[\x1b\x9b](?:(?<=\x9b)|\[)[0-?]*[ -/]*[@-~]|\x1b[\]PX^_][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[ -/]*[0-Z\\`-~]/g;
const BEGUN = /(?:(?:\x1b\[|\x9b)[0-?]*[ -/]*|\x1b[\]PX^_][^\x07\x1b]*\x1b?|\x1b[ -/]*|\r)$/;

export function plain() {
  let held = ""; // the beginning of a sign, until the rest of it comes
  let line = "";
  return {
    /** The lines that are finished with this piece, and the last one as it is now. */
    add(piece) {
      let text = held + piece;
      held = BEGUN.exec(text)?.[0] ?? "";
      if (held.length > 4096) held = ""; // a sign that never ends is none
      else text = text.slice(0, text.length - held.length);
      text = text.replace(SIGNS, "").replaceAll("\r\n", "\n");
      let done = "";
      for (const part of text.split(/([\n\r\b])/)) {
        if (part === "\n") [done, line] = [`${done}${line}\n`, ""];
        else if (part === "\r") line = "";
        else if (part === "\b") line = line.slice(0, -1);
        else line += part.replace(/[\0-\x08\x0b-\x1f\x7f-\x9f]/g, "");
      }
      return { done, line };
    },
  };
}

const ODD = /[\p{C}\p{Default_Ignorable_Code_Point}\p{Zl}\p{Zp}\u2800]|(?! )\p{Zs}/gu;
/** One word of a command as it is shown: what cannot be seen, or turns the text around, is written as its number. */
export function quoted(word) {
  const all = word.replace(ODD, (sign) => `\\u{${sign.codePointAt(0).toString(16)}}`);
  return /^[^\s"]+$/.test(all) ? all : `"${all.replaceAll('"', '\\"')}"`;
}

/** A line of a hundred thousand letters without a space takes the window many seconds to break, so only its end is shown. */
export const short = (text, most = 2000) => text.replace(/[^ \t\n]+/g, (word) => (word.length > 2 * most ? `(${(word.length - most).toLocaleString("en")} letters are not shown) …${word.slice(-most)}` : word));

/** The note with the answer at its end, and not inside a block of code that was never closed. */
export function added(note, answer) {
  let open = "";
  for (const line of note.split(/\r?\n/)) {
    const [, mark, rest] = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line) ?? [];
    if (!mark) continue;
    if (!open) open = mark[0] === "~" || !rest.includes("`") ? mark : "";
    else if (mark[0] === open[0] && mark.length >= open.length && !rest.trim()) open = "";
  }
  return `${note.trimEnd()}${open && `\n${open}`}\n\n${answer.trim()}\n`;
}
