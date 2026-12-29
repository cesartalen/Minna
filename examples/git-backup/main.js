// Keeps the notes in Git: by hand or by itself, here and in another place. What Git is asked to do is in git.js.
import { PRIVATE, repo } from "./git.js";

const MOST = 200; // files that are listed
const make = (tag, name, text = "", more = {}) => Object.assign(document.createElement(tag), { className: name, textContent: text }, more);
const several = (n, what) => `${n.toLocaleString("en")} ${what}${n === 1 ? "" : "s"}`;
const some = (paths) => `${paths.slice(0, 5).join(", ")}${paths.length > 5 ? ` and ${paths.length - 5} more` : ""}`;
const clock = (at) => {
  const day = new Date(at), today = day.toDateString() === new Date().toDateString();
  return day.toLocaleString("en-GB", today ? { hour: "2-digit", minute: "2-digit" } : { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
};

export function start(minna) {
  const { notes, state, settings } = minna;
  minna.add("settings", { id: "git-backup", fields: [
    { id: "every", title: "Back up by itself every", type: "number", value: 0, min: 0, max: 1440, more: "Minutes, when something has changed. 0: only when you say so." },
    { id: "message", title: "What a backup is called", type: "text", value: "Notes, {date} {time}", more: "{date}, {time} and {count}, the number of files, are filled in." },
    { id: "send", title: "Fetch and send too", type: "switch", value: true, more: "When the notes have another place, a remote as Git calls it. It is set with Git, and Git signs in as it does elsewhere." },
    { id: "data", title: "Also what plugins keep", type: "switch", value: false, more: `The files in ${PRIVATE}: settings, and whatever else a plugin has put there. Some may be private, and what has been sent cannot be taken back.` },
    { id: "name", title: "Your name", type: "text", value: "", more: "Only used when Git does not know who you are." },
    { id: "mail", title: "Your e-mail address", type: "text", value: "", more: "The same. It is in every backup, and whoever gets the notes can see it." },
  ] });
  const git = repo((args, { env, timeout }) => minna.programs.run("git", args, { folder: ".", env, signal: timeout ? AbortSignal.timeout(timeout) : undefined }).catch((e) => {
    if (e?.name === "TimeoutError") return { code: 1, out: "", err: "fatal: it timed out" };
    throw e;
  }));
  const forms = new Set(), tell = () => forms.forEach((draw) => draw());
  // `is`: what is shown. "": it is being looked at, "none": no Git, "new": no history here, "ask": one that is not ours yet, "ready"
  const now = { is: "", look: null, against: [], error: "", who: false, join: false, doing: "", done: "" };
  const who = () => ({ name: settings.get("name"), mail: settings.get("mail") }), data = () => settings.get("data");

  let last = Promise.resolve(), running = 0;
  /** One at a time, in the order they are asked for. */
  function turn(doing, work) {
    running++;
    const mine = last.then(async () => {
      if (minna.signal.aborted) return;
      now.doing = doing;
      if (doing) tell();
      try {
        await work();
        if (doing) [now.error, now.who, now.join] = ["", false, false];
      } catch (e) {
        if (minna.signal.aborted) return;
        if (e?.code === "missing") now.is = "none";
        else [now.error, now.who, now.join, now.done] = [e?.message || "Git could not be run.", !!e?.who, !!e?.join, ""];
      }
      now.doing = "";
    }).finally(() => { running--; tell(); });
    return (last = mine);
  }
  async function see() {
    const { there, part } = await git.find();
    now.is = !there ? "new" : state.remembered["git-backup/uses"] ? "ready" : "ask";
    now.look = now.is === "ready" ? await git.look(data()) : { part };
    if (!now.look.behind) now.against = [];
  }
  const look = () => turn("", see);

  function named(files) {
    const at = new Date(), two = (n) => String(n).padStart(2, "0");
    const all = { date: at.toLocaleDateString("sv"), time: `${two(at.getHours())}:${two(at.getMinutes())}`, count: String(files) };
    return (settings.get("message").trim() || "Notes, {date} {time}").replace(/\{(date|time|count)\}/g, (_, one) => all[one]);
  }
  /** `both`: where the two stand against each other, both are kept. `join`: also when they have nothing in common. */
  const backup = ({ words, both, join } = {}) => turn("Backing up", async () => {
    await see();
    if (now.is !== "ready") return;
    const keep = (words) => git.commit(words || named(now.look.files.length), { data: data(), who: who() }), { made, held } = await keep(words?.trim());
    now.done = `${made ? `Backed up ${clock(Date.now())}.` : held.length ? "" : "Nothing had changed."}${held.length ? ` Not backed up, since another program holds ${held.length > 1 ? "them" : "it"}: ${some(held)}.` : ""}`.trim();
    if (!settings.get("send") || !now.look.remote || now.look.part) return see();
    now.doing = "Fetching and sending";
    tell();
    try {
      now.against = await git.sync(who(), { both, join, again: () => keep() });
    } finally {
      const { against } = now;
      await see();
      now.against = against;
    }
    if (!now.against.length && !now.look.files.length && !now.look.missed.length) now.done += ` Here and in ${now.look.remote} it is the same.`;
  });
  const begin = () => turn("Beginning", async () => {
    if (now.is === "new") await git.begin();
    minna.remember("git-backup/uses", true);
    now.is = "ready";
    now.look = await git.look(data());
  });

  // ------------------------------------------------------------------ by itself
  let due = Date.now() + 60_000, told = "";
  const minute = setInterval(async () => {
    const every = settings.get("every");
    if (!every || running || !state.remembered["git-backup/uses"] || Date.now() < due) return;
    due = Date.now() + every * 60_000;
    const { error: before } = now;
    await backup();
    const trouble = now.is === "none" ? "Git is not to be found on this computer." : now.error || (now.against.length ? "The notes were changed in the same places here and there. Nothing was brought together." : "");
    if (trouble && trouble !== told && trouble !== before) minna.say(`Git backup: ${trouble}`, { title: "Show", run: () => minna.go("form:git-backup") });
    told = trouble;
  }, 15_000);
  // One that is in the middle of something is waited for, so that Git leaves no lock behind.
  minna.leaving(() => last);
  let soon;
  const changed = minna.watch(() => [notes.all, notes.parts, settings.get("data")], () => {
    clearTimeout(soon);
    if (forms.size) soon = setTimeout(look, 1500);
  });

  // ------------------------------------------------------------------ the view
  function mount(el) {
    const box = el.appendChild(make("div", "git-backup"));
    const says = make("p", "git-backup-state", "", { role: "status" });
    const ways = make("div", "git-backup-ways"), words = make("input", "git-backup-words", "", { ariaLabel: "What this backup is called", spellcheck: false });
    const go = make("button", "btn", "Back up now", { onclick: () => press() });
    const rest = make("div", "git-backup-rest");
    ways.append(words, go);
    box.append(says, ways, rest);
    function press(how) {
      if (now.doing) return;
      const text = words.value;
      words.value = "";
      if (now.is === "ready") void backup({ words: text, ...how });
      else void begin();
    }
    words.onkeydown = (e) => { if (e.key === "Enter" && !e.isComposing) { e.preventDefault(); press(); } };
    const button = (text, run, kind = "link") => make("button", kind, text, { onclick: run });
    const line = (kind, text, ...more) => { const p = make("p", `git-backup-${kind}`, text); p.append(...more.flatMap((one) => [" ", one])); return p; };
    const set = () => button("Open Settings", () => minna.run("settings"));

    function draw() {
      const { is, look: at, against, error, doing, done } = now, ready = is === "ready" && at?.files;
      box.ariaBusy = String(!!doing);
      ways.hidden = !["new", "ask", "ready"].includes(is) || (ready && !!at.stuck);
      words.hidden = !ready;
      go.textContent = is === "new" ? "Begin here" : is === "ask" ? "Use it" : "Back up now";
      go.disabled = !!doing;
      if (ready) words.placeholder = named(at.files.length);
      const files = ready ? at.files.length : 0;
      says.textContent = doing ? `${doing} …`
        : is === "none" ? "Git is not to be found on this computer. Install it from git-scm.com, and start Minna again."
        : is === "new" ? "The notes have no Git history yet. If you begin one it is kept in a hidden folder, .git, in your notes folder. Nothing is sent anywhere."
        : is === "ask" ? `${at.part ? "Your notes folder is a part of a larger one with Git history. Only the notes are backed up, and nothing is sent or fetched." : "Your notes folder has Git history already."} Its own settings can make Git run other programs, so use it only if you know where it comes from.`
        : !ready ? (error ? "" : "Looking …")
        : at.stuck ? at.stuck
        : files ? `${several(files, "file")} not backed up yet.` : at.missed.length ? "Not everything is backed up." : at.first ? "There is nothing to back up." : against.length || (at.ahead && settings.get("send")) ? "Everything is backed up here, but not sent." : "Everything is backed up.";
      const all = [];
      if (error) all.push(line("error", error, ...(now.who ? [set()] : now.join ? [button("Join them", () => press({ join: true }))] : [])));
      else if (done && !doing) all.push(line("done", done));
      if (ready) {
        if (at.stuck) all.push(line("more", "It is not touched here, so that nothing in it is lost. Do that with Git in a terminal."));
        if (at.own.length) all.push(line("more", `${at.own.length > 1 ? "These have" : "This has"} Git history of ${at.own.length > 1 ? "their" : "its"} own, and ${at.own.length > 1 ? "are" : "is"} not backed up here: ${some(at.own)}`));
        if (at.links.length) all.push(line("more", `${at.links.length > 1 ? "These are links" : "This is a link"} to another place, and what is there is not backed up: ${some(at.links)}`));
        if (at.missed.length) all.push(line("error", `Git could not read this, so it is not backed up: ${some(at.missed)}`));
        if (against.length) {
          const box = make("section", "git-backup-against");
          box.append(make("h3", "", `Changed in the same places here and in ${at.remote}`), listed(against.map(({ path, ours, theirs, same }) => [same ? `here ${same}` : !ours ? "removed here" : !theirs ? "removed there" : "both", path])),
            line("more", "Nothing has been changed. If you keep both, the ones here stay as they are, and the others are laid beside them under names of their own. What only one has removed stays."),
            button("Keep both", () => press({ both: true }), "btn"));
          all.push(box);
        }
        if (at.remote && !at.part) all.push(line("more", `The other place is ${at.remote}, ${at.target}. ${at.ahead || at.behind ? `${[at.ahead && `${several(at.ahead, "backup")} to send`, at.behind && (at.first ? "there is something to fetch" : `${several(at.behind, "backup")} to fetch`)].filter(Boolean).join(", ")}.` : files ? "" : "It has all of it, as far as is known."}${settings.get("send") ? "" : " It is not used, as you have chosen in Settings."}`));
        else if (!at.stuck) all.push(line("more", at.part ? "This is a part of a larger Git folder, so nothing is sent or fetched here." : "It is only on this computer. For another place, add a remote with Git."));
        if (at.tracked) all.push(line("more", `${several(at.tracked, "file")} in ${PRIVATE} ${at.tracked > 1 ? "are" : "is"} in the history from before. What is in them now is not backed up, but what was is still there, and goes along when it is sent.`));
        else if (data()) all.push(line("more", `What plugins keep, in ${PRIVATE}, is backed up too.`, set()));
        else all.push(line("more", `What plugins keep, in ${PRIVATE}, is not backed up, since some of it may be private.`, set()));
        const every = settings.get("every");
        all.push(line("more", every ? `It is done by itself every ${every === 1 ? "minute" : `${every} minutes`}, when something has changed.` : "It is only done when you say so.", set()));
        if (files) all.push(make("h3", "", "Not backed up yet"), listed(at.files.map(({ how, path, from }) => [how, from ? `${from} to ${path}` : path])));
        if (at.last.length) {
          const list = make("ol", "git-backup-last");
          list.append(...at.last.map(({ at, say }) => { const li = make("li", ""); li.append(make("time", "", clock(at)), make("span", "", say)); return li; }));
          all.push(make("h3", "", "The last backups"), list);
        }
      }
      // The place of the keyboard stays, also when the lines are new.
      const held = rest.contains(document.activeElement) && document.activeElement.textContent;
      rest.replaceChildren(...all);
      if (held) ([...rest.querySelectorAll("button")].find((b) => b.textContent === held) ?? (ways.hidden ? box : go)).focus({ preventScroll: true });
    }
    function listed(rows) {
      const list = make("ul", "git-backup-files");
      list.append(...rows.slice(0, MOST).map(([how, path]) => { const li = make("li", ""); li.append(make("small", "", how), make("span", "", path)); return li; }));
      if (rows.length > MOST) list.append(make("li", "", `and ${(rows.length - MOST).toLocaleString("en")} more`));
      return list;
    }
    forms.add(draw);
    draw();
    void look();
    return { update() {}, stop() { forms.delete(draw); box.remove(); } };
  }
  minna.add("form", { id: "git-backup", title: "Git backup", least: [220, 160], mount });
  minna.add("command", { id: "git-backup", title: "Back up the notes with Git", run: () => { minna.go("form:git-backup"); if (state.remembered["git-backup/uses"]) void backup(); } });
  return () => {
    clearInterval(minute);
    clearTimeout(soon);
    changed();
  };
}
