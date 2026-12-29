// What a program can ask, and what it is told. Minna has seen to it that whoever asks is a program on this computer and has the key.

export const HELP = `Minna, for programs on this computer. Send the key with everything, as "Authorization: Bearer <key>".

GET  /notes                  all notes, newest first: path, title, date and folder, as JSON
GET  /search?q=words         the best of those with the words, at most 50
GET  /note?path=Work/A       the whole note as it is in its file. The header ETag says which writing of it this is

When the person has said that programs may write:
POST /notes?folder=Work      a new note of what is sent. Its first line gives it its name
PUT  /note?path=Work/A       what is sent takes the place of the note. Send the ETag as If-Match, so that nobody's words are written over
`;
const said = (status, text) => new Response(`${text}\n`, { status, headers: { "content-type": "text/plain; charset=utf-8" } });
const json = (what, status = 200, headers = {}) => new Response(JSON.stringify(what), { status, headers: { "content-type": "application/json; charset=utf-8", ...headers } });

/** `writes()`: may programs write now? */
export function answers({ notes, core }, writes) {
  const brief = (note) => ({ path: note.id, title: note.title, date: note.date, folder: note.folder });
  const NOT = () => said(403, "Programs may not write here. The person can let them, in Minna.");
  /** Only what Minna shows as a note: never a file of hers, nor of a plugin. */
  const found = (url) => notes.get(url.searchParams.get("path") ?? "");
  const words = async (question) => {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(await question.arrayBuffer());
    if (text.includes("\0")) throw new TypeError();
    return text;
  };

  async function answer(question) {
    const url = new URL(question.url), what = `${question.method === "HEAD" ? "GET" : question.method} ${url.pathname}`;
    if (what === "GET /") return said(200, HELP);
    if (what === "GET /notes") return json(notes.all.map(brief));
    if (what === "GET /search") {
      const { hits, total } = await notes.search(url.searchParams.get("q") ?? "");
      return json({ total, notes: hits.flatMap(({ note, text }) => (notes.get(note) ? [{ ...brief(notes.get(note)), text }] : [])) });
    }
    if (what === "GET /note") {
      const note = found(url), [now] = note ? await core.read([note.id]) : [];
      if (!now) return said(404, "There is no such note.");
      return new Response(now.text, { headers: { "content-type": "text/markdown; charset=utf-8", etag: `"${now.head}"` } });
    }
    if (what === "POST /notes") {
      if (!writes()) return NOT();
      const text = await words(question);
      if (!text.trim()) return said(400, "There is nothing in it.");
      const made = await notes.create(text, url.searchParams.get("folder") ?? "");
      return json({ path: made.id }, 201, { etag: `"${made.head}"` });
    }
    if (what === "PUT /note") {
      if (!writes()) return NOT();
      const note = found(url), head = /^"(\d+)"$/.exec(question.headers.get("if-match") ?? "")?.[1];
      if (!note) return said(404, "There is no such note.");
      if (!head) return said(428, "Read the note first, and send its ETag as If-Match.");
      const text = await words(question), OLD = () => said(412, "Somebody has written in it since. Read it again.");
      if ((await core.read([note.id]))[0]?.head !== +head) return OLD();
      const now = await notes.save(note.id, text, +head);
      if (!now.ok) return OLD();
      return json({ path: now.id }, 200, { etag: `"${now.head}"` });
    }
    return said(404, "There is no such thing to ask for. GET / tells what there is.");
  }

  return async (question) => {
    try {
      return await answer(question);
    } catch (e) {
      if (e instanceof TypeError) return said(400, "It is not text in UTF-8.");
      const status = { missing: 404, name: 400, big: 413, taken: 409, busy: 503, readonly: 403 }[e?.code];
      if (status) return said(status, e.message);
      throw e;
    }
  };
}
