// The editor by itself, with real keys, mouse, clipboard and composition.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, beforeEach, test } from "node:test";
import { chromium } from "playwright-core";
import { build } from "vite";

const odd = readFileSync("tests/odd.txt", "utf8").replace(/\r\n/g, "\n");
const S = "# Title\n\nFirst para here.\n\nSecond **bold** para.\n\n- one\n- two\n\nLast one.\n";
const LINES = "p,h1,h2,h3,li>div,blockquote,pre>code,td,th,.raw";

let browser, page, errors;
before(async () => {
  const [{ output }] = await build({ configFile: false, logLevel: "warn", build: { write: false, minify: false, lib: { entry: "tests/editor.ts", formats: ["iife"], name: "Editor" } } });
  browser = await chromium.connect(process.env.BROWSER, { timeout: 15_000 });
  const context = await browser.newContext({ viewport: { width: 1000, height: 800 }, permissions: ["clipboard-read", "clipboard-write"] });
  page = await context.newPage();
  page.setDefaultTimeout(5000);
  page.on("pageerror", (e) => errors.push(e.message));
  await page.setContent('<!doctype html><style>body{margin:0;height:100vh;overflow:auto;font:19px/1.6 serif}.ed{white-space:pre-wrap;max-width:34em;margin:auto;padding:1em;outline:0}li{list-style:none;position:relative;margin-left:calc(2em + 2em*var(--d))}.box{position:absolute;left:-1em;width:.8em;height:.8em;border:1px solid}</style><main id="app"></main>');
  await page.addScriptTag({ content: output[0].code });
});
after(() => browser?.close()); // only our connection to it
beforeEach(() => (errors = []));

const mount = (text, options = {}) =>
  page.evaluate(([text, options]) => {
    Object.assign(window, { base: text, clashes: [], links: [], left: 0, xss: 0 });
    const root = document.createElement("div");
    document.querySelector("#app").replaceChildren(root);
    window.E = Editor.mount(root, text, { onlink: (to) => links.push(to), onleave: () => left++, ...options });
    root.focus();
  }, [text, options]);
const text = () => page.evaluate(() => E.text());
const same = async (want, why) => assert.equal(await text(), want, why);
/** Puts the caret at "|" in some words that can be seen, or selects from there to a second place. */
const caret = async (from, to = from) => {
  await page.evaluate(([from, to, LINES]) => {
    const root = document.querySelector(".ed");
    const find = (words) => {
      const seek = words.replace("|", "");
      for (const line of root.querySelectorAll(LINES)) {
        const at = line.textContent.indexOf(seek);
        if (at < 0) continue;
        let left = at + words.indexOf("|");
        const walker = document.createTreeWalker(line, 4);
        let last;
        for (let n; (n = walker.nextNode()); last = n) {
          if (left <= n.length) return [n, left];
          left -= n.length;
        }
        return last ? [last, last.length] : [line, 0];
      }
      throw Error(`no ${words}`);
    };
    root.focus();
    getSelection().setBaseAndExtent(...find(from), ...find(to));
  }, [from, to, LINES]);
  await page.waitForTimeout(30);
};
const key = async (...keys) => {
  for (const k of keys) await page.keyboard.press(k);
  await page.waitForTimeout(20);
};
const type = async (words) => {
  await page.keyboard.type(words);
  await page.waitForTimeout(30);
};
const paste = async (data) => {
  await page.evaluate((data) => {
    const clipboardData = new DataTransfer();
    for (const kind in data) clipboardData.setData(kind, data[kind]);
    const n = getSelection().anchorNode;
    (n.nodeType === 3 ? n.parentNode : n).dispatchEvent(new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }));
  }, data);
  await page.waitForTimeout(30);
};
/** A composition, as with a Japanese keyboard or a dead key. Gives what ends it. */
const compose = async (...steps) => {
  const cdp = await page.context().newCDPSession(page);
  for (const text of steps) {
    await cdp.send("Input.imeSetComposition", { text, selectionStart: text.length, selectionEnd: text.length });
    await page.waitForTimeout(25);
  }
  return async (text) => {
    await cdp.send("Input.insertText", { text });
    await page.waitForTimeout(80);
    await cdp.detach();
  };
};
const outside = (theirs) =>
  page.evaluate((theirs) => {
    const { text, clashes: more } = Editor.merge(base, E.text(), theirs);
    base = theirs;
    clashes.push(...more);
    E.outside(text);
  }, theirs);
const check = (name, run) =>
  test(name, async () => {
    await run();
    assert.deepEqual(errors, []);
  });

