// A terminal in a sheet. Windows makes the console and Minna gives what is on it as text with escape codes, which xterm.js
// (https://xtermjs.org) draws. It lies beside this file as it was released.
//
// What is written in a terminal may come from anywhere, so nothing in it reaches further than the picture: xterm.js alone knows no code for
// the clipboard or the window, and a link is opened only when somebody presses it.
import { Terminal } from "./xterm-6.0.0.js";

const SHELLS = [["Windows PowerShell", "powershell.exe", ["-NoLogo"]], ["Command Prompt", "cmd.exe", []]];
const make = (tag, name, text = "", more = {}) => Object.assign(document.createElement(tag), { className: name, textContent: text }, more);
/** Sixteen colours, as they are in Windows' own terminal, for a dark and for a light window. */
const names = ["black", "red", "green", "yellow", "blue", "magenta", "cyan", "white"], bright = (name) => `bright${name[0].toUpperCase()}${name.slice(1)}`;
const COLOURS = {
  true: "0C0C0C C50F1F 13A10E C19C00 3B78FF 881798 3A96DD CCCCCC 767676 E74856 16C60C F9F1A5 6A9BFF B4009E 61D6D6 F2F2F2",
  false: "0C0C0C B00020 0B7A0B 7A5C00 0037DA 881798 0B6E8A 6B6B6B 555555 C50F1F 13A10E 8A6A00 3B78FF B4009E 1A8AA8 3A3A3A",
};
const LINK = /https?:\/\/[^\s"'<>`{}|\\^]+/g;

/** Only what a keyboard could have written. A text from elsewhere could else pretend that the pasting is over, and go on as if typed. */
export const typed = (text) => text.replace(/\r\n?/g, "\n").replace(/[\0-\x08\x0b-\x1f\x7f-\x9f]/g, "");
/** The links on a line that may go on over several rows: [{ text, from: [x, y], to: [x, y] }], counted from 1. */
export function links(buffer, y, columns) {
  let first = y;
  while (first > 1 && buffer.getLine(first - 1)?.isWrapped) first--;
  let text = "";
  const at = []; // where each sign is
  for (let row = first; row === first || buffer.getLine(row - 1)?.isWrapped; row++) {
    const line = buffer.getLine(row - 1);
    if (!line || row > first + 50) break;
    for (let x = 0; x < columns; x++) {
      const cell = line.getCell(x);
      if (!cell?.getWidth()) continue; // the second half of a wide one
      const sign = cell.getChars() || " ";
      text += sign;
      for (let i = 0; i < sign.length; i++) at.push([x + 1, row]);
    }
  }
  return [...text.matchAll(LINK)].flatMap(({ 0: found, index }) => {
    // What ends a sentence is not a part of it, nor a bracket that was begun before it.
    let url = found.replace(/[.,;:!?]+$/, "");
    while (/[)\]]$/.test(url) && url.split(url.endsWith(")") ? "(" : "[").length < url.split(url.at(-1)).length) url = url.slice(0, -1).replace(/[.,;:!?]+$/, "");
    if (!URL.canParse(url)) return [];
    return [{ text: url, from: at[index], to: at[index + url.length - 1] }];
  });
}

/** xterm.js writes its colours in `style` elements, which Minna's page does not let anybody do. While `work` makes them they are given sheets
 *  from code instead, which is allowed. Gives a function that takes the sheets away. */
function styled(work) {
  const mine = [], real = Document.prototype.createElement;
  document.createElement = (name, ...more) => {
    const style = name === "style", el = real.call(document, style ? "template" : name, ...more); // an empty one is refused too
    if (style) {
      const sheet = new CSSStyleSheet();
      mine.push(sheet);
      document.adoptedStyleSheets.push(sheet);
      Object.defineProperty(el, "textContent", { set: (text) => sheet.replaceSync(text) });
    }
    return el;
  };
  try {
    work();
  } finally {
    delete document.createElement;
  }
  return () => (document.adoptedStyleSheets = document.adoptedStyleSheets.filter((one) => !mine.includes(one)));
}
/** What makes the letters of a row. Their own colours are written as attributes, and those are refused as well. */
const letters = {
  createElement(name) {
    const el = document.createElement(name);
    el.setAttribute = (what, value) => (what === "style" ? void (el.style.cssText = value) : Element.prototype.setAttribute.call(el, what, value));
    return el;
  },
};

