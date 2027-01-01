// The last picture of each page, kept by the browser part of Minna on this computer and not among the notes: they are large, change often and
// can be made anew. If they cannot be kept, a page only shows nothing until it is opened.
const DAYS = 60 * 864e5;
const asked = (request) => new Promise((ok, no) => { request.onsuccess = () => ok(request.result); request.onerror = () => no(request.error); });

let opened;
async function table(mode) {
  opened ??= new Promise((ok, no) => {
    const request = indexedDB.open("browser-pages", 1);
    request.onupgradeneeded = () => request.result.createObjectStore("pictures");
    request.onsuccess = () => ok(request.result);
    request.onerror = () => no(request.error);
  });
  return (await opened).transaction("pictures", mode).objectStore("pictures");
}
const failed = (e) => console.log("no pictures of pages:", e);
/** `{ picture, small, icon, at }` of one sheet, if it has any. */
export const one = (id) => table("readonly").then((pictures) => asked(pictures.get(id))).catch(failed);
/** Those of the sheets that are somewhere, by id. The others stay on the disk, and are let go of when they have been gone for long. */
export async function load(there) {
  const all = new Map();
  try {
    const ids = await asked((await table("readonly")).getAllKeys());
    const gone = ids.filter((id) => !there(id));
    await Promise.all(ids.filter(there).map(async (id) => all.set(id, await one(id))));
    void sweep(gone, there).catch(failed);
  } catch (e) {
    failed(e);
  }
  return new Map([...all].filter(([, value]) => value));
}
/** One at a time, since all of them together may be hundreds of megabytes. */
async function sweep(gone, there) {
  for (const id of gone) if (Date.now() - ((await one(id))?.at ?? Infinity) > DAYS && !there(id)) await asked((await table("readwrite")).delete(id));
}
export const keep = (id, value) => table("readwrite").then((pictures) => asked(pictures.put({ ...value, at: Date.now() }, id))).catch((e) => console.log("a picture was not kept:", e));