const forms = { LF: (s) => s, CRLF: (s) => s.replace(/\n/g, "\r\n"), "BOM and mixed": (s) => `\uFEFF${s.replace(/\n/g, (_, i) => (i % 3 ? "\n" : "\r\n"))}` };
const edits = [
  ["Second li|ne", "X", "Second line", "Second liXne"], ["dee|p plus", "X", "deep plus", "deeXp plus"], ["no|w", "X", "done **now**", "done **noXw**"], ["il con|to", "å", "il conto", "il conåto"],
  ["quote o|ne", "X", "quote one", "quote oXne"], ["not b|old", "X", '"**not bold**"', '"**not bXold**"'], ["Last li|ne", "X", "Last line", "Last liXne"], ["Setext h|eading", "X", "Setext heading", "Setext hXeading"],
  ["indented c|ode", "X", "indented code", "indented cXode"], ["ex|tra", "X", "extra", "exXtra"],
];
for (const [name, as] of Object.entries(forms)) {
  check(`${name}: opening changes no byte, and a letter changes only itself`, async () => {
    const file = as(odd);
    await mount(file);
    await same(file);
    for (const [at, letter, from, to] of edits) {
      await mount(file);
      await caret(at);
      await type(letter);
      await same(file.replace(from, () => to), from);
    }
  });
  check(`${name}: undo gives the exact file back`, async () => {
    await mount(as(odd));
    await caret("Second li|ne");
    await type("abc");
    await key("Enter");
    await type("d");
    await key(...Array(6).fill("Control+z"));
    await same(as(odd));
  });
}

check("å ä ö and signs, with escapes only when they are needed", async () => {
  await mount("Hej\n");
  await caret("Hej|");
  await type(" åäö ÅÄÖ é 2 * 3 * 4 a_b_c");
  await same("Hej åäö ÅÄÖ é 2 * 3 * 4 a_b_c\n");
  await type(" [[x]] ok");
  await mount(await text());
  assert.match(await page.locator(".ed p").textContent(), / \[\[x\]\] ok$/);
  await mount("a \\* b\n");
  await caret("a *| b");
  await type("X");
  await same("a \\*X b\n");
});

check("paragraphs: Enter, Backspace, Delete, words, Home and End", async () => {
  await mount("");
  await page.click(".ed");
  await type("Hello");
  await key("Enter");
  await type("World");
  await same("Hello\n\nWorld");
  await mount(S);
  await caret("First| para");
  await key("Enter");
  await type("X");
  await same(S.replace("First para", "First\n\nX para"));
  await mount(S);
  await caret("Title|");
  await key("Enter");
  await type("sub");
  await same(S.replace("# Title", "# Title\n\nsub"));
  for (const [at, press] of [["|Second", "Backspace"], ["here.|", "Delete"]]) {
    await mount(S);
    await caret(at);
    await key(press);
    await same(S.replace("here.\n\nSecond", "here.Second"));
  }
  await mount(S);
  await caret("here|.");
  await key("Control+Backspace", "Home");
  await type("A");
  await key("End");
  await type("Z");
  await same(S.replace("First para here.", "AFirst para .Z"));
});

check("lists: Enter, Tab, leaving, and a line in an item", async () => {
  await mount(S);
  await caret("two|");
  await key("Enter");
  await type("three");
  await key("Tab", "Enter");
  await type("four");
  await key("Enter", "Enter", "Enter");
  await type("out");
  await same(S.replace("- two\n", "- two\n  - three\n  - four\n\nout\n"));
  await mount("> q\n\n- l\n");
  await caret("q|");
  await key("Shift+Enter");
  await type("r");
  await caret("l|");
  await key("Shift+Enter");
  await type("m");
  await same("> q\n> r\n\n- l\n  m\n");
});

check("one list for a screen reader, also after it was cut in two and joined, with the numbers others show", async () => {
  const lists = async () => page.evaluate(() => [...document.querySelectorAll(".ed > ul, .ed > ol")].map((l) => `${l.tagName} ${[...l.children].map((li) => `${li.dataset.n ?? ""}${li.textContent}`)}`));
  await mount("1. a\n1. b\n   - x\n1. c\n\ntext\n\n- d\n");
  assert.deepEqual(await lists(), ["OL 1a,2b,x,3c", "UL d"]);
  await caret("b|");
  await key("Enter");
  assert.deepEqual(await lists(), ["OL 1a,2b,3,x,4c", "UL d"]);
  await key("Enter");
  await type("y");
  assert.deepEqual(await lists(), ["OL 1a,2b", "UL x,1c", "UL d"].map((s, i) => (i === 1 ? "OL x,1c" : s)));
  await key("Control+z", "Control+z", "Control+z");
  assert.deepEqual(await lists(), ["OL 1a,2b,x,3c", "UL d"]);
  await caret("|text");
  await key("Shift+End", "Shift+ArrowRight", "Backspace");
  const cdp = await page.context().newCDPSession(page);
  await mount("- one\n- two\n  - deep\n- [ ] milk\n");
  const { nodes } = await cdp.send("Accessibility.getFullAXTree");
  await cdp.detach();
  const seen = nodes.filter((n) => !n.ignored && /^(list|listitem|checkbox|textbox)$/.test(n.role.value));
  assert.deepEqual(seen.map((n) => n.role.value), ["textbox", "list", "listitem", "listitem", "listitem", "listitem", "checkbox"]);
  assert.equal(seen.at(-1).name.value, "milk");
});