export function start(minna) {
  const { state } = minna;
  minna.add("settings", { id: "terminal", fields: [
    { id: "size", title: "Letters", type: "number", value: 14, min: 8, max: 32, step: 1 },
    { id: "reader", title: "For a screen reader", type: "switch", value: false, more: "What comes is also laid out so that a screen reader can say it." },
  ] });
  // There is one, wherever it is shown, and it goes on while another page is open.
  let term, program, bare = () => {}, ended = "", holder, columns = 0, rows = 0;
  const box = make("div", "terminal"), screen = make("div", "terminal-screen"), head = make("div", "terminal-head"), says = make("p", "terminal-says", "", { role: "status" });
  const begin = make("div", "terminal-begin");
  box.append(head, says, screen, begin);
  const button = (text, run, kind = "tool", more = {}) => make("button", kind, text, { onclick: run, ...more });
  // Kept for this computer and not in the notes folder: nobody can choose a program by writing a file.
  const how = () => state.remembered["terminal/how"];

  function draw() {
    const running = !!program;
    screen.hidden = !term;
    begin.hidden = running;
    box.dataset.runs = String(running);
    head.replaceChildren(make("span", "", running ? `${how()?.name ?? ""}, in the notes folder. Shift Esc leaves it.` : ended), ...(running ? [button("End", stop, "tool", { title: "Ends it, and all that has been started in it" })] : []));
    if (running) return;
    const own = make("input", "terminal-own", "", { ariaLabel: "Another program", placeholder: "Another program, such as wsl.exe", spellcheck: false, value: SHELLS.some(([, file]) => file === how()?.file) ? "" : how()?.file ?? "" });
    own.onkeydown = (e) => { if (e.key === "Enter" && !e.isComposing && own.value.trim()) { e.preventDefault(); void run(own.value.trim(), own.value.trim(), []); } };
    begin.replaceChildren(
      make("p", "", "What is written here is done at once, with all that you may do on this computer. It works in your notes folder, and ends with all it has started when Minna closes."),
      ...SHELLS.map(([name, file, args]) => button(name, () => void run(name, file, args), how()?.file === file || (!how() && file === SHELLS[0][1]) ? "btn" : "btn alt")),
      own,
    );
  }
  const tell = (text, ...more) => (says.replaceChildren(text, ...more.flatMap((one) => [" ", one])), (says.hidden = !text), fit());
  const open = (url) => { const a = make("a", "", "", { href: url }); a.hidden = true; box.append(a); a.click(); a.remove(); };

  function paint() {
    if (!term) return;
    const css = getComputedStyle(box), dark = state.dark, rgb = (name) => { // as xterm.js reads it
      const canvas = new OffscreenCanvas(1, 1).getContext("2d");
      canvas.fillStyle = css.getPropertyValue(name).trim();
      canvas.fillRect(0, 0, 1, 1);
      return `#${[...canvas.getImageData(0, 0, 1, 1).data].slice(0, 3).map((n) => n.toString(16).padStart(2, "0")).join("")}`;
    };
    const all = COLOURS[dark].split(" ").map((one) => `#${one}`), [background, foreground, blue] = ["--bg", "--ink", "--blue"].map(rgb);
    term.options.theme = { background, foreground, cursor: blue, cursorAccent: background, selectionBackground: `${blue}55`, ...Object.fromEntries(names.flatMap((name, i) => [[name, all[i]], [bright(name), all[i + 8]]])) };
    term.options.fontSize = Math.round(minna.settings.get("size") * (parseFloat(css.getPropertyValue("--tz")) || 1));
    term.options.screenReaderMode = minna.settings.get("reader");
    fit();
  }
  /** As many columns and rows as there is room for. */
  let waits = 0;
  function fit() {
    cancelAnimationFrame(waits);
    waits = requestAnimationFrame(() => {
      const drawn = term?.element?.querySelector(".xterm-screen");
      if (!drawn?.clientWidth || !screen.clientWidth || !screen.clientHeight) return;
      const [w, h] = [drawn.getBoundingClientRect().width / term.cols, drawn.getBoundingClientRect().height / term.rows], room = screen.getBoundingClientRect();
      const [c, r] = [Math.max(10, Math.floor((room.width - 16) / w)), Math.max(2, Math.floor(room.height / h))]; // 16 for the scroll bar
      if (c === columns && r === rows) return;
      [columns, rows] = [c, r];
      term.resize(c, r);
      program?.resize(c, r).catch(() => {});
    });
  }

  function paste(text) {
    const clean = typed(text), lines = clean.replace(/\n$/, "").split("\n").length;
    if (!clean) return;
    const go = () => { tell(""); term.focus(); term.paste(clean); };
    // A program that knows what is pasted waits for Enter. Others would do each line at once.
    if (!clean.includes("\n") || term.modes.bracketedPasteMode) return go();
    const yes = button("Paste", go, "link");
    tell(lines > 1 ? `${lines} lines are done one by one as soon as they are pasted.` : "It ends with a new line, so it is done as soon as it is pasted.", yes, button("No", () => { tell(""); term.focus(); }, "link"));
    yes.focus();
  }

  async function run(name, file, args) {
    if (program) return;
    minna.remember("terminal/how", { name, file, args });
    close();
    ended = "";
    tell("");
    term = new Terminal({
      cols: 80, rows: 24, scrollback: 5000, cursorBlink: false, minimumContrastRatio: 4.5, fontFamily: '"Cascadia Mono", Consolas, monospace', lineHeight: 1.1,
      windowsPty: { backend: "conpty", buildNumber: 22621 },
      // One whose text is another than where it leads: that is shown first.
      linkHandler: { activate: (_, url) => /^https?:\/\//i.test(url) && URL.canParse(url) && tell(new URL(url).href, button("Open", () => { tell(""); open(new URL(url).href); }, "link"), button("No", () => tell(""), "link")) },
    });
    const mine = term;
    // A link that would not be opened is only its words: the terminal would underline it.
    mine.parser.registerOscHandler(8, (said) => { const to = said.slice(said.indexOf(";") + 1); return !!to && !/^https?:\/\//i.test(to); });
    screen.hidden = false;
    begin.hidden = true;
    screen.replaceChildren();
    bare = styled(() => mine.open(screen));
    mine._core._renderService._renderer.value._rowFactory._document = letters; // there is no open way to it in 6.0.0
    term.textarea.ariaLabel = "Terminal. Shift Escape leaves it";
    term.registerLinkProvider({ provideLinks: (y, then) => then(links(mine.buffer.active, y, mine.cols).map(({ text, from, to }) => ({ text, range: { start: { x: from[0], y: from[1] }, end: { x: to[0], y: to[1] } }, activate: () => open(text) }))) });
    term.attachCustomKeyEventHandler((e) => {
      const key = e.key.toLowerCase(), ctrl = e.ctrlKey && !e.altKey && !e.metaKey;
      if (e.key === "Escape" && e.shiftKey) {
        if (e.type === "keydown") (e.preventDefault(), e.stopPropagation(), head.querySelector("button")?.focus());
        return false;
      }
      // The browser's own copy and paste, which xterm.js and the listener below take from there.
      if (ctrl && key === "v") return false;
      if (ctrl && key === "c" && (mine.hasSelection() || e.shiftKey)) {
        if (e.type === "keydown" && e.shiftKey) (e.preventDefault(), mine.hasSelection() && document.execCommand("copy"));
        return false;
      }
      return true;
    });
    columns = rows = 0;
    paint();
    await new Promise((go) => { requestAnimationFrame(() => requestAnimationFrame(go)); setTimeout(go, 200); });
    try {
      program = await minna.programs.start(file, args, { folder: ".", size: [mine.cols, mine.rows], env: { TERM: "xterm-256color", COLORTERM: "truecolor" } });
    } catch (e) {
      ended = e.code === "missing" ? `There is no program “${file}” on this computer.` : "It could not be started.";
      close();
      return draw();
    }
    const now = program;
    mine.onData((text) => void now.write(text).catch(() => {}));
    mine.onBinary((text) => void now.write(Uint8Array.from(text, (one) => one.charCodeAt(0))).catch(() => {}));
    if (now === program && (mine.cols !== columns || mine.rows !== rows)) fit();
    void now.resize(mine.cols, mine.rows).catch(() => {});
    draw();
    mine.focus();
    try {
      // The next piece is fetched when this one is drawn, so that a program that writes for ever waits for us.
      for await (const piece of now.out) await new Promise((go) => mine.write(piece, go));
    } catch { /* it was cut off, and is said below */ }
    now.err.cancel().catch(() => {});
    const code = await now.exit.catch(() => null);
    if (program !== now) return;
    program = undefined;
    ended = code === null ? "It was ended." : code ? `It has ended, with the number ${code}.` : "It has ended.";
    mine.options.disableStdin = true;
    draw();
    fit();
  }
  const stop = () => program?.stop();
  function close() {
    term?.dispose();
    term = undefined;
    bare();
  }
  screen.addEventListener("paste", (e) => { e.preventDefault(); e.stopPropagation(); paste(e.clipboardData?.getData("text/plain") ?? ""); }, true);

  // ------------------------------------------------------------------ the view
  function mount(el) {
    const place = el.appendChild(make("div", "terminal-place"));
    const size = new ResizeObserver(fit);
    const away = () => place.replaceChildren(make("p", "terminal-away", "The terminal is shown somewhere else. "), button("Show it here", take, "btn"));
    function take() {
      holder?.away();
      holder = me;
      place.replaceChildren(box);
      size.observe(screen);
      paint();
      if (program) term.focus();
    }
    const me = { away };
    if (holder) away();
    else take();
    return {
      update() {},
      stop() {
        size.disconnect();
        if (holder === me) holder = undefined;
        el.contains(place) && place.remove();
      },
    };
  }
  draw();
  says.hidden = true;
  const watching = minna.watch(() => [state.dark, minna.settings.get("size"), minna.settings.get("reader")], () => requestAnimationFrame(paint));
  minna.add("form", { id: "terminal", title: "Terminal", least: [260, 160], mount });
  minna.add("command", { id: "terminal", title: "Terminal", run: () => minna.go("form:terminal") });
  return () => {
    watching();
    stop();
    close();
  };
}
