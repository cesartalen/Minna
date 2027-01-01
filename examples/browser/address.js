// What somebody writes in the address field, and how an address is shown.
export const SITES = {
  duckduckgo: ["DuckDuckGo", "https://duckduckgo.com/?q="],
  google: ["Google", "https://www.google.com/search?q="],
  bing: ["Bing", "https://www.bing.com/search?q="],
  ecosia: ["Ecosia", "https://www.ecosia.org/search?q="],
  startpage: ["Startpage", "https://www.startpage.com/do/search?q="],
};
const OWN = /^(localhost|\d+(\.\d+){3}|\[[\da-f:]+\])(:\d+)?([/?#]|$)/i;

/** A name with a dot in it. Quotes, commas and brackets are in no name, so those are words to search for. */
const SITE = /^[\p{L}\p{M}\p{N}_.·-]+\.[\p{L}\p{M}][\p{L}\p{M}\p{N}·-]*([/?#:]|$)/u;

/** What tells a site which letter or advert somebody came from. Nothing in the page needs it. */
const TRACKS = /^(utm_\w+|fbclid|gclid|gbraid|wbraid|dclid|msclkid|yclid|twclid|ttclid|igshid|igsh|mc_[ce]id|_gl|_ga|_hsenc|_hsmi|mkt_tok|vero_id|oly_(anon|enc)_id)$/i;
/** A page on the web, without the name and password that can stand before an @: they hide where it leads, and are not ours to keep. Else "". */
export function clean(address) {
  if (address === "about:blank") return address;
  if (!/^https?:/i.test(address) || !URL.canParse(address)) return "";
  const url = new URL(address);
  url.username = url.password = "";
  const all = url.search.slice(1).split("&"), good = all.filter((one) => !TRACKS.test(one.split("=")[0]));
  if (good.length < all.length) url.search = good.join("&"); // or it is left as it was written, to the letter
  return url.href;
}
/** An address, or a search for the words. "" gives nothing. */
export function addressOf(words, site) {
  words = words.trim();
  if (!words) return "";
  const written = /^https?:\/\//i.test(words) ? words : OWN.test(words) ? `http://${words}` : SITE.test(words) && !/\s/.test(words) ? `https://${words}` : "";
  return clean(written) || (SITES[site] ?? SITES.duckduckgo)[1] + encodeURIComponent(words);
}
/** Words from a page or its title, written so that Markdown takes them for nothing but words. */
export const words = (text) => text.replace(/[\\`*_[\]<>~$|&#]|:(?=:)/g, "\\$&");
export const link = (name, address) => `[${words(name)}](${address.replaceAll("(", "%28").replaceAll(")", "%29").replaceAll("\\", "%5C")})`;
/** The first words of a text in Markdown, for a name: "The character of Bergen is defined by its…" */
export function brief(text) {
  const all = text.replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/^[\s#>*\-|]+/, "").split("\n")[0].replace(/\\(?=[^\p{L}\p{N}\s])|(?<!\\)(?:[*`~]|(?<![\p{L}\p{N}])_|_(?![\p{L}\p{N}]))/gu, "").split(/\s+/).filter(Boolean);
  let name = "";
  for (const word of all) {
    if (name && name.length + word.length > 40) return `${name.replace(/[,;:.]$/, "")}…`;
    name += (name && " ") + word;
  }
  if (name.length <= 60) return name;
  let cut = "";
  for (const { segment } of new Intl.Segmenter().segment(name)) if (cut.length + segment.length > 60) break; else cut += segment; // an emoji is several letters
  return cut;
}
/** Without what everybody knows. "http:" stays: it says that others can read along. */
export const short = (address) => address.replace(/^https:\/\/(www\.)?/i, "").replace(/\/$/, "");
