// What somebody writes in the address field, and how an address is shown.
export const SITES = {
  duckduckgo: ["DuckDuckGo", "https://duckduckgo.com/?q="],
  google: ["Google", "https://www.google.com/search?q="],
  bing: ["Bing", "https://www.bing.com/search?q="],
  ecosia: ["Ecosia", "https://www.ecosia.org/search?q="],
  startpage: ["Startpage", "https://www.startpage.com/do/search?q="],
};
const OWN = /^(localhost|\d+(\.\d+){3}|\[[\da-f:]+\])(:\d+)?([/?#]|$)/i;

/** A page on the web, without the name and password that can stand before an @: they hide where it leads, and are not ours to keep. Else "". */
export function clean(address) {
  if (address === "about:blank") return address;
  if (!/^https?:/i.test(address) || !URL.canParse(address)) return "";
  const url = new URL(address);
  url.username = url.password = "";
  return url.href;
}
/** An address, or a search for the words. "" gives nothing. */
export function addressOf(words, site) {
  words = words.trim();
  if (!words) return "";
  const written = /^https?:\/\//i.test(words) ? words : OWN.test(words) ? `http://${words}` : /^[^\s/?#@]+\.[^\s/?#@.\d][^\s/?#@.]*([/?#:]|$)/.test(words) && !/\s/.test(words) ? `https://${words}` : "";
  return clean(written) || (SITES[site] ?? SITES.duckduckgo)[1] + encodeURIComponent(words);
}
/** Words from a page or its title, written so that Markdown takes them for nothing but words. */
export const words = (text) => text.replace(/[\\`*_[\]<>~$|&#]|:(?=:)/g, "\\$&");
export const link = (name, address) => `[${words(name)}](${address.replaceAll("(", "%28").replaceAll(")", "%29").replaceAll("\\", "%5C")})`;
/** Without what everybody knows. "http:" stays: it says that others can read along. */
export const short = (address) => address.replace(/^https:\/\/(www\.)?/i, "").replace(/\/$/, "");
