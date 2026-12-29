// Lets other programs on this computer read the notes, and write if the person says so. What they can ask is in answer.js. Minna herself
// listens, and refuses pages in a browser and whoever does not have the key.
import { HELP, answers } from "./answer.js";

const make = (tag, name, text = "", more = {}) => Object.assign(document.createElement(tag), { className: name, textContent: text }, more);

export function start(minna) {
  const { state } = minna;
  minna.add("settings", { id: "local-server", fields: [{ id: "port", title: "Port", type: "number", value: 27124, min: 1024, max: 65535, step: 1, more: "The number after the address. Take another one if a program has it already." }] });
  // Kept for this computer and not in the notes folder: nobody can turn it on, or let programs write, by writing a file.
  const kept = (name) => !!state.remembered[`local-server/${name}`], keep = (name, value) => minna.remember(`local-server/${name}`, value);
  const forms = new Set(), tell = () => forms.forEach((draw) => draw());
  let server, error = "", count = 0, last = 0, shown = false, turn = Promise.resolve();
  const answer = answers(minna, () => kept("writes"));

  /** One at a time: as it is chosen now, whatever it was. */
  const set = (newKey = false) => (turn = turn.then(async () => {
    server?.stop();
    server = undefined;
    error = "";
    if (minna.signal.aborted || !kept("on")) return tell();
    const port = minna.settings.get("port");
    for (let tries = 1; !server; tries++) {
      try {
        server = await minna.listen((question) => ((count++, (last = Date.now())), tell(), answer(question)), { port, newKey });
      } catch (e) {
        // Our own may need a moment to let go of it.
        if (e?.code === "taken" && tries < 10) await new Promise((go) => setTimeout(go, 100));
        else { error = e?.code === "taken" ? `Another program has the port ${port}. Choose another one in Settings.` : `It could not be turned on: ${e?.message ?? e}`; break; }
      }
    }
    tell();
  }));
  // It is told of whatever else is remembered too, and those who ask are not to be cut off for that.
  let was = "";
  const stopped = minna.watch(() => `${kept("on")} ${minna.settings.get("port")}`, (now) => { if (now !== was) (was = now, void set()); });

  function mount(el) {
    const box = el.appendChild(make("div", "local-server"));
    const says = make("p", "local-server-state", "", { role: "status" }), rest = make("div", "");
    const button = (text, run, kind = "btn alt") => make("button", kind, text, { onclick: run });
    const go = button("", () => keep("on", !kept("on")), "btn");
    const may = make("input", "", "", { type: "checkbox", onchange: () => { keep("writes", may.checked); tell(); } }), writes = make("label", "local-server-may");
    writes.append(may, "Programs may write too: make new notes, and change those that are there");
    const show = button("", () => { shown = !shown; tell(); }, "link"), renew = button("Make a new key", () => void set(true), "link");
    const key = make("code", "local-server-key"), address = make("code", ""), asked = make("p", "local-server-more");
    const row = (name, ...what) => { const p = make("p", "local-server-row"); p.append(make("span", "", name), ...what); return p; };
    const help = make("details", ""), first = make("p", "local-server-more", "Whoever has the key can read all your notes here, so give it only to programs that you trust. It is the same key in all your folders. With a new key those that have the old one are refused.");
    help.append(make("summary", "", "What a program can ask"), make("pre", "", HELP));
    rest.append(row("Address", address), row("Key", key, show, renew), first, writes, asked, help);
    box.append(says, go, rest);
    function draw() {
      says.textContent = error || (server ? "Programs on this computer can ask for your notes." : kept("on") ? "Turning on …" : "Off. When it is on, programs on this computer that have the key can read your notes. Nothing on the network can, nor a page in a browser.");
      go.textContent = kept("on") ? "Turn off" : "Turn on";
      go.classList.toggle("alt", kept("on"));
      rest.hidden = !server;
      if (!server) return;
      address.textContent = server.url;
      key.textContent = shown ? server.key : "•".repeat(12);
      show.textContent = shown ? "Hide" : "Show";
      may.checked = kept("writes");
      asked.textContent = count ? `Asked ${count.toLocaleString("en")} time${count > 1 ? "s" : ""} since Minna was opened, last at ${new Date(last).toLocaleTimeString("en-GB")}.` : "Nobody has asked yet.";
    }
    forms.add(draw);
    draw();
    return { stop() { forms.delete(draw); shown = false; box.remove(); } };
  }
  minna.add("form", { id: "local-server", title: "Local server", least: [260, 200], mount });
  return stopped;
}
