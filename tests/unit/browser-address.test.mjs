import assert from "node:assert/strict";
import test from "node:test";
import { addressOf, brief, clean, link, short, words } from "../../examples/browser/address.js";

test("what is written in the address field is an address, or a search for the words", () => {
  const search = (words) => `https://duckduckgo.com/?q=${encodeURIComponent(words)}`;
  for (const [from, to] of [
    ["example.com", "https://example.com/"], [" https://example.com/a?b=c#d ", "https://example.com/a?b=c#d"], ["HTTP://example.com", "http://example.com/"], ["example.com/two words", search("example.com/two words")],
    ["localhost:8080/x", "http://localhost:8080/x"], ["127.0.0.1:80", "http://127.0.0.1/"], ["[::1]:3000/a", "http://[::1]:3000/a"], ["sv.wikipedia.org/wiki/Öland", "https://sv.wikipedia.org/wiki/%C3%96land"],
    ["rye bread", search("rye bread")], ["bread", search("bread")], ["3.14", search("3.14")], ["what is node.js?", search("what is node.js?")], ["a@example.com", search("a@example.com")], ["C# & F#", search("C# & F#")],
    ...['"example.com"', "“example.com”", "example.com,", "example.com;", "example.com!", "(example.com)", "one,two.com", "e.g."].map((w) => [w, search(w)]),
    ["example.com:8080/a", "https://example.com:8080/a"], ['www.example.com/a,b?q="x"', "https://www.example.com/a,b?q=%22x%22"], ["a_b.example.com", "https://a_b.example.com/"], ["blåbär.example", new URL("https://blåbär.example").href], ["l·l.example.com", new URL("https://l·l.example.com").href],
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

test("what tells a site where somebody came from is taken away, and nothing else is touched", () => {
  assert.equal(clean("https://a.test/x?utm_source=news&id=7&fbclid=abc#part"), "https://a.test/x?id=7#part");
  assert.equal(clean("https://a.test/x?gclid=1"), "https://a.test/x");
  for (const same of ["https://a.test/?q=a+b&c=%C3%A5&&d", "https://a.test/?utm=1&my_utm_source=2", "https://a.test/"]) assert.equal(clean(same), same);
});

test("the name of what was chosen is its first words", () => {
  assert.equal(brief("The character of Bergen is defined by its location, surrounded by mountains.\n\nMore"), "The character of Bergen is defined by its…");
  assert.equal(brief("## *Short* [words](https://a.test/x) \\*here\\*"), "Short words *here*");
  assert.equal(brief("- 28 trams"), "28 trams");
  assert.equal(brief("x".repeat(300)).length, 60);
  assert.equal(brief("| | |"), "");
});

test("a name keeps the signs that belong to a word, and no letter is cut in two", () => {
  for (const [from, to] of [
    ["snake_case_name is set", "snake_case_name is set"], ["snake\\_case\\_name is set", "snake_case_name is set"], ["Set `max_old_space` now", "Set max_old_space now"], ["växla_läge_nu", "växla_läge_nu"],
    ["_leaning_ and __heavy__ and *a* **b** ~~c~~", "leaning and heavy and a b c"], ["_leaning_, then", "leaning, then"], ["(_so_)", "(so)"], ["a \\_b\\_ c", "a _b_ c"],
  ]) assert.equal(brief(from), to, from);
  for (const sign of ["😀", "👨‍👩‍👧", "🇸🇪", "e\u0301"]) {
    const name = brief(`x${sign.repeat(60)}`);
    assert.ok(name.length <= 60 && name.length > 40);
    assert.equal(name, `x${sign.repeat((name.length - 1) / sign.length)}`, "whole ones only");
  }
  assert.equal(brief("a".repeat(80)), "a".repeat(60));
});
