import assert from "node:assert/strict";
import test from "node:test";
import { addressOf, clean, link, short, words } from "../../examples/browser/address.js";

test("what is written in the address field is an address, or a search for the words", () => {
  const search = (words) => `https://duckduckgo.com/?q=${encodeURIComponent(words)}`;
  for (const [from, to] of [
    ["example.com", "https://example.com/"], [" https://example.com/a?b=c#d ", "https://example.com/a?b=c#d"], ["HTTP://example.com", "http://example.com/"], ["example.com/two words", search("example.com/two words")],
    ["localhost:8080/x", "http://localhost:8080/x"], ["127.0.0.1:80", "http://127.0.0.1/"], ["[::1]:3000/a", "http://[::1]:3000/a"], ["sv.wikipedia.org/wiki/Öland", "https://sv.wikipedia.org/wiki/%C3%96land"],
    ["rye bread", search("rye bread")], ["bread", search("bread")], ["3.14", search("3.14")], ["what is node.js?", search("what is node.js?")], ["a@example.com", search("a@example.com")], ["C# & F#", search("C# & F#")],
    ["javascript:alert(1)", search("javascript:alert(1)")], ["file:///C:/", search("file:///C:/")], ["https://", search("https://")], ["", ""], ["  ", ""],
  ]) assert.equal(addressOf(from, "duckduckgo"), to, from);
  assert.equal(addressOf("rye", "ecosia"), "https://www.ecosia.org/search?q=rye");
  assert.equal(addressOf("rye", "gone"), search("rye"));
  assert.equal(short("https://www.example.com/"), "example.com");
  // The whole of one that anybody on the way can read and change.
  assert.equal(short("http://example.com/a/"), "http://example.com/a");
});

test("nothing in an address hides where it leads, and no password is kept", () => {
  for (const [from, to] of [
    ["http://www.mybank.example.com:account-login-secure-area@127.0.0.1/", "http://127.0.0.1/"], ["https://me@example.com/a@b", "https://example.com/a@b"], ["https://example.com/?to=x@y", "https://example.com/?to=x@y"],
    ["about:blank", "about:blank"], ["javascript:alert(1)", ""], ["file:///C:/", ""], ["data:text/html,x", ""], ["https://", ""], ["", ""], [undefined, ""], [3, ""],
  ]) assert.equal(clean(from), to, from);
  assert.equal(addressOf("https://me:secret@example.com/", "duckduckgo"), "https://example.com/");
});

test("a name from the web is only words in a note", () => {
  assert.equal(words("<b>a</b> [[x]](y) *z* a :: b `c`"), "\\<b\\>a\\</b\\> \\[\\[x\\]\\](y) \\*z\\* a \\:: b \\`c\\`");
  assert.equal(link("a](javascript:1)", "https://a.test/x_(y)"), "[a\\](javascript:1)](https://a.test/x_%28y%29)");
});
