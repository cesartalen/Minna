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
/** `{ picture, small, icon, at }` by the sheet's id. Those of sheets that have been gone for long are let go of. */
export async function load(there) {
  const all = new Map();
  try {
    const pictures = await table("readwrite");
    const [ids, values] = await Promise.all([asked(pictures.getAllKeys()), asked(pictures.getAll())]);
    ids.forEach((id, i) => (there(id) || Date.now() - values[i].at < DAYS ? all.set(id, values[i]) : pictures.delete(id)));
  } catch (e) {
    console.log("no pictures of pages:", e);
  }
  return all;
}
export const keep = (id, value) => table("readwrite").then((pictures) => asked(pictures.put({ ...value, at: Date.now() }, id))).catch((e) => console.log("a picture was not kept:", e));