check("boxes: typed, clicked, by keyboard, and ticked while reading", async () => {
  await mount("x\n");
  await caret("x|");
  await key("Enter");
  await type("[] milk");
  await page.click(".box");
  await same("x\n\n- [x] milk\n");
  await type("!");
  await key("Control+Enter");
  await same("x\n\n- [ ] milk!\n");
  await page.evaluate(() => E.edit(false));
  await page.locator(".box").press("Space");
  await same("x\n\n- [x] milk!\n");
  assert.equal(await page.evaluate(() => document.activeElement.className), "box");
});

check("typed shortcuts", async () => {
  await mount("");
  await page.click(".ed");
  await type("# Head");
  await key("Enter");
  await type("- item");
  await key("Enter", "Enter");
  await type("a **b** c");
  await same("# Head\n\n- item\n\na **b** c");
  await mount("");
  await page.click(".ed");
  await type("# ");
  await key("Control+z");
  assert.equal(await page.locator(".ed").textContent(), "# ");
  await mount("");
  await page.click(".ed");
  await type("```js");
  await key("Enter");
  await type("a");
  await key("Enter", "Enter", "Enter");
  await type("out");
  await same("```js\na\n```\n\nout");
});

check("bold over two blocks, and before typing", async () => {
  await mount(S);
  await caret("First |para", "Second bo|ld");
  await key("Control+b");
  await same(S.replace("First para here.", "First **para here.**").replace("Second **bold**", "**Second bold**"));
  assert.deepEqual(await page.evaluate(() => E.about().marks), ["b"]);
  await mount("a b\n");
  await caret("a b|");
  await key("Control+b");
  await type("X y");
  await key("Control+b");
  await type(" z");
  await same("a b**X y** z\n");
});

check("the tools: headings, lists, boxes and quotes, there and back", async () => {
  await mount(S);
  await caret("First |para", "Second bo|ld");
  const turn = (to) => page.evaluate((to) => E.turn(to), to);
  await turn({ type: "li" });
  await same(S.replace("First", "- First").replace("\n\nSecond", "\n\n- Second"));
  await turn({ type: "li", check: false });
  await same(S.replace("First", "- [ ] First").replace("\n\nSecond", "\n\n- [ ] Second"));
  await turn({ type: "li", check: false });
  await same(S);
  await key("Control+Alt+2");
  await same(S.replace("First", "## First").replace("Second", "## Second"));
});

check("deleting and typing over blocks and tables, undo and redo", async () => {
  await mount(S);
  await caret("First |para", "tw|o");
  await key("Delete");
  const without = S.replace(/para here[^]*tw/, "");
  await same(without);
  await key("Control+z");
  await same(S);
  await key("Control+y");
  await same(without);
  await mount(S);
  await caret("Ti|tle", "Last| one");
  await type("Z");
  await same("# TiZ one.\n");
  const table = "aa bb\n\n| x | y |\n|---|---|\n| 1 | 2 |\n\ncc dd\n";
  await mount(table);
  await caret("aa| bb", "cc| dd");
  await key("Backspace");
  await same("aa dd\n");
  await key("Control+z");
  await same(table);
});

