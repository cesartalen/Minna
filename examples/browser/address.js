// What somebody writes in the address field, and how an address is shown.
export const SITES = {
  duckduckgo: ["DuckDuckGo", "https://duckduckgo.com/?q="],
  google: ["Google", "https://www.google.com/search?q="],
  bing: ["Bing", "https://www.bing.com/search?q="],
  ecosia: ["Ecosia", "https://www.ecosia.org/search?q="],
  startpage: ["Startpage", "https://www.startpage.com/do/search?q="],
};
const OWN = /^(localhost|\d+(\.\d+){3}|\[[\da-f:]+\])(:\d+)?([/?#]|$)/i;

/** An address, or a search for the words. "" gives nothing. */
export function addressOf(words, site) {
  words = words.trim();
  if (!words) return "";
  const written = /^https?:\/\//i.test(words) ? words : OWN.test(words) ? `http://${words}` : /^[^\s/?#@]+\.[^\s/?#@.\d][^\s/?#@.]*([/?#:]|$)/.test(words) && !/\s/.test(words) ? `https://${words}` : "";
  return (written && URL.canParse(written) && new URL(written).href) || (SITES[site] ?? SITES.duckduckgo)[1] + encodeURIComponent(words);
}
/** Without what everybody knows. */
export const short = (address) => address.replace(/^https?:\/\/(www\.)?/i, "").replace(/\/$/, "");