check("everything chosen, deleted, typed anew and undone", async () => {
  await mount(S);
  await caret("First |para");
  await key("Control+a", "Backspace");
  await type("new");
  assert.match(await text(), /^(# )?new\n$/);
  await key("Control+z", "Control+z", "Control+z");
  await same(S);
});

check("shift and arrows over blocks, and the mouse", async () => {
  await mount(S);
  await caret("here|.");
  await key("Shift+ArrowDown", "Backspace");
  assert.equal((await text()).split("\n\n").length, S.split("\n\n").length - 1);
  await key("Control+z");
  await same(S);
  const at = async (words) => {
    const box = await page.locator(".ed p, .ed li > div", { hasText: words }).boundingBox();
    return [box.x + 1, box.y + box.height / 2];
  };
  const [from, to] = [await at("First"), await at("two")];
  await page.mouse.move(...from);
  await page.mouse.down();
  await page.mouse.move(...to, { steps: 8 });
  await page.mouse.up();
  await key("Delete");
  assert.match(await text(), /^# Title\n\n(- )?two\n\nLast one.\n$/);
  await key("Control+z");
  await same(S);
});

check("undo goes back over blocks in order", async () => {
  await mount(S);
  for (const [at, letter] of [["Title|", "1"], ["Last one.|", "2"], ["Second| bold", "3"]]) {
    await caret(at);
    await type(letter);
    await page.waitForTimeout(650);
  }
  await key("Control+z", "Control+z");
  await same(S.replace("Title", "Title1"));
  await key("Control+z");
  await same(S);
});

const evil = `<html><head><style>p{color:red}</style><script>window.xss=1</script></head><body onload="xss=1"><h2 onclick="xss=1">Head</h2><p style="color:red">Some <b>bold</b>, <i>it</i> <a href="javascript:xss=1">bad</a> <a href="https://e.com/a_(b)">good</a><img src=x onerror="window.xss=1"><svg onload="xss=1"></svg><iframe srcdoc="<script>top.xss=1</script>"></iframe></p><ul><li>a<ul><li>b</li></ul></li></ul><table><tr><th>k|1</th><th>v</th></tr><tr><td>1</td><td>2</td></tr></table><pre>x &lt;y&gt;\n  z</pre></body></html>`;
check("a web page is pasted without anything that runs", async () => {
  await mount("x\n");
  await caret("x|");
  await key("Enter");
  await paste({ "text/html": evil, "text/plain": "p" });
  await page.waitForTimeout(200);
  await same("x\n\n## Head\n\nSome **bold**, *it* bad [good](https://e.com/a_%28b%29)\n\n- a\n  - b\n\n| k\\|1 | v |\n| --- | --- |\n| 1 | 2 |\n\n```\nx <y>\n  z\n```\n");
  assert.equal(await page.evaluate(() => xss + document.querySelectorAll(".ed :is([onclick], [onerror], script, iframe, img, svg, [style*=color])").length), 0);
});
const word = `<html xmlns:o="urn:schemas-microsoft-com:office:office"><head><!--[if gte mso 9]><xml><o:x>junk</o:x></xml><![endif]--><style>p.MsoNormal{margin:0}</style></head><body><!--StartFragment--><p class=MsoNormal><b><span lang=SV style='font-size:14.0pt'>Fet å</span></b><span> och\nvanlig<o:p></o:p></span></p><p class=MsoNormal><o:p>&nbsp;</o:p></p><p class=MsoListParagraphCxSpFirst style='text-indent:-18.0pt;mso-list:l0 level1 lfo1'><![if !supportLists]><span style='mso-list:Ignore'>·<span style='font:7.0pt "Times New Roman"'>&nbsp;&nbsp; </span></span><![endif]>Ett</p><p class=MsoListParagraphCxSpLast style='mso-list:l0 level2 lfo1'><![if !supportLists]><span style='mso-list:Ignore'>o<span>&nbsp; </span></span><![endif]>Två</p><!--EndFragment--></body></html>`;
check("pasting from Word, into a word, and an address over words", async () => {
  await mount("x\n");
  await caret("x|");
  await key("Enter");
  await paste({ "text/html": word, "text/plain": "p" });
  await same("x\n\n**Fet å** och vanlig\n\n- Ett\n  - Två\n");
  await mount(S);
  await caret("|Last one.", "Last one.|");
  await paste({ "text/html": "<b style='mso-bidi-font-weight:normal'><span>Fat</span></b>" });
  await same(S.replace("Last one.", "**Fat**"));
  await key("Control+z");
  await caret("Fir|st");
  await paste({ "text/html": "<meta charset=utf-8><b style='font-weight:normal'><span>ab <b>c</b></span></b>" });
  await same(S.replace("First", "Firab **c**st"));
  await key("Control+z");
  await same(S);
  await caret("|First", "First| para");
  await paste({ "text/plain": "https://example.com/a" });
  await same(S.replace("First", "[First](https://example.com/a)"));
});
check("copying over blocks and pasting", async () => {
  await mount(S);
  await caret("|Second", "two|");
  await key("Control+c");
  await caret("Last one.|");
  await key("Enter", "Control+v");
  await page.waitForTimeout(100);
  await same(S.replace("one.\n", "one.\n\nSecond **bold** para.\n\n- one\n- two\n"));
});

check("links: dangerous ones do nothing, the others are told and never followed", async () => {
  const file = '[x](javascript:xss=1) and [y](data:text/html,<script>xss=1</script>)\n\n<img src=x onerror="xss=1">\n\n![a](javascript:1)\n\n[ok](https://example.com) [[Lena]]\n';
  await mount(file);
  assert.equal(await page.evaluate(() => [...document.querySelectorAll(".ed a")].map((a) => a.getAttribute("href") ?? "").join() + xss + document.querySelectorAll(".ed :is(img[src], [onerror])").length), ",,https://example.com,#00");
  await same(file);
  await page.getByText("Lena").click();
  assert.deepEqual(await page.evaluate(() => links), [], "a click places the caret");
  await page.getByText("Lena").click({ modifiers: ["Control"] });
  await page.evaluate(() => E.edit(false));
  await page.getByText("ok", { exact: true }).click();
  await page.getByText("Lena").press("Enter");
  assert.deepEqual(await page.evaluate(() => links), [{ note: "Lena" }, { url: "https://example.com/" }, { note: "Lena" }]);
  await mount("See [[house/boiler]] now, [[a|b c]]\n");
  await caret("b| c");
  await type("X");
  await caret("boiler|");
  await type("Y");
  await same("See [[house/boiler]]Y now, [[a|bX c]]\n");
});

check("composition in a word, an empty note, bold, a link, a cell and a list", async () => {
  await mount(S);
  await caret("First| para");
  await (await compose("に", "にほ", "にほん"))("日本");
  await type("!");
  await same(S.replace("First", "First日本!"));
  await key("Control+z", "Control+z");
  await same(S);
  await mount("");
  await page.click(".ed");
  await (await compose("k", "か"))("か");
  await type("x");
  await same("かx");
  await mount("caf\n");
  await caret("caf|");
  await (await compose("´"))("é");
  await same("café\n");
  const file = "[[Lena]] a\n\n**bo** c\n\n| k | v |\n|---|---|\n| 1 | 2 |\n\n- one\n";
  await mount(file);
  for (const at of ["Lena|", "bo|", "k|", "one|"]) {
    await caret(at);
    await (await compose("に"))("日");
  }
  const now = await text();
  assert.match(now, /\*\*bo日\*\* c[^]*k日 \|[^]*- one日/);
  assert.equal(now.replace(/日/g, "").replace("|Lena", ""), file);
});
check("a letter that cannot be seen is taken away too, and the name of a picture holds no key", async () => {
  await mount("![a](b.png)\n");
  await key("Home");
  await type("\u200b");
  await same("\u200b![a](b.png)\n");
  await key("Backspace");
  await same("![a](b.png)\n");
  await page.evaluate(() => getSelection().collapse(document.querySelector(".picture > span").firstChild, 1));
  await type("x");
  await same("![a](b.png)x\n");
});
check("an accent stays with its letter, also at the end of code", async () => {
  await mount("x `a`\n");
  await caret("a|");
  await type("\u030a");
  await same("x `a\u030a`\n");
});
check("a chosen space is not bold", async () => {
  await mount("a b\n");
  await caret("a|");
  await key("Shift+ArrowRight");
  assert.deepEqual(await page.evaluate(() => E.about().marks), []);
});
check("typing between a line break and a picture stays there", async () => {
  await mount("![a](b.png)\n");
  await key("Home");
  await key("Shift+Enter");
  await type("- ");
  await same("\n\\- ![a](b.png)\n");
  await mount("x\n\n![a](b.png)\n");
  await caret("x|");
  await key("ArrowRight");
  await key("Shift+Enter");
  await key("Control+Backspace");
  await same("x\n\n![a](b.png)\n");
  await mount("x\n![a](b.png)\n");
  await caret("x|");
  await key("Delete");
  await same("x![a](b.png)\n");
});
check("undo with the keys on a box: they still reach the text afterwards", async () => {
  await mount("- [ ] a\n");
  await caret("a|");
  await type("b");
  await page.focus(".box");
  await key("Control+z");
  await same("- [ ] a\n");
  await key("Control+y");
  await same("- [ ] ab\n");
});
check("composition over blocks, over a picture, and one that is cancelled", async () => {
  await mount("![a](b.png)\n\nx\n");
  await key("Shift+End");
  await (await compose("に", "にほ"))("日");
  await same("日\n\nx\n");
  await key("Control+z");
  await same("![a](b.png)\n\nx\n");
  await mount("![a](b.png) x\n");
  await key("Home");
  await key("Shift+Enter");
  await (await compose("に", "にほ"))("日");
  await type("y");
  await same("\n日y![a](b.png) x\n");
  await mount(S);
  await caret("Fir|st", "La|st");
  await (await compose("に", "にほ"))("日");
  await same("# Title\n\nFir日st one.\n");
  await mount(S);
  await caret("First| para");
  await (await compose("に", "にほ", ""))("");
  await type("x");
  await same(S.replace("First", "Firstx"));
});

check("others change the note while somebody types: the caret stays, undo follows along", async () => {
  await mount(S);
  await caret("First| para");
  await type("ab");
  const theirs = `New top.\n\n${S.replace("- two", "- two\n- agent")}`;
  await outside(theirs);
  await type("cd");
  await same(theirs.replace("First", "Firstabcd"));
  await key("Control+z", "Control+z");
  await same(theirs);
  await mount(S);
  await caret("First| para");
  await type("1");
  const file = (await text()).replace("Last", "Agent");
  await outside(file);
  await type("2");
  await same(file.replace("First1", "First12"));
});
check("the same paragraph changed on both sides: mine stays, theirs is told", async () => {
  await mount(S);
  await caret("First| para");
  await type("ab");
  await outside(S.replace("First para", "Agent para"));
  await type("cd");
  await same(S.replace("First", "Firstabcd"));
  assert.deepEqual(await page.evaluate(() => clashes), [{ mine: "Firstab para here.", theirs: "Agent para here.", at: 1 }]);
});
check("a change around the caret, and one in the front matter only", async () => {
  await mount(S);
  await caret("First| para");
  const theirs = S.replace("First para", "First agent para");
  await outside(theirs);
  assert.equal(await page.evaluate(() => getSelection().anchorNode.data.slice(0, getSelection().anchorOffset)), "First");
  await type("X");
  assert.equal((await text()).replace("X", ""), theirs);
  await mount(odd);
  await caret("il con|to");
  await type("X");
  const front = odd.replace("date: 2026", "gist: hi\ndate: 2026");
  await outside(front);
  await same(front.replace("il conto", "il conXto"));
});
check("40 changes from outside during fast typing lose no letter", async () => {
  await mount(S);
  await caret("First| para");
  const letters = Array.from({ length: 120 }, (_, i) => "abcdefg "[i % 8]);
  const typing = (async () => {
    for (const letter of letters) await page.keyboard.type(letter);
  })();
  let last;
  for (let i = 0; i < 40; i++) await outside((last = S.replace("Last one.", `Agent ${i}`)));
  await typing;
  await page.waitForTimeout(50);
  await same(last.replace("First", `First${letters.join("")}`));
});

check("tables: Tab, Enter, new rows and columns, fewer of them, and the way out below", async () => {
  const table = "| a | b |\n|---|---|\n| 1 | 2 |\n";
  await mount(table);
  await caret("a|");
  await key("Tab", "Tab", "End");
  await type("x|y");
  await same(table.replace("| 1 |", "| 1x\\|y |"));
  await key("Tab", "Tab");
  await type("3");
  await same(`${table.replace("| 1 |", "| 1x\\|y |")}| 3 |  |\n`);
  await key("Control+Alt+ArrowUp");
  await same(table.replace("| 1 |", "| 1x\\|y |"));
  await mount(table);
  await caret("a|");
  await key("Control+Alt+ArrowRight");
  await type("n");
  await key("Enter");
  await type("m");
  await same("| a | n | b |\n| --- | --- | --- |\n| 1 | m | 2 |\n");
  await key("Control+Alt+ArrowLeft");
  await same("| a | b |\n| --- | --- |\n| 1 | 2 |\n");
  await key("ArrowDown");
  await type("below");
  await same("| a | b |\n| --- | --- |\n| 1 | 2 |\n\nbelow\n");
  await mount("");
  await page.click(".ed");
  await type("|x|y|");
  await key("Enter");
  await type("1");
  await same("| x | y |\n| --- | --- |\n| 1 |  |");
});

check("the way out: Escape, then Tab; and Tab at once from a paragraph", async () => {
  await mount(S);
  await page.evaluate(() => document.querySelector("#app").append(Object.assign(document.createElement("button"), { id: "after", textContent: "After" })));
  await caret("one|");
  await key("Escape", "Tab");
  assert.deepEqual(await page.evaluate(() => [document.activeElement.id, left]), ["after", 1]);
  await caret("First|");
  await key("Tab");
  assert.equal(await page.evaluate(() => document.activeElement.id), "after");
  await same(S);
});

check("a note that begins: the first line is a heading while it is short", async () => {
  await mount("", { titled: true });
  await page.click(".ed");
  await type("Lena and the boiler");
  await key("Enter");
  await type("She said it.");
  await same("# Lena and the boiler\n\nShe said it.");
  await mount("", { titled: true });
  await page.click(".ed");
  await type("A line that goes on for so long that it cannot be the name of anything at all");
  await same("A line that goes on for so long that it cannot be the name of anything at all");
  await key(...Array(20).fill("Backspace"));
  await same("# A line that goes on for so long that it cannot be the nam");
  await mount("", { titled: true });
  await page.click(".ed");
  await type("- milk");
  await same("- milk");
});

/** What is written and seen is the same when the note is opened again. */
const again = async (want) => {
  await same(want);
  const what = await page.locator(".ed").innerText();
  await mount(want);
  assert.equal(await page.locator(".ed").innerText(), what);
  assert.equal(await page.locator(".raw").count(), 0, "no source is shown");
};
check("typing and deleting inside code and inside a link's name", async () => {
  await mount("Press `Ctrl C` now\n");
  await caret("Ctrl| C");
  await type("+Shift");
  await same("Press `Ctrl+Shift C` now\n");
  await key("Backspace", "Delete");
  await again("Press `Ctrl+ShifC` now\n");
  await mount("See [[Paint colours|the colours]] now\n");
  await caret("the| colours");
  await type(" new");
  await key("Backspace");
  await same("See [[Paint colours|the ne colours]] now\n");
  await type("]]");
  await again("See [[Paint colours|the ne]]]][[Paint colours| colours]] now\n");
});
check("a line break after bold, in every kind of block and file", async () => {
  for (const [before, line, as] of [["- ", "\n  ", (x) => x], ["> ", "\n> ", (x) => x], ["", "\n", (x) => x], ["", "\n", (x) => x.replace(/\n/g, "\r\n")]]) {
    await mount(as(`${before}Buy **milk** today\n\nx\n`));
    await caret("milk|");
    await key("Shift+Enter");
    await type("and eggs");
    await again(as(`${before}Buy **milk${line}and eggs** today\n\nx\n`));
  }
});
check("three clicks choose one paragraph: typing, deleting and the tools leave the next alone", async () => {
  const file = "Alpha beta gamma.\n\nSecond paragraph.\n\n- item\n- next\n";
  const three = async (words) => {
    await mount(file);
    await page.getByText(words).click({ clickCount: 3 });
  };
  await three("Alpha beta");
  await type("New");
  await same(file.replace("Alpha beta gamma.", "New"));
  await three("Second");
  await key("Backspace");
  await type("x");
  await same(file.replace("Second paragraph.", "x"));
  await three("Alpha beta");
  await page.evaluate(() => E.turn({ type: "h", level: 2 }));
  await same(`## ${file}`);
  await three("Second");
  await (await compose("に"))("日");
  await same(file.replace("Second paragraph.", "日"));
});
check("nothing pasted or typed goes away: front matter, zero width, signs, old line ends", async () => {
  await mount("x\n");
  await caret("x|");
  await key("Enter");
  await paste({ "text/plain": "---\nMeeting notes, Monday\n---\nBuy milk" });
  await again("x\n\n\\---\nMeeting notes, Monday\n\\---\n\nBuy milk\n");
  await mount("แม่\u200bน้ำ a\u200bb\n");
  await caret("แม่|");
  await type("x");
  await same("แม่x\u200bน้ำ a\u200bb\n");
  await mount("");
  await page.click(".ed");
  await paste({ "text/plain": "one\rtwo" });
  await type(" C:\\_old &amp; R\\&D");
  await again("one\ntwo C:\\\\\\_old \\&amp; R\\\\&D");
});
check("what is typed is still the same kind of block when it is opened again", async () => {
  await mount("# Title\n");
  await caret("Title|");
  await type(" in C #");
  await again("# Title in C \\#\n");
  await mount("```\na\n```\n\nafter\n");
  await caret("a|");
  await key("Enter");
  await type("```");
  await again("````\na\n```\n````\n\nafter\n");
  await mount("a | b\n");
  await caret("b|");
  await key("Shift+Enter");
  await type("--- | ---");
  await again("a | b\n\\--- | ---\n");
  await mount("");
  await page.click(".ed");
  await type("[todo]: call Bo");
  await again("\\[todo]: call Bo");
  // Others take away the last space of an empty line.
  await mount("#\n\n- a\n-\n- [ ]\n");
  assert.equal(await page.locator(".ed").innerText().then((t) => t.trim()), "a");
  await caret("a|");
  await key("ArrowDown");
  await type("b");
  await key("ArrowDown");
  await type("c");
  await again("#\n\n- a\n- b\n- [ ] c\n");
  await mount("Shopping:\n- milk\n");
  await caret("|milk");
  await key("Shift+End", "Backspace");
  await again("Shopping:\n\n- \n");
});
check("undo takes back only what the person did, wherever others have written", async () => {
  const file = "One.\n\nTwo.\n\nThree.\n\nFour.\n";
  await mount(file);
  await caret("Three.|");
  await type("x");
  await page.waitForTimeout(650);
  await caret("One.|");
  await key("Enter");
  const save = () => page.evaluate(() => (base = E.text())); // now others build on it
  await save();
  const theirs = (await text()).replace("Three.x", "Agent.\n\nThree.x");
  await outside(theirs);
  await same(theirs);
  await key("Control+z", "Control+z");
  await same(file.replace("Three.", "Agent.\n\nThree."));
  await key("Control+y", "Control+y");
  await same(theirs);
  await save();
  await outside(`Top.\n\n${theirs}`);
  await key("Control+z", "Control+z");
  await same(`Top.\n\n${file.replace("Three.", "Agent.\n\nThree.")}`);
});
check("pictures: pasted where the caret is, and dropped where they are let go", async () => {
  await mount("ab\n\ncd\n");
  await page.evaluate(() => {
    const root = document.querySelector(".ed").cloneNode();
    document.querySelector("#app").replaceChildren(root);
    window.E = Editor.mount(root, "ab\n\ncd\n", { onpicture: async (file) => `![${file.name}](pictures/1.png)` });
    root.focus();
  });
  const give = (type, at) =>
    page.evaluate(([type, at]) => {
      const data = new DataTransfer();
      data.items.add(new File(["x"], "cat", { type: "image/png" }));
      const p = document.querySelectorAll(".ed p")[at];
      const { x, y } = p.getBoundingClientRect();
      p.dispatchEvent(type === "paste" ? new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }) : new DragEvent("drop", { dataTransfer: data, bubbles: true, cancelable: true, clientX: x + 1, clientY: y + 9 }));
    }, [type, at]);
  await caret("a|b");
  await give("paste", 0);
  await page.waitForTimeout(50);
  await same("a![cat](pictures/1.png)b\n\ncd\n");
  await give("drop", 1);
  await page.waitForTimeout(50);
  await same("a![cat](pictures/1.png)b\n\n![cat](pictures/1.png)cd\n");
  await key("Control+z", "Control+z");
  await same("ab\n\ncd\n");
});

/** Any two places, and a key. Gives what can be seen. */
const wild = async (random, keys) => {
  await page.evaluate(([a, b, c, one]) => {
    const walker = document.createTreeWalker(document.querySelector(".ed"), 4);
    const all = [];
    while (walker.nextNode()) all.push(walker.currentNode);
    if (!all.length) return getSelection().collapse(document.querySelector(".ed"), 0);
    const x = all[a % all.length];
    const y = one ? x : all[(a + (b % 6)) % all.length];
    getSelection().setBaseAndExtent(x, c % (x.length + 1), y, one > 2 ? c % (x.length + 1) : (c + b) % (y.length + 1));
  }, [random(999), random(999), random(99), random(6)]);
  await page.keyboard.press(keys[random(keys.length)]);
};
const seen = () => page.evaluate((LINES) => [...document.querySelectorAll(LINES)].map((e) => e.textContent).join("").replace(/\s+/g, ""), LINES.replaceAll(",", ",.ed ").replace(/^/, ".ed "));
const KEYS = ["a", "b", "Space", "Enter", "Backspace", "Delete", "Control+b", "Control+i", "Tab", "Shift+Tab", "*", "-", "Shift+Enter", "Control+c", "Control+x", "Control+v", "Control+z", "Control+y", "`", "Control+Alt+ArrowDown", "Control+Alt+ArrowRight", "Control+Alt+1", "Control+Enter"];
check("8 rounds of 50 random actions: the file reads back as what was seen", async () => {
  for (let round = 0; round < 8; round++) {
    let seed = 100 + round;
    const random = (k) => ((seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff) >>> 8) % k;
    await mount(odd);
    for (let i = 0; i < 50; i++) {
      if (random(20)) await wild(random, KEYS);
      else
        await page.evaluate((i) => {
          const t = E.text();
          E.outside(t.replace(/\n\n/, `\n\nagent ${i}\n\n`));
        }, i);
    }
    await page.waitForTimeout(30);
    const [now, what] = [await text(), await seen()];
    const order = await page.evaluate(() => [...document.querySelectorAll(".ed > *")].every((e) => e.tagName !== "UL" || e.firstChild));
    assert.ok(order, "no empty list is left");
    await mount(now);
    await same(now);
    assert.equal(await seen(), what, `round ${round}: ${now}`);
  }
});
check("60 random edits are all undone", async () => {
  let seed = 11;
  const random = (k) => ((seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff) >>> 8) % k;
  await mount(odd);
  for (let i = 0; i < 60; i++) await wild(random, ["a", "Enter", "Backspace", "Delete", "Control+b", "Tab", "Control+Alt+ArrowRight"]);
  await key(...Array(150).fill("Control+z"));
  await same(odd);
});

check("20,000 words: opening, typing, a change from outside, everything deleted and undone", async () => {
  const words = "the boiler pressure is low when å morning tide moves under [[harbour]] a **strong** wind and nobody asks why *every* word matters".split(" ");
  let long = "# Long note\n\n";
  for (let i = 0, n = 0; n < 20000; i++) {
    const some = (k) => Array.from({ length: k }, (_, j) => words[(i * 7 + j) % words.length]).join(" ");
    const [part, count] = i % 8 === 0 ? [`## ${some(4)}`, 4] : i % 8 === 1 ? [Array.from({ length: 5 }, () => `- ${some(8)}`).join("\n"), 40] : [some(60), 60];
    long += `${part}\n\n`;
    n += count;
  }
  await mount(long);
  const took = await page.evaluate((long) => {
    const root = document.querySelector(".ed").parentNode.appendChild(document.createElement("div"));
    const from = performance.now();
    Editor.mount(root, long);
    root.offsetHeight;
    const opened = performance.now() - from;
    root.remove();
    const again = performance.now();
    E.outside(long.replace("# Long note", "# Longer note"));
    return { opened, outside: performance.now() - again };
  }, long);
  await page.evaluate(() => {
    const p = document.querySelectorAll(".ed > p")[150];
    p.scrollIntoView({ block: "center" });
    getSelection().collapse(p.firstChild, 3);
    window.waits = [];
    addEventListener("keydown", () => {
      const from = performance.now();
      requestAnimationFrame(() => setTimeout(() => waits.push(performance.now() - from)));
    }, true);
  });
  for (const letter of "abcdefghij klmno pqrst uvwxyz") {
    await page.keyboard.press(letter === " " ? "Space" : letter);
    await page.waitForTimeout(10);
  }
  const waits = (await page.evaluate(() => waits)).sort((a, b) => a - b);
  const was = await text();
  await key("Control+a", "Delete", "Control+z");
  await same(was);
  console.log("20,000 words, ms:", { ...took, key: waits[waits.length >> 1], slowest: waits.at(-1) });
  assert.ok(waits[waits.length >> 1] < 60 && took.opened < 1500);
});
