// The editor by itself, with real keys, mouse, clipboard and composition.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, beforeEach, test } from "node:test";
import { chromium } from "playwright-core";
import { build } from "vite";
import { serve } from "./look.mjs";

const odd = readFileSync("tests/odd.txt", "utf8").replace(/\r\n/g, "\n");
const S = "# Title\n\nFirst para here.\n\nSecond **bold** para.\n\n- one\n- two\n\nLast one.\n";
const LINES = "p,h1,h2,h3,li>div,blockquote,pre>code,td,th,.raw";

let browser, page, errors;
before(async () => {
  const [{ output }] = await build({ configFile: false, logLevel: "warn", build: { write: false, minify: false, lib: { entry: "tests/editor.ts", formats: ["es"] } } });
  browser = await chromium.connect(process.env.BROWSER, { timeout: 15_000 });
  const context = await browser.newContext({ viewport: { width: 1000, height: 800 } });
  page = await context.newPage();
  page.setDefaultTimeout(5000);
  page.on("pageerror", (e) => errors.push(e.message));
  await serve(page, "Editor", output[0].code);
  // A clipboard of its own, since the real one is shared with every other test and program on the computer.
  await page.evaluate(() => {
    let kept = new DataTransfer();
    addEventListener("keydown", (e) => {
      const type = { c: "copy", x: "cut", v: "paste" }[e.key];
      if (!type || !e.ctrlKey || e.shiftKey || e.altKey || e.defaultPrevented) return;
      e.preventDefault();
      const clipboardData = type === "paste" ? kept : new DataTransfer();
      document.activeElement.dispatchEvent(new ClipboardEvent(type, { clipboardData, bubbles: true, cancelable: true }));
      if (clipboardData.types.length) kept = clipboardData;
    });
  });
});
after(() => browser?.close()); // only our connection to it
beforeEach(() => (errors = []));

const mount = (text, options = {}) =>
  page.evaluate(([text, options]) => {
    Object.assign(window, { base: text, clashes: [], links: [], left: 0, xss: 0 });
    const root = document.createElement("div");
    document.querySelector("#app").replaceChildren(root);
    window.E = Editor.mount(root, text, { onlink: (to) => links.push(to), onleave: () => left++, picture: show, ...options });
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
}
check("undo gives the exact file back", async () => {
  await mount(forms.CRLF(odd));
  await caret("Second li|ne");
  await type("abc");
  await key("Enter");
  await type("d");
  await key(...Array(6).fill("Control+z"));
  await same(forms.CRLF(odd));
});
check("Windows line endings stay in what is pasted, in a new code block, and when they come from outside", async () => {
  await mount("one\r\n");
  await caret("one|");
  await paste({ "text/plain": "two\n\n```\nthree\nfour\n```" });
  await same("onetwo\r\n\r\n```\r\nthree\r\nfour\r\n```\r\n");
  await mount("one\r\n");
  await caret("one|");
  await key("Enter");
  await type("```");
  await key("Enter");
  await type("x");
  await same("one\r\n\r\n```\r\nx\r\n```\r\n");
  await mount("one\n");
  await outside("one\r\n");
  await caret("one|");
  await key("Enter");
  await type("two");
  await same("one\r\n\r\ntwo\r\n");
});

check("å ä ö and signs, with escapes only when they are needed", async () => {
  await mount("Hej\n");
  await caret("Hej|");
  await type(" åäö ÅÄÖ é 2 * 3 * 4 a_b_c");
  await same("Hej åäö ÅÄÖ é 2 * 3 * 4 a_b_c\n");
  await type(" [x]] ok");
  await mount(await text());
  assert.match(await page.locator(".ed p").textContent(), / \[x\]\] ok$/);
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
  await same(S.replace("- two\n", "- two\n    - three\n    - four\n\nout\n"));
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
  assert.deepEqual(await lists(), ["OL 1a,2b", "UL x", "OL 1c", "UL d"]);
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
  await same("x\n\n## Head\n\nSome **bold**, *it* bad [good](https://e.com/a_%28b%29)\n\n- a\n    - b\n\n| k\\|1 | v |\n| --- | --- |\n| 1 | 2 |\n\n```\nx <y>\n  z\n```\n");
  assert.equal(await page.evaluate(() => xss + document.querySelectorAll(".ed :is([onclick], [onerror], script, iframe, img, svg, [style*=color])").length), 0);
});
const word = `<html xmlns:o="urn:schemas-microsoft-com:office:office"><head><!--[if gte mso 9]><xml><o:x>junk</o:x></xml><![endif]--><style>p.MsoNormal{margin:0}</style></head><body><!--StartFragment--><p class=MsoNormal><b><span lang=SV style='font-size:14.0pt'>Fet å</span></b><span> och\nvanlig<o:p></o:p></span></p><p class=MsoNormal><o:p>&nbsp;</o:p></p><p class=MsoListParagraphCxSpFirst style='text-indent:-18.0pt;mso-list:l0 level1 lfo1'><![if !supportLists]><span style='mso-list:Ignore'>·<span style='font:7.0pt "Times New Roman"'>&nbsp;&nbsp; </span></span><![endif]>Ett</p><p class=MsoListParagraphCxSpLast style='mso-list:l0 level2 lfo1'><![if !supportLists]><span style='mso-list:Ignore'>o<span>&nbsp; </span></span><![endif]>Två</p><!--EndFragment--></body></html>`;
check("pasting from Word, into a word, and an address over words", async () => {
  await mount("x\n");
  await caret("x|");
  await key("Enter");
  await paste({ "text/html": word, "text/plain": "p" });
  await same("x\n\n**Fet å** och vanlig\n\n- Ett\n    - Två\n");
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
  await mount(file, { picture: null });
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
  await mount("![a](b.png) x\n");
  await key("Home");
  await type("\u200b");
  await same("\u200b![a](b.png) x\n");
  await key("Backspace");
  await same("![a](b.png) x\n");
  await page.evaluate(() => getSelection().collapse(document.querySelector(".picture > span").firstChild, 1));
  await type("y");
  await same("![a](b.png)y x\n");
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
  await mount("![a](b.png) x\n");
  await key("Home");
  await key("Shift+Enter");
  await type("- ");
  await same("\n\\- ![a](b.png) x\n");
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
  await mount("![a](b.png) y\n\nx\n");
  await key("Shift+End");
  await (await compose("に", "にほ"))("日");
  await same("日\n\nx\n");
  await key("Control+z");
  await same("![a](b.png) y\n\nx\n");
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

const P = "![p](p.png)";
const picture = async () => {
  await page.evaluate(() => {
    const data = new DataTransfer();
    data.items.add(new File(["x"], "p", { type: "image/png" }));
    document.querySelector(".ed").dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
  });
  await page.waitForTimeout(60);
};
const pictured = (text) => mount(text).then(() => page.evaluate((text) => {
  const root = document.createElement("div");
  document.querySelector("#app").replaceChildren(root);
  window.E = Editor.mount(root, text, { picture: show, onpicture: async () => "![p](p.png)" });
  root.focus();
}, text));
const press = async (n) => {
  const { x, y, width, height } = await page.locator(".picture > img").nth(n).boundingBox();
  await page.mouse.click(x + width / 2, y + height / 2);
  await page.waitForTimeout(20);
};
const chosen = () => page.evaluate(async () => (await new Promise((go) => requestAnimationFrame(() => setTimeout(go))), [...document.querySelectorAll(".picture")].map((p) => p.classList.contains("chosen")).indexOf(true)));
check("a picture pasted at the end, at the start, in a list, beside another, alone: what comes next is after it", async () => {
  const next = { type: () => type("Z"), compose: async () => (await compose("に", "にほ"))("Z"), "Enter and type": async () => { await key("Enter"); await type("Z"); }, paste: () => paste({ "text/plain": "Z" }), "paste a page": () => paste({ "text/html": "<p>Z</p>" }) };
  for (const [name, start, keys, want] of [
    ["last", "# T\n\nOne.\n", ["Control+End", "Enter"], `# T\n\nOne.\n\n${P}\n\nZ\n`],
    ["only", "", [], `${P}\n\nZ`],
    ["first", "One.\n", ["Control+Home", "Enter", "ArrowUp"], `${P}\n\nZ\n\nOne.\n`],
    ["middle", "One.\n\nTwo.\n", ["End", "Enter"], `One.\n\n${P}\n\nZ\n\nTwo.\n`],
    ["list", "- one\n", ["Control+End", "Enter"], `- one\n- ${P}\n- Z\n`],
    ["after another", `${P}\n`, ["Control+End", "Enter"], `${P}\n\n${P}\n\nZ\n`],
  ])
    for (const [how, run] of Object.entries(next)) {
      await pictured(start);
      await key(...keys);
      await picture();
      assert.notEqual(await chosen(), -1, `${name}, ${how}: ${await text()}`);
      await run();
      await same(want, `${name}, ${how}`);
    }
});
check("a picture alone: chosen by a click and by the arrows, removed by Backspace and Delete, and written before and after", async () => {
  for (const [start, n, gone, after] of [
    [`T\n\n${P}\n\nend\n`, 0, "T\n\nend\n", `T\n\n${P}\n\nZ\n\nend\n`],
    [`T\n\n${P}\n`, 0, "T\n", `T\n\n${P}\n\nZ\n`],
    [`${P}\n\nend\n`, 0, "end\n", `${P}\n\nZ\n\nend\n`],
    [`${P}\n`, 0, "", `${P}\n\nZ\n`],
    [`${P}\n\n${P}\n`, 0, `${P}\n`, `${P}\n\nZ\n\n${P}\n`],
    [`- a\n- ${P}\n- b\n`, 0, "- a\n- \n- b\n", `- a\n- ${P}\n- Z\n- b\n`],
    [`a ${P} b\n`, -1, "a  b\n", `a ${P}Z b\n`],
  ]) {
    for (const k of n < 0 ? ["Backspace"] : ["Backspace", "Delete"]) {
      await pictured(start);
      await press(0);
      assert.equal(await chosen(), n, start);
      await key(k);
      assert.equal((await text()).trimEnd(), gone.trimEnd(), `${k} in ${start}`);
      await key("Control+z");
      await same(start);
      assert.equal(await chosen(), n, "chosen again");
    }
    await pictured(start);
    await press(0);
    await type("Z");
    await same(after);
  }
  await pictured(`one\n\n${P}\n\n${P}\n\ntwo\n`);
  for (const [there, back] of [["ArrowRight", "ArrowLeft"], ["ArrowDown", "ArrowUp"]]) {
    await key("Control+Home", "End");
    const seen = [];
    for (const k of [there, there, there, back, back, back]) {
      await key(k);
      seen.push(await chosen());
    }
    assert.deepEqual(seen, [0, 1, -1, 1, 0, -1], there);
    await type("Z");
    await same(`oneZ\n\n${P}\n\n${P}\n\ntwo\n`);
    await key("Backspace");
  }
  for (const k of ["ArrowUp", "ArrowLeft"]) {
    await pictured(`${P}\n`);
    await key("Control+Home", k);
    await type("Z");
    await same(`Z\n\n${P}\n`, k);
  }
  for (const k of ["ArrowDown", "ArrowRight"]) {
    await pictured(`One\n\n${P}\n`);
    await key("Control+End");
    assert.equal(await chosen(), 0);
    await key(k);
    await type("Z");
    await same(`One\n\n${P}\n\nZ\n`, k);
  }
  // Beside it, the first press chooses it, and an empty paragraph goes.
  await pictured(`One\n\n${P}\n\ntwo\n`);
  await caret("|two");
  await key("Backspace");
  assert.equal(await chosen(), 0);
  await same(`One\n\n${P}\n\ntwo\n`);
  await key("Backspace", "Backspace");
  await same("One\n\ntwo\n");
  await pictured(`One\n\n${P}\n`);
  await caret("One|");
  await key("Delete");
  assert.equal(await chosen(), 0);
});
check("links are made as they are typed, and for chosen words", async () => {
  await mount("");
  await type("See [[A week in Lisbon]] and [this](https://example.com/a) or [x](javascript:1).");
  await same("See [[A week in Lisbon]] and [this](https://example.com/a) or \\[x\\](javascript:1).");
  assert.deepEqual(await page.locator(".ed a").allInnerTexts(), ["A week in Lisbon", "this"]);
  const link = (to) => page.evaluate((to) => E.link(to), to);
  await mount("one two three\n");
  for (const [to, want] of [["example.com/a", "one [two](https://example.com/a) three\n"], ["Lena", "one [[Lena|two]] three\n"], ["https://b.se", "one [two](https://b.se) three\n"], ["", "one two three\n"]]) {
    await caret("one |two", "two|");
    await link(to);
    await same(want);
  }
});
check("cells: only those chosen are copied, and they go into cells", async () => {
  const data = async (...keys) => page.evaluate(() => { const d = new DataTransfer(); document.querySelector(".ed").dispatchEvent(new ClipboardEvent("copy", { clipboardData: d, bubbles: true, cancelable: true })); return Object.fromEntries([...d.types].map((t) => [t, d.getData(t)])); });
  await mount("| a | b | c |\n|---|---|---|\n| d | e | f |\n");
  await caret("|d", "e|");
  const some = await data();
  assert.equal(some["text/plain"], "d\te");
  await caret("b|");
  await paste(some);
  await same("| a | d | e |\n|---|---|---|\n| d | e | f |\n");
  await key("Control+z");
  await caret("f|");
  await paste({ "text/html": "<table><tr><td>1</td><td>2</td></tr><tr><td>3</td><td>4</td></tr></table>" });
  assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll(".ed tr")].map((r) => [...r.cells].map((c) => c.innerText.trim()).join())), ["a,b,c,", "d,e,1,2", ",,3,4"]);
});
check("a list keeps its first item at the edge, and its signs in line with the words", async () => {
  await mount("- one\n- two\n");
  await caret("|one");
  await key("Tab");
  await same("- one\n- two\n");
  await caret("|two");
  await key("Tab", "Tab");
  await same("- one\n    - two\n");
  await mount("- [ ] one\n");
  const off = await page.evaluate(() => { document.querySelector(".ed").style.lineHeight = "24px"; const [a, b] = [".box", "li > div"].map((s) => document.querySelector(`.ed ${s}`).getBoundingClientRect()); return Math.abs(a.y + a.height / 2 - b.y - b.height / 2); });
  assert.ok(off < 1, String(off));
});
check("a line break beside a picture stays when the picture goes", async () => {
  await mount(`Text before\n${P}\nand after it.\n`);
  await press(0);
  await key("Backspace");
  await same("Text before\n\nand after it.\n");
});
check("a word composed in front of the letter that holds the caret", async () => {
  await mount(`${P} x\n`);
  await page.evaluate(() => getSelection().collapse(document.querySelector(".hold").firstChild, 0));
  await (await compose("h", "he"))("hello");
  await same(`hello${P} x\n`);
});
check("Enter over a drawn line and a table leaves no table without rows, and a copied place for the caret is no letter", async () => {
  await mount("***\n\n| a |\n|---|\n| b |\n");
  await page.evaluate(() => getSelection().setBaseAndExtent(document.querySelector(".ed"), 0, document.querySelector(".ed td").firstChild, 1));
  await key("Enter");
  await type("x");
  await same("x\n\n|  |\n|---|\n|  |\n");
  await mount(`a\n\n${P}*\\[\n`);
  await key("Control+Home", "End", "Enter", "Shift+ArrowRight", "Control+x", "Control+v");
  await page.waitForTimeout(60);
  assert.ok(!(await text()).includes("\u200b"));
});
check("a caret in the frame of a picture among words: keys and composed words come after it", async () => {
  for (const [how, run] of [["keys", () => type("Z")], ["composed", async () => (await compose("に"))("Z")]])
    for (const at of [".picture", ".picture > span"]) {
      await mount(`a ${P} b\n`);
      await page.evaluate((at) => getSelection().collapse(document.querySelector(`.ed ${at}`), 0), at);
      await run();
      assert.ok([`aZ ${P} b\n`, `a Z${P} b\n`, `a ${P}Z b\n`].includes(await text()), `${how} ${at}: ${await text()}`);
    }
});
check("a composed word that is given up leaves the caret where it began", async () => {
  await mount(`after ${P}it\n`);
  await page.evaluate(() => getSelection().setBaseAndExtent(document.querySelector(".ed p").firstChild, 0, document.querySelector(".picture"), 0));
  await (await compose("k", ""))("");
  await type("Z");
  await same(`Z${P}it\n`);
});
check("Ctrl Home goes to the very beginning, also when it is a line break and a paragraph is chosen", async () => {
  await mount(`\nBdi${P}x\n\n#  ${P}ng\n`);
  await page.evaluate(() => getSelection().setBaseAndExtent(document.querySelector(".ed h1").firstChild, 0, document.querySelector(".ed h1 .picture"), 0));
  await key("Control+Home");
  await page.waitForTimeout(40);
  assert.deepEqual(await page.evaluate(() => { const s = getSelection(); return [document.querySelector(".ed p").contains(s.focusNode), s.focusOffset, s.isCollapsed]; }), [true, 0, true]);
});
check("up from a table that begins the note: what is composed goes in a cell", async () => {
  await mount("| a | b |\n|---|---|\n| c | d |\n");
  await caret("a|");
  await key("ArrowUp");
  await (await compose("h", "he"))("hello");
  assert.match(await text(), /^\| (helloa|ahello) \| b \|\n/);
});
check("if the browser has moved the caret by itself, the editor's place counts", async () => {
  await mount("First.\n\nLast.\n");
  await caret("Last.|");
  await page.evaluate(() => document.querySelector(".ed").addEventListener("keydown", () => getSelection().collapse(document.querySelector(".ed p").firstChild, 0)));
  await type("Z");
  await same("First.\n\nLast.Z\n");
  await key("Backspace", "Backspace");
  await same("First.\n\nLast\n");
  await key("Enter");
  await type("Y");
  await same("First.\n\nLast\n\nY\n");
});

check("the last word before a picture is deleted, and the caret stays before the picture", async () => {
  for (const [start, end] of [["", ""], ["- ", "\n- four"], ["1. ", "\n2. four"], ["> ", ""], ["- a\n- ", ""]])
    for (const line of ["two\n", ""])
      for (const [word, k, at] of [["linesrhello", "Control+Backspace", "linesrhello|"], ["x", "Backspace", "x|"], ["x", "Delete", "|x"], ["word", "Control+Delete", "|word"], ["x word", "Control+Delete", "x |word"]]) {
        const indent = line && start ? (start === "> " ? "> " : " ".repeat(start.split("\n").at(-1).length)) : "";
        const note = (w) => `${start}${line}${indent}${w}![](a.png)${end}\n`;
        await mount(note(word));
        await caret(at);
        await key(k);
        if (word === "x word") {
          await type("q");
          await same(note("x q"));
          continue;
        }
        const picture = await page.evaluate(() => !!document.querySelector(".chosen"));
        assert.equal(picture, !line, `${k} in ${JSON.stringify(note(word))}`);
        if (!line) continue; // it stands alone now, and is chosen
        await type("q");
        await same(note("q"), `${k} in ${JSON.stringify(note(word))}`);
      }
});

check("a picture never takes words that were not chosen for it", async () => {
  const bring = (kind, wait, x = 0, y = 0) =>
    page.evaluate(([kind, x, y]) => {
      const data = new DataTransfer();
      data.items.add(new File(["x"], "a.png", { type: "image/png" }));
      const root = document.querySelector(".ed");
      root.dispatchEvent(kind === "drop" ? new DragEvent("drop", { dataTransfer: data, bubbles: true, cancelable: true, clientX: x, clientY: y }) : new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
    }, [kind, x, y]).then(() => page.waitForTimeout(wait));
  const slow = () => page.evaluate(() => {
    const root = document.createElement("div");
    document.querySelector("#app").replaceChildren(root);
    window.E = Editor.mount(root, "one two\n\nthree four\n", { picture: show, onpicture: () => new Promise((go) => setTimeout(go, 150, "![](a.png)")) });
  });
  // Dropped where there is no place in the text.
  await slow();
  await caret("|two", "two|");
  await bring("drop", 250, -500, -500);
  await same("one two![](a.png)\n\nthree four\n");
  // Chosen while the picture is being saved.
  await slow();
  await caret("one two|");
  await bring("paste", 0);
  await caret("|four", "four|");
  await page.waitForTimeout(300);
  await same("one two![](a.png)\n\nthree four\n");
  // And at the same place in another paragraph.
  await slow();
  await caret("|one", "one|");
  await bring("paste", 0);
  await caret("|thr", "thr|");
  await page.waitForTimeout(300);
  await same("![](a.png)one two\n\nthree four\n");
  // Chosen for it.
  await slow();
  await caret("|four", "four|");
  await bring("paste", 300);
  await same("one two\n\nthree ![](a.png)\n");
});

const Q = "Notes:\n";
check("rows, columns and boxes from other places are pasted with their words apart", async () => {
  const vs = (lines) => `<meta charset='utf-8'><div style="color: #ccc;font-family: Consolas, 'Courier New', monospace;font-weight: normal;white-space: pre;">${lines}</div>`;
  for (const [html, plain, want] of [
    ["<table><tr><td>120</td></tr><tr><td>45</td></tr><tr><td>7</td></tr></table>", "120\n45\n7", "120\n45\n7"],
    ["<table><tr><td>120</td><td>45</td><td>7</td></tr></table>", "", "120 | 45 | 7"],
    ["<table><tr><td>Anna 120</td><td></td><td>Lund</td></tr></table>", "", "Anna 120 | Lund"],
    // A flex box: the browser leaves its style out, and only the plain text tells.
    ["<span>Price today</span><span>120</span>", "Price today\r\n120", "Price today 120"],
    ["<b>Pri</b>ce<!-- --> tod<i>ay</i>.", "Price today.", "**Pri**ce tod*ay*."],
    ['<span style="display: block">Price today</span><span style="display: block">120</span>', "", "Price today\n\n120"],
    ['<p>Use <code style="display: inline-block">npm</code>, then <span style="margin-left: 9px">go</span></p>', "", "Use `npm`, then go"],
    ["<table><caption>Sums</caption><tr><td>a</td><td>b</td></tr><tr><td>c</td><td>d <table><tr><td>e</td><td>f</td></tr><tr><td>g</td><td>h</td></tr></table></td></tr></table>", "", "Sums\n\n| a | b |\n| --- | --- |\n| c | d e f g h |"],
    ["<table><tr><td><h2>Head</h2><p>One</p><p>Two</p></td></tr></table>", "", "## Head\n\nOne\n\nTwo"],
    [vs("<div><span>if</span><span> (a) {</span></div><div><span>  b();</span></div><br><div>}</div>"), "", "```\nif (a) {\n  b();\n\n}\n```"],
    [vs("<div>  <span>npm</span></div>"), "", "npm"],
    ['<ul><li><input type="checkbox" checked> done</li><li><label><input type="checkbox"> to do</label></li><li>plain<ul><li><input type="checkbox" checked>in it</li></ul></li></ul>', "", "- [x] done\n- [ ] to do\n- plain\n    - [x] in it"],
  ]) {
    await mount(Q);
    await caret("Notes:|");
    await key("Enter");
    await paste({ "text/html": html, "text/plain": plain });
    await same(`${Q}\n${want}\n`, html);
  }
  for (const [data, want] of [
    [{ "text/plain": "\nline one" }, "sta\nline onert\n"],
    [{ "text/plain": "line one\r\n" }, "staline one\nrt\n"],
    [{ "text/plain": " one ", "text/html": "<span> one </span>" }, "sta one rt\n"],
    [{ "text/plain": "\none\n\ntwo\n" }, "sta\none\n\ntwo\nrt\n"],
    [{ "text/plain": "\n- one\n- two\n" }, "sta\n\n- one\n- two\n\nrt\n"],
  ]) {
    await mount("start\n");
    await caret("sta|rt");
    await paste(data);
    await same(want);
  }
});
check("made-up pages: words that are apart stay apart, and none go missing", async () => {
  const fault = await page.evaluate(([seed, rounds]) => {
    let x = seed;
    let fault = null;
    const random = (n) => ((x = (Math.imul(x, 1103515245) + 12345) & 0x7fffffff) >>> 8) % n;
    const some = (list) => list[random(list.length)];
    for (let round = 0; round < rounds; round++) {
      const words = [];
      let glue = false;
      const apart = (html) => ((glue = false), html);
      const word = () => {
        const w = `w${words.length}${some(["", "å", "x"])}${Math.random().toString(36).slice(2, 5)}`;
        glue ? (words[words.length - 1] += w) : words.push(w);
        glue = true;
        return w + (random(3) ? "" : apart(some([" ", "\n  ", "&nbsp;"])));
      };
      const many = (one, most = 3) => Array.from({ length: 1 + random(most) }, one).join("");
      const around = (tag, inside, more = "") => apart(`<${tag}${more}>`) + inside() + apart(`</${tag}>`);
      const inline = (deep = 0) => many(() => {
        const kind = random(deep > 2 ? 3 : 14);
        if (kind < 5) return word();
        if (kind < 8) return ((tag) => `<${tag}>${inline(deep + 1)}</${tag}>`)(some(["b", "i", "em", "span", deep === 2 ? "a" : "sup", "code", "font", "u", "small", "s", "o:p", "label"]));
        if (kind === 8) return apart(some(["<br>", "<img>", "<input>", "<svg></svg>", "<button>no</button>"]));
        if (kind === 9) return some(["<!-- x -->", "<script>no()</script>", '<span style="display:none">no</span>', "<wbr>"]);
        if (kind < 12) return around(some(["span", "b", "code"]), () => inline(deep + 1), ` style="${some(["display:block", "display:inline-block", "display:inline-table", "display:table-cell", "float:right", "position:absolute", "margin-left:8px", "margin:0 1em"])}"`);
        return around("span", () => many(() => around("span", () => inline(deep + 1))), ` class="${some(["flex", "column", "grid"])}"`);
      }, 4);
      const block = (deep = 0) => many(() => {
        const kind = random(deep > 2 ? 3 : 11);
        const inner = () => block(deep + 1);
        if (kind < 3) return around(some(["p", "h2", "h5", "address", "summary"]), inline);
        if (kind === 3) return around(some(["div", "section", "blockquote", "center", "fieldset", "form", "figure"]), inner);
        if (kind === 4) return around(some(["ul", "ol"]), () => many(() => around("li", () => inline() + (random(3) ? "" : inner()))));
        if (kind === 5) return around("dl", () => many(() => around("dt", inline) + around("dd", inline)));
        if (kind === 6) return around("div", () => many(() => around("div", () => many(() => around("div", inline, ' class="td"'))), 'class="tr"'));
        if (kind === 7) return around("div", () => many(() => around(some(["span", "b", "div"]), inline)), ` class="${some(["flex", "column", "grid"])}"`);
        if (kind === 8) return around("div", () => inline());
        const wide = 1 + random(3);
        return around("table", () => (random(4) ? "" : around("caption", inline)) + many(() => around("tr", () => Array.from({ length: wide }, () => around(some(["td", "th"]), () => (random(4) ? (random(5) ? inline() : "") : inner()))).join(""))));
      });
      const html = random(4) ? block() : inline();
      const root = document.querySelector("#app");
      root.innerHTML = html;
      // The page it comes from has its styles, whatever the policy is here.
      for (const e of root.querySelectorAll("[style]")) e.style.cssText = e.getAttribute("style");
      const all = Editor.fromHtml(html, root.innerText);
      const got = Editor.stringify({ front: "", blocks: all, end: "", eol: "\n" });
      // Letters only: the marks may stand in the middle of a word.
      const said = got.replace(/\[((?:\\.|[^\]\\])*)\]\([^)]*\)/g, "$1").replace(/[*_`~\\]/g, "").split(/[^\p{L}\p{N}]+/u).filter((w) => /^w\d/.test(w));
      if (JSON.stringify(said) !== JSON.stringify(words)) {
        const i = words.findIndex((w, i) => w !== said[i]);
        // The shortest one tells most.
        if (!fault || html.length < fault.html.length) fault = { round, want: words.slice(i, i + 3), got: said.slice(i, i + 3), html, said: got };
      }
    }
    return fault;
  }, [Number(process.env.SEED ?? 1), Number(process.env.ROUNDS ?? 1500)]);
  assert.equal(fault, null);
});
const numbers = () => page.evaluate(() => [...document.querySelectorAll(".ed li")].map((li) => (li.parentNode.tagName === "OL" ? getComputedStyle(li, "::before").content && li.dataset.n : "•")).join(" "));
check("a numbered list shows its numbers after undo, a paste and a change from outside", async () => {
  const three = "1. mix\n2. rest\n3. bake";
  const around = `Bread:\n\n${three}\n\nEat.\n`;
  await mount(around);
  await caret("|Bread", "Eat.|");
  await key("Delete", "Control+z");
  assert.equal(await numbers(), "1 2 3");
  for (const data of [{ "text/plain": around }, { "text/html": "<p>Bread:</p><ol><li>mix</li><li>rest</li><li>bake</li></ol><p>Eat.</p>" }]) {
    await mount("x\n");
    await caret("x|");
    await key("Enter");
    await paste(data);
    assert.equal(await numbers(), "1 2 3");
  }
  await mount("x\n");
  await page.evaluate((t) => E.outside(t), `x\n\n${around}\n- a\n\n4. four\n5. five\n`);
  assert.equal(await numbers(), "1 2 3 • 4 5");
});
check("letters typed over a choice that ends on a picture take its place", async () => {
  for (const [note, from] of [
    ["![](a.png)\n\nBelow it\n", "Below| it"], ["Above ![](a.png) it\n\nBelow it\n", "Below| it"], ["Before\n\n![](a.png)\n", "Bef|ore"],
  ]) {
    for (const back of [false, true]) {
      await mount(note);
      await caret(from);
      await page.evaluate((back) => {
        const s = getSelection();
        const box = document.querySelector(".ed .picture");
        const [n, o] = [s.anchorNode, s.anchorOffset];
        back ? s.setBaseAndExtent(box, 0, n, o) : s.setBaseAndExtent(n, o, box, 0);
      }, back);
      await page.waitForTimeout(30);
      await type("Zq");
      const now = await text();
      assert.match(now, /Zq/, `${note} ${back} gave ${now}`);
      await key("Control+z");
      await same(note);
    }
  }
});
check("a picture that is slow to save comes where it was pasted, whatever happens meanwhile", async () => {
  const start = (text, wait = 250) => page.evaluate(([text, wait]) => {
    const root = document.createElement("div");
    document.querySelector("#app").replaceChildren(root);
    window.n = 0;
    window.E = Editor.mount(root, text, { picture: show, onpicture: () => new Promise((go) => setTimeout(go, wait, `![](${++n}.png)`)) });
    root.focus();
  }, [text, wait]);
  const give = (count = 1) => page.evaluate((count) => {
    const data = new DataTransfer();
    for (let i = 0; i < count; i++) data.items.add(new File(["x"], "a.png", { type: "image/png" }));
    document.querySelector(".ed").dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
  }, count);
  const here = () => page.waitForFunction(() => !E.arriving());
  // One writes on, in the same place and in others.
  await start("one two\n\nthree\n");
  await caret("one| two");
  await give();
  await type("abc");
  await caret("three|");
  await key("Enter");
  await type("four");
  await here();
  await type("X");
  await same("one![](1.png)abc two\n\nthree\n\nfourX\n");
  // What was chosen is typed over.
  await start("one two\n");
  await caret("|two", "two|");
  await give();
  await type("abc");
  await here();
  await same("one ![](1.png)abc\n");
  // Somebody else writes above, and what was before it is undone.
  await start("one\n\ntwo\n");
  await caret("two|");
  await give();
  await page.evaluate(() => E.outside("New.\n\none\n\ntwo\n"));
  await caret("|one");
  await key("Backspace");
  await here();
  await same("New.one\n\ntwo![](1.png)\n");
  // Several, and in an empty paragraph.
  await start("one\n");
  await caret("one|");
  await key("Enter");
  await give(2);
  await here();
  await type("X");
  await same("one\n\n![](1.png)\n\n![](2.png)\n\nX\n");
  // Two pastes at the same place, one after the other.
  await start("one\n");
  await caret("one|");
  await give();
  await page.waitForTimeout(60);
  await give();
  await here();
  await same("one![](1.png)![](2.png)\n");
  // The page is gone.
  await start("one two\n");
  await caret("one| two");
  await give();
  await page.evaluate(() => document.querySelector(".ed").remove());
  await here();
  await same("one![](1.png) two\n");
});
check("cut beside a picture and put back at once, all is as it was", async () => {
  for (const [note, from, to] of [["Under ![](a.png)\n", "|Under ", "Under |"], ["![](a.png) after\n", "| after", " after|"], ["- Under![](a.png)\n- x\n", "|Under", "Under|"]]) {
    await mount(note);
    await caret(from, to);
    await key("Control+x");
    assert.match(await text(), /^(- )?!\[\]\(a.png\)\n/);
    await key("Control+v");
    await page.waitForTimeout(60);
    await same(note);
  }
  // But not once the picture has been clicked.
  await mount("Under![](a.png)\n");
  await caret("|Under", "Under|");
  await key("Control+x");
  await page.locator(".ed .picture").click();
  await key("Control+v");
  await page.waitForTimeout(60);
  await same("![](a.png)\n\nUnder\n");
});
check("the first item becomes a paragraph, and the rest is still a list to other programs", async () => {
  await mount("1. one\n2. two\n3. three\n");
  await caret("|one");
  await key("Backspace");
  await same("one\n\n2. two\n3. three\n");
  await key("Control+z");
  await same("1. one\n2. two\n3. three\n");
});

check("a question and its answer stand on lines after each other, however they came there", async () => {
  // Typed.
  await mount("One.\n");
  await caret("One.|");
  for (const line of ["Q: Why?", "A: Because.", "Q: When?", "A: Now, [[Lena]]"]) {
    await key("Enter");
    await type(line);
  }
  const both = "One.\n\nQ: Why?\nA: Because.\n\nQ: When?\nA: Now, [[Lena]]\n";
  await same(both);
  await mount(both);
  assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll(".ed p")].map((p) => p.textContent)), ["One.", "Q: Why?", "A: Because.", "Q: When?", "A: Now, Lena"]);
  await caret("|One");
  await type("X");
  await same(`X${both}`);
  // An answer that others have written before a person: elsewhere nothing is moved, there it becomes one.
  const old = "One.\r\n\r\n\r\nQ: Why?\r\n\r\nA: Because.\r\n\r\nQ: b\r\nA: c\r\nQ: d\r\nA: e\r\nmore of it\r\n";
  await mount(old);
  await same(old);
  await caret("One|");
  await type("X");
  await same(old.replace("One", "OneX"));
  await caret("Because|");
  await type("X");
  await same(old.replace("One", "OneX").replace("?\r\n\r\nA: Because", "?\r\nA: BecauseX"));
  await key("Control+z", "Control+z");
  await same(old);
  // Typed and taken away again is not written.
  await mount("Q: a\n\nA: b\n");
  await caret("b|");
  await type("x");
  await key("Backspace");
  await same("Q: a\n\nA: b\n");
  // It is no question any more, and is one again.
  await mount("Q: a\nA: b\n");
  await caret("|A: b", "A:| b");
  await type("Hm");
  await same("Q: a\n\nHm b\n");
  await key("Control+z");
  await same("Q: a\nA: b\n");
  // The first line of a note that is begun.
  await mount("", { titled: true });
  await type("Q: Why?");
  await key("Enter");
  await type("A: So.");
  await same("Q: Why?\nA: So.");
  // Joined, and parted.
  await mount("Q: a\nA: b\n");
  await caret("|A: b");
  await key("Backspace");
  await same("Q: aA: b\n");
  await key("Enter");
  await same("Q: a\nA: b\n");
  assert.equal(await page.evaluate(() => E.shown("Q: a\nA: b")?.textContent), "A: b");
});

check("the numbers go on after a paragraph that belongs to an item", async () => {
  await mount("1. a\n1. b\n2. c\n\n   more of c\n3. d\n\nApart.\n\n7. e\n");
  assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll(".ed li")].map((li) => li.dataset.n)), ["1", "2", "3", "4", "7"]);
});
check("backticks in two cells of a row leave them two cells", async () => {
  await mount("| a | b |\n|---|---|\n| y | z |\n");
  await caret("y|");
  await type("```");
  await caret("z|");
  await type("```");
  await mount(await page.evaluate(() => E.text()));
  assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll(".ed td")].map((c) => c.textContent)), ["y```", "z```"]);
});

check("styles are read from what is pasted, whatever the policy is", async () => {
  const from = async (html, want, plain = "") => {
    await mount("");
    await paste({ "text/html": html, "text/plain": plain });
    await same(want, html);
  };
  await from(`<meta charset="utf-8"><b style="font-weight:normal;" id="docs-internal-guid-1"><p dir="ltr"><span style="font-weight:400;font-style:normal;white-space:pre-wrap;">Plain and </span><span style="font-weight:700;font-style:normal">bold</span><span style="font-weight:400;font-style:italic"> slanted</span></p></b>`, "Plain and **bold** *slanted*");
  await from('<p>Price <span style="display: none">old 99</span>120</p>', "Price 120");
  await from(`<div style="font-family: Consolas, 'Courier New', monospace;white-space: pre;"><div><span style="color: #c586c0;">if</span> (a) {</div><div>    b();</div><div>}</div></div>`, "```\nif (a) {\n    b();\n}\n```");
});
check("a block with a margin, or one that floats, is still what it is", async () => {
  const from = async (html, want) => {
    await mount("");
    await paste({ "text/html": html, "text/plain": "" });
    await same(want, html);
  };
  const inch = "margin-left:.5in";
  for (const style of ["margin: 0 24px", "margin-left: 1.6em", "float: left", "position: absolute", "display: inline-block"]) {
    await from(`<h2 style="${style}">Title</h2><p style="${style}">One.</p><p style="${style}">Two.</p>`, "## Title\n\nOne.\n\nTwo.");
    await from(`<ol style="${style}"><li style="${style}">a<ol style="${style}"><li style="${style}">b</li></ol></li><li>c</li></ol>`, "1. a\n    1. b\n1. c");
    await from(`<div>Hi</div><blockquote style="${style}">Said before.</blockquote>`, "Hi\n\n> Said before.");
    await from(`<pre style="${style}">a\n  b</pre>`, "```\na\n  b\n```");
  }
  await from(`<p style="${inch};mso-list:l0 level1 lfo1">Top</p><p style="${inch};mso-list:l0 level2 lfo1">Under A</p><p style="${inch};mso-list:l0 level2 lfo1">Under B</p>`, "- Top\n    - Under A\n    - Under B");
  await from('<p>Anna<span style="margin-left: 8px">12</span><span style="float: right">Lund</span></p>', "Anna 12 Lund");
});
check("cells that are merged keep the others in their columns", async () => {
  const from = async (rows, want) => {
    await mount("");
    await paste({ "text/html": `<table>${rows}</table>` });
    await same(want, rows);
  };
  await from("<tr><th>Day<th>Time<th>What</tr><tr><td rowspan=2>Mon<td>9<td>Bread</tr><tr><td>10<td>Tea</tr><tr><td>Tue<td colspan=2>Rest</tr>", "| Day | Time | What |\n| --- | --- | --- |\n| Mon | 9 | Bread |\n|  | 10 | Tea |\n| Tue | Rest |  |");
  await from("<tr><td colspan=9>All</tr><tr><td>a<td rowspan=0>b</tr><tr><td>c</tr>", "| All |  |\n| --- | --- |\n| a | b |\n| c |  |");
});
check("a list is written so that every program reads it alike, and only what is changed is written anew", async () => {
  // A step in is four spaces, whatever sign is above.
  for (const [sign, next] of [["-", "-"], ["1.", "1."], ["10.", "1."], ["- [ ]", "- [ ]"], ["100.", "1."]]) {
    await mount(`${sign} a\n`);
    await caret("a|");
    await key("Enter");
    await type("b");
    await key("Tab");
    await same(`${sign} a\n${sign === "100." ? "     " : "    "}${next} b\n`);
  }
  // What is there keeps its steps, and so does what comes beside it.
  await mount("1. a\n  1. b\n  2. c\n2. d\n");
  await caret("c|");
  await type("x");
  await key("Enter");
  await type("e");
  await same("1. a\n  1. b\n  2. cx\n  3. e\n2. d\n");
  // Its parent is a paragraph, or gone: those below would be code.
  const deep = "- a\n    - b\n    - c\n        - d\n\n          more\n- e\n";
  await mount(deep);
  await caret("|a");
  await key("Backspace");
  await same("a\n\n- b\n- c\n    - d\n\n      more\n- e\n");
  await key("Control+z");
  await same(deep);
  await mount(`x\n\n${deep}`);
  await caret("x|", "a|");
  await key("Delete");
  await same("x\n- b\n- c\n    - d\n\n      more\n- e\n");
  // Pasted without its parent.
  await mount("x\n");
  await caret("x|");
  await key("Enter");
  await paste({ "text/x-minna": "    - b\n    - c", "text/plain": "b\nc" });
  await same("x\n\n- b\n- c\n");
  // A paragraph and a second line go in with their item.
  await mount("1. a\n2. b\n\n   more\n3. c\n");
  await caret("b|");
  await key("Tab");
  await same("1. a\n    1. b\n\n       more\n3. c\n");
  await mount("1. a\n");
  await caret("a|");
  await key("Shift+Enter");
  await type("b");
  await same("1. a\n   b\n");
  // A paragraph between two lists that is empty is not in the file, and they are still two.
  await mount("- a\n\nx\n\n  - b\n");
  await caret("|x", "x|");
  await key("Delete");
  await same("- a\n\n- b\n");
  // An empty one below its parent would make a heading of it.
  await mount("- a\n- \n");
  await caret("a|");
  await key("ArrowDown", "Tab");
  await same("- a\n\n    - \n");
  await type("b");
  await same("- a\n    - b\n");
});
check("words in an item or a quote that look like a list are words elsewhere too, but not what others have written so", async () => {
  await mount("- a\n\n> b\n\n- - c\n- > d\n");
  await caret("|a");
  await type("1. ");
  await caret("|b");
  await type("- ");
  await caret("d|");
  await type("x");
  await same("- 1\\. a\n\n> \\- b\n\n- - c\n- > dx\n");
});
check("a picture that is copied goes into a cell as a picture", async () => {
  await mount("x ![one](a.png)\n\n| a | b |\n|---|---|\n| c | d |\n");
  await page.evaluate(() => {
    const at = document.querySelector(".ed .picture");
    document.querySelector(".ed").focus();
    getSelection().setBaseAndExtent(at.parentNode, [...at.parentNode.childNodes].indexOf(at), at.parentNode, [...at.parentNode.childNodes].indexOf(at) + 1);
  });
  await key("Control+c");
  await caret("c|");
  await key("Control+v");
  assert.match(await text(), /\| c!\[one\]\(a\.png\) \| d \|/);
  assert.equal(await page.locator(".ed td .picture").count(), 1);
});
const depths = () => page.evaluate(() => [...document.querySelectorAll(".ed li")].map((li) => li.textContent + li.style.getPropertyValue("--d") + li.ariaLevel).join(" "));
check("items stand as deep as the file says, wherever they are put", async () => {
  const both = async (want) => {
    assert.equal(await depths(), want);
    await mount(await text());
    assert.equal(await depths(), want);
  };
  const list = "- a\n  - b\n  - c\n- d\n";
  await mount(list);
  await caret("|b", "c|");
  await key("Control+x", "Control+v");
  await both("a01 b12 c12 d01");
  await mount(list);
  await caret("|b", "c|");
  await key("Control+c");
  await caret("d|");
  await key("Enter", "Control+v");
  await both("a01 b12 c12 d01 b12 c12");
  await key("Control+z");
  // Out of its list the first one is at the edge.
  await mount("- a\n  - b\n    - c\n");
  await caret("|b");
  await key("Backspace");
  await both("a01 b01 c12");
  // A paragraph with a space before it belongs to the item above, and what follows stays where it was.
  await mount("- a\n\nmore\n\n  - b\n");
  assert.equal(await depths(), "a01 b01");
  await caret("|more");
  await type(" ");
  await both("a01 b01");
  // Without its list it is a paragraph like others, and not code. Undo gives back every space.
  const more = "1. a\n   - b\n\n     more ![](a.png)\n\nend\n";
  await mount(more);
  await caret("|a", "b|");
  await key("Delete", "Backspace");
  await same("more ![](a.png)\n\nend\n");
  await key("Control+z", "Control+z");
  await same(more);
  // In a list with wide steps, one step is one step.
  await mount("- a\n    - b\n    - c\n");
  await caret("c|");
  await key("Tab");
  await both("a01 b12 c23");
  await caret("c|");
  await key("Shift+Tab");
  await both("a01 b12 c12");
});
check("a mark goes on over the edge of another, both ways", async () => {
  const [sign, keys] = [{ b: "**", i: "*", s: "~~", c: "`" }, { b: "Control+b", i: "Control+i", c: "Control+e" }];
  for (const one of "bisc")
    for (const two of "bic")
      for (const [first, from, to] of [["a", "|bb", "cc|"], ["b", "|aa", "bb|"]]) {
        if (one === two) continue;
        const [x, y] = first === "a" ? [`${sign[one]}aa bb${sign[one]} cc`, [0, 1]] : [`aa ${sign[one]}bb cc${sign[one]}`, [1, 2]];
        await mount(`The ${x} end\n`);
        await caret(from, to);
        await key(keys[two]);
        const tag = { b: "STRONG", i: "EM", s: "S", c: "CODE" };
        const marks = () => page.evaluate(([words]) => words.map((word) => {
          const walker = document.createTreeWalker(document.querySelector(".ed"), 4);
          for (let n; (n = walker.nextNode()); ) if (n.data.includes(word)) {
            const out = [];
            for (let e = n.parentElement; !e.matches("p"); e = e.parentElement) out.push(e.tagName);
            return out.sort().join();
          }
        }), [["aa", "bb", "cc"]]);
        const want = [0, 1, 2].map((i) => [...(y.includes(i) ? [tag[one]] : []), ...((first === "a" ? i > 0 : i < 2) ? [tag[two]] : [])].sort().join());
        assert.deepEqual(await marks(), want, `${one} ${two} ${x}`);
        const written = await text();
        await mount(written);
        assert.deepEqual(await marks(), want, written);
        await caret(from, to);
        await key(keys[two]);
        assert.deepEqual(await marks(), [0, 1, 2].map((i) => (y.includes(i) ? tag[one] : "")), written);
      }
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

test("chosen words become an answer, after what they stand in, and one undo takes it back", async () => {
  const ask = async (from, to, key) => {
    await caret(from, to);
    await page.evaluate(() => E.ask());
    await page.keyboard.type(key);
  };
  for (const [from, to, want] of [
    ["First |para", "para| here", S.replace("here.\n\n", "here.\n\nQ: Which?\nA: para\n\n")],
    ["|one", "one|", S.replace("- two\n\n", "- two\n\nQ: Which?\nA: one\n\n")],
    ["|Last", "Last| one", `${S}\nQ: Which?\nA: Last\n`],
    ["First| para", "Second| bold", S.replace("para.\n\n- one", "para.\n\nQ: Which?\nA: para here. Second\n\n- one")],
  ]) {
    await mount(S);
    await ask(from, to, "Which?");
    await same(want, from);
    for (let i = 0; i < 2; i++) await page.keyboard.press("Control+z");
    await same(S, `${from}, undone`);
  }
  await mount("Q: How hot is it?\nA: Hot\n\nEnd\n");
  await ask("How |hot", "hot| is", "Which?");
  await same("Q: How hot is it?\nA: Hot\n\nQ: Which?\nA: hot\n\nEnd\n");
});

test("what is left of an item is a paragraph, and the next number is still an item to others", async () => {
  await mount("Top\n\n1. a\n   - b\n\n     more\n2. c\n");
  await caret("To|p", "|more");
  await page.keyboard.press("Delete");
  await same("To\n\nmore\n\n2. c\n");
  await page.keyboard.press("Control+z");
  await same("Top\n\n1. a\n   - b\n\n     more\n2. c\n");
});

// ---------------------------------------------------------------- what a plugin writes

/** Writes instead of what is chosen, as a plugin does, and undoes it in one step. */
async function puts(first, from, to, words, want) {
  await mount(first);
  if (from) await caret(from, to);
  await page.evaluate((words) => E.said().put(words), words);
  await same(want, JSON.stringify(words));
  await page.evaluate(() => E.undo());
  await same(first, `${JSON.stringify(words)}, undone in one step`);
}

test("a plugin writes over nothing that was not chosen, and signs that mean nothing where they come are written as they are", async () => {
  const table = "| ab | cd |\n|---|---|\n| ef | gh |\n";
  const own = "| 1 | 2 |\n|---|---|\n| 3 | 4 |";
  await puts(table, "|ab", "|ab", own, `${table}\n${own}\n`);
  await puts(table, "a|b", "e|f", own, `| a |  |\n|---|---|\n| f | gh |\n\n${own}\n`);
  await puts(table, "|ab", "gh|", own, `| 1 | 2 |\n|---|---|\n| 3 | 4 |\n`);
  // A person's own paste does, and one step brings back what was there.
  await mount(table);
  await caret("|ab");
  await page.evaluate((own) => { const data = new DataTransfer(); data.setData("text/plain", own); data.setData("text/x-minna", own); document.querySelector(".ed").dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true })); }, own);
  await same(`${own}\n`);
  await page.keyboard.press("Control+z");
  await same(table);
  await puts("| ab |  |\n|---|---|\n| ef |  |\n", "|ab", "ab|", "| x | y |\n|---|---|", "| x |  y|\n|---|---|\n| ef |  |\n");
  await puts(table, "|ab", "ab|", "*", "| * | cd |\n|---|---|\n| ef | gh |\n");
  await puts(table, "|ab", "ab|", "---", "| --- | cd |\n|---|---|\n| ef | gh |\n");
  await puts("One\n\n![a](pictures/a.png)\n\nTwo\n", null, null, "", "One\n\n![a](pictures/a.png)\n\nTwo\n");
  await mount("One\n\n![a](pictures/a.png)\n\nTwo\n");
  await page.locator(".ed .picture").click();
  await page.evaluate(() => E.said().put("words"));
  await same("One\n\nwords\n\nTwo\n", "a chosen picture gives way");
  for (const [words, want] of [["```", "Fir\n\n```\n```\n\nst\n\nNext\n"], ["~~~js\nx", "Fir\n\n~~~js\nx\n~~~\n\nst\n\nNext\n"]]) {
    await puts("First\n\nNext\n", "Fir|st", "Fir|st", words, want);
    await mount(want);
    assert.equal(await page.locator(".ed pre").count(), 1);
    assert.equal(await page.locator(".ed p").count(), 3);
  }
  for (const words of ["- x\n- y", "word", "two\n\nparts", "```\nz\n```", "> q", "---", "| a |\n|---|\n| b |"])
    for (const first of ["- one\n- two\n", "> one\n> more\n\nEnd\n", "1. one\n2. two\n", "![one](pictures/a.png)\n"]) {
      await mount(first);
      if (first[0] !== "!") await caret("o|ne");
      await page.evaluate((words) => E.said().put(words), words);
      assert.notEqual(await text(), first);
      await page.evaluate(() => E.undo());
      await same(first, `${words} in ${first}`);
    }
  await mount("```js\nlet *a* = b_c_d;\n```\n");
  await caret("|*a*", "b_c_d|");
  await page.evaluate(() => { const at = E.said(); at.put(`(${at.chosen})`); });
  await same("```js\nlet (*a* = b_c_d);\n```\n");
});

test("what a plugin was given stays with its words, and writes nothing when they are gone", async () => {
  const first = "zero\n\nalpha beta gamma\n\n\n\nlast words\n";
  const take = () => page.evaluate(() => void (window.at = E.said()));
  const say = (words) => page.evaluate((words) => { try { at.put(words); } catch (e) { return e.message; } }, words);
  // Written just beside what was chosen, on both sides, with the same letters.
  await mount(first);
  await caret("|beta", "beta|");
  await take();
  await caret("alpha |");
  await page.keyboard.type("b");
  await caret("bbeta|");
  await page.keyboard.type("a");
  assert.equal(await say("BETA"), undefined);
  await same(first.replace("beta", "bBETAa"));
  // The caret stays where the person has it, and what was undone in between does no harm.
  await caret("last| words");
  await page.keyboard.type("!");
  await page.evaluate(() => { at.put(" more"); at.put(" and *more*"); });
  await page.keyboard.type("?");
  await same(first.replace("beta", "bBETA more and *more*a").replace("last", "last!?"));
  for (const [name, from, to, act] of [
    ["taken away", "|beta", "beta|", async () => { await caret("alp|ha", "gam|ma"); await page.keyboard.press("Delete"); }],
    ["changed", "|beta", "beta|", async () => { await caret("be|ta"); await page.keyboard.type("x"); }],
    ["bold now", "|beta", "beta|", async () => { await caret("b|eta", "bet|a"); await page.keyboard.press("Control+b"); }],
    ["on both sides", "be|ta", "be|ta", async () => { await caret("alp|ha", "gam|ma"); await page.keyboard.press("Delete"); }],
    ["taken away by others", "|alpha", "|alpha", () => page.evaluate(() => E.outside("zero\n\nlast words\n"))],
    ["written anew by others", "be|ta", "be|ta", () => page.evaluate(() => E.outside("zero\n\nQuite another text\n\nlast words\n"))],
    ["only read now", "be|ta", "be|ta", () => page.evaluate(() => E.edit(false))],
    ["another text", "be|ta", "be|ta", () => page.evaluate(() => { window.old = E; document.querySelector("#app").replaceChildren(); })],
  ]) {
    await mount(first);
    await caret(from, to);
    await take();
    await act();
    const now = await page.evaluate(() => (window.old ?? E).text());
    assert.match((await say("LATE")) ?? "", /nothing was written/, name);
    assert.equal(await page.evaluate(() => (window.old ?? E).text()), now, name);
  }
  // While a word is composed it waits, and what is asked for after that comes after.
  await mount("one\n");
  await caret("one|");
  await page.evaluate(() => {
    const root = document.querySelector(".ed");
    root.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
    window.at = E.said();
    at.put("A");
    at.put("B");
  });
  await same("one\n");
  await page.evaluate(() => {
    document.querySelector(".ed").dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data: "" }));
    window.at.put("C");
  });
  await page.waitForTimeout(200);
  await same("oneABC\n");
});

test("a plugin reads the lines, where the caret is, and writes at, or goes to, any other place", async () => {
  const first = "# Top\n\none two three\n\n***\n\n- [x] done\n  - deep **bold** end\n\n| a | b |\n|---|---|\n| c | d |\n\nlast 👍🏽 line\n";
  await mount(first);
  await caret("one |two", "two|");
  const at = () => page.evaluate(() => { const { from, to, chosen, before } = E.said(); return [from, to, chosen, before]; });
  assert.deepEqual(await at(), [{ line: 1, at: 4 }, { line: 1, at: 7 }, "two", "one "]);
  const lines = await page.evaluate(() => E.lines().map((l) => l.text));
  assert.deepEqual(lines, ["Top", "one two three", "done", "deep bold end", "a", "b", "c", "d", "last 👍🏽 line"]);
  // Somewhere else, and the caret stays where it is.
  const there = (from, to) => page.evaluate(([from, to]) => { const { before, chosen } = (window.there = E.said().at(from, to)); return [before, chosen]; }, [from, to]);
  assert.deepEqual(await there({ line: 3, at: 5 }, { line: 3, at: 9 }), ["deep ", "**bold**"]);
  await page.evaluate(() => there.put("new"));
  await same(first.replace("**bold**", "new"));
  assert.deepEqual(await at(), [{ line: 1, at: 4 }, { line: 1, at: 7 }, "two", "one "]);
  assert.deepEqual(await page.evaluate(() => [there.from, there.to]), [{ line: 3, at: 8 }, { line: 3, at: 8 }]);
  // The two in any order, past the end of a line, and never inside a sign.
  assert.deepEqual(await there({ line: 7, at: 1 }, { line: 7, at: 0 }), ["", "d"]);
  assert.deepEqual(await there({ line: 8, at: 7 }, { line: 8, at: 99 }), ["last ", "👍🏽 line"]);
  // It stays with its words, also when lines come before it, and the caret goes there.
  await there({ line: 1, at: 8 }, { line: 1, at: 13 });
  await caret("To|p");
  await page.keyboard.press("End");
  await page.keyboard.press("Enter");
  await page.keyboard.type("More");
  assert.deepEqual(await page.evaluate(() => there.from), { line: 2, at: 8 });
  await page.evaluate(() => { document.activeElement.blur(); there.go(); });
  assert.deepEqual((await at()).slice(0, 3), [{ line: 2, at: 8 }, { line: 2, at: 13 }, "three"]);
  await page.keyboard.type("3");
  await same(first.replace("**bold**", "new").replace("Top\n", "Top\n\nMore\n").replace("three", "3"));
  const fault = (run) => page.evaluate((run) => { try { new Function(run)(); } catch (e) { return e.message; } }, run);
  await caret("|3", "3|");
  await page.evaluate(() => (window.there = E.said()));
  await page.keyboard.press("Delete");
  assert.deepEqual(await page.evaluate(() => [there.from, there.to]), [null, null]);
  assert.match(await fault("there.go()"), /gone or changed/);
  for (const where of ["{ line: 10, at: 0 }", "{ line: -1, at: 0 }", "{ line: .5, at: 0 }", "{ line: 1 }", "{ line: 1, at: NaN }"]) assert.match(await fault(`E.said().at(${where})`), /there is no place/, where);
  await page.evaluate(() => { window.there = E.said(); E.edit(false); });
  assert.match(await fault("there.go()"), /not open for writing/);
  // A rule is no line.
  await mount("one\n\n***\n");
  assert.equal(await page.evaluate(() => { E.focus([{ b: 1, c: 0, o: 0 }, { b: 1, c: 0, o: 0 }]); return JSON.stringify(E.said().from); }), '{"line":0,"at":0}');
});

test("places that are counted and read back are the same, in any text", async () => {
  const wrong = await page.evaluate((odd) => {
    const out = [];
    const texts = [odd, "", "***\n", "***\n\n***\n", "a\n\n***\n\n| x | |\n|---|---|\n\n![p](pictures/a.png)\n\n```\n1\n2\n```\n"];
    for (const text of texts) {
      const root = document.createElement("div");
      document.querySelector("#app").replaceChildren(root);
      const E = Editor.mount(root, text, { picture: show });
      root.focus();
      E.lines().forEach((l, line) => {
        for (const at of [0, l.text.length]) {
          const hand = E.said().at({ line, at });
          if (hand.from?.line !== line || hand.from.at !== at || hand.before !== l.text.slice(0, at)) out.push([text.slice(0, 20), line, at, hand.from, hand.before]);
          hand.go();
          const now = E.said();
          if (now.from?.line !== line || (now.from.at !== at && l.text.length > 1)) out.push(["go", text.slice(0, 20), line, at, now.from]);
        }
      });
      if (E.text() !== text && text) out.push(["changed", text.slice(0, 20)]);
    }
    return out;
  }, odd);
  assert.deepEqual(wrong, []);
});

test("a plugin that writes anything anywhere: nothing else is lost, the caret stays, and one undo takes it back", async () => {
  const wrong = await page.evaluate(() => {
    let x = 11;
    const random = (n) => ((x = (Math.imul(x, 1103515245) + 12345) & 0x7fffffff) >>> 8) % n;
    const some = (list) => list[random(list.length)];
    const BLOCKS = ["Plain words here", "One **bold words** and *slanted* end", "- one\n- Buy **milk**\n  - deep `x y`\n- last", "1. first\n2. second", "- [ ] to do", "> quote **one**\n> quote two", "```js\nlet a = `x`;\n\n  b();\n```", "| a b | **c** |\n|---|---|\n| d | [[Lena|x y]] |\n| å |  |", "***", "![photo](pictures/a.png)", "# Heading", "Line\nbreak"];
    const PUTS = ["word", "**bold** x", " lead", "# Head", "- a\n- b", "```flow\na -> b\n```", "| a | b |\n|---|---|\n| 1 | 2 |", "two\n\nparas", "> q", "---", "![[x.board]]", "a\r\nb", "\\", "*", "```", "<b>", "\n\n", "`c`"];
    const all = () => E.lines().map((l) => l.text).join("").replace(/\s/g, "");
    const out = [];
    for (let i = 0; i < 1500 && out.length < 4; i++) {
      const eol = random(3) ? "\n" : "\r\n";
      const text = `${Array.from({ length: 1 + random(4) }, () => some(BLOCKS)).join("\n\n")}\n`.replace(/\n/g, eol);
      const root = document.createElement("div");
      document.querySelector("#app").replaceChildren(root);
      window.E = Editor.mount(root, text, { picture: show });
      root.focus();
      const lines = E.lines();
      if (!lines.length) continue;
      const spot = () => { const l = some(lines); const o = random(l.text.length + 1); const g = l.range(o, o); return [g.startContainer, g.startOffset]; };
      const go = (a, f) => { root.dispatchEvent(new MouseEvent("mousedown", { bubbles: true })); getSelection().setBaseAndExtent(...a, ...f); };
      const a = spot();
      go(a, random(2) ? a : spot());
      const at = E.said();
      const away = random(2) && spot();
      if (away) go(away, away);
      const words = some(PUTS);
      const letters = all();
      const fault = (what) => out.push(JSON.stringify([what, text, at.before, at.chosen, words, E.text()]));
      try { at.put(words); } catch (e) {
        if (!/begins or ends inside/.test(e.message) || E.text() !== text) fault(e.message);
        continue;
      }
      const now = E.text();
      if (!at.chosen) {
        const left = [...all()];
        for (const c of letters) { const k = left.indexOf(c); if (k < 0) { fault(`lost ${c}`); break; } left.splice(k, 1); }
      }
      if (/\r/.test(text) && /[^\r]\n/.test(now)) fault("line ends");
      E.undo();
      if (E.text() !== text) fault("undo");
      E.redo();
      if (E.text() !== now) fault("redo");
    }
    return out;
  });
  assert.deepEqual(wrong, []);
});

const taken = () => page.evaluate(() => void (window.at = E.said()));
const written = (...all) => page.evaluate((all) => { try { all.forEach((words) => at.put(words)); return "ok"; } catch (e) { return /nothing was written/.test(e.message) ? "refused" : e.message; } }, all);

test("a place between two signs that look alike inside is never in the middle of one", async () => {
  for (const [a, b] of [["👍", "👎"], ["🇸🇪", "🇸🇬"], ["👩‍👩‍👧", "👩‍👩‍👦"], ["👍🏽", "👍🏿"], ["e\u0301", "e\u0300"], ["o", "ö\u0323"]]) {
    await mount(`ok ${a}${b} end\n`);
    await page.evaluate((o) => { const g = E.lines()[0].range(o, o); document.querySelector(".ed").dispatchEvent(new MouseEvent("mousedown", { bubbles: true })); getSelection().setBaseAndExtent(g.startContainer, g.startOffset, g.startContainer, g.startOffset); }, 3 + a.length);
    await taken();
    await page.keyboard.press("Shift+ArrowLeft");
    await page.keyboard.press("Backspace");
    await same(`ok ${b} end\n`);
    assert.equal(await written("X"), "ok");
    await same(`ok X${b} end\n`, a);
    // Others put another in place of the one before it, and of the one after it.
    for (const [now, want] of [[`ok ${b}${b} end\n`, "refused"], [`some ${a}${b} more\n`, `some ${a}X${b} more\n`]]) {
      await mount(`ok ${a}${b} end\n`);
      await page.evaluate((o) => { const g = E.lines()[0].range(o, o); document.querySelector(".ed").dispatchEvent(new MouseEvent("mousedown", { bubbles: true })); getSelection().setBaseAndExtent(g.startContainer, g.startOffset, g.startContainer, g.startOffset); }, 3 + a.length);
      await taken();
      await page.evaluate((now) => E.outside(now), now);
      const said = await written("X");
      if (said === "refused") await same(now);
      else {
        assert.equal(said, "ok");
        assert.ok([want, now.replace(`${b} end`, `X${b} end`)].includes(await text()), await text());
      }
      // The caret is not inside one either.
      await page.keyboard.type("y");
      assert.ok((await text()).isWellFormed());
    }
  }
});

test("the caret is not inside a sign after others have written the paragraph anew", async () => {
  await mount("abcdef\n");
  await caret("abc|def");
  await page.evaluate(() => (E.outside("👍👎👋\n"), E.type("y")));
  assert.ok((await text()).isWellFormed(), await text());
  assert.equal((await text()).replace("y", ""), "👍👎👋\n");
});

test("what goes on in the text while a plugin writes piece by piece leaves the pieces in their place, and undoing one ends it", async () => {
  await mount("Hello there\n");
  await caret("Hello| there");
  await taken();
  await written(" one", " two", " three");
  await page.keyboard.press("Control+z");
  await same("Hello one two there\n");
  assert.equal(await written(" four"), "refused");
  await page.keyboard.press("Control+y");
  assert.equal(await written(" four"), "refused");
  await same("Hello one two three there\n");
  // What the person did is undone and done again.
  await mount("Hello big there\n\nMore\n");
  await caret("big| there");
  await taken();
  await caret("|big", "big|");
  await page.keyboard.press("Backspace");
  await page.keyboard.press("Control+z");
  assert.equal(await written(" one"), "ok");
  await same("Hello big one there\n\nMore\n");
  await caret("Hel|lo", "there|");
  await page.keyboard.press("Delete");
  assert.equal(await written("X"), "refused");
  await page.keyboard.press("Control+z");
  assert.equal(await written(" two"), "ok");
  await same("Hello big one two there\n\nMore\n");
  // A whole paragraph is gone, and is there again.
  await mount("First\n\nSecond one\n\nThird\n");
  await caret("Second| one");
  await taken();
  await caret("First|", "Second one|");
  await page.keyboard.press("Delete");
  await same("First\n\nThird\n");
  assert.equal(await written("X"), "refused");
  await page.keyboard.press("Control+z");
  assert.equal(await written(" big"), "ok");
  await same("First\n\nSecond big one\n\nThird\n");
  // The word in front of the place is mended, with the letter that is there already.
  await mount("I go to\n");
  await caret("to|");
  await taken();
  await page.keyboard.type("o");
  assert.equal(await written(" the house"), "ok");
  await same("I go too the house\n");
  await mount("I go to there\n");
  await caret("to| there");
  await taken();
  await written(" the");
  await caret("to| the ");
  await page.keyboard.type("o");
  assert.equal(await written(" house"), "ok");
  await same("I go too the house there\n");
});

test("others change the text on both sides of where a plugin writes, or in other cells", async () => {
  for (const [first, at, now, want] of [
    ["one two three four five\n", "three| four", "ONE two three four FIVE\n", "ONE two threeX four FIVE\n"],
    ["one two three four five\n", "three| four", "zero one two three four five six\n", "zero one two threeX four five six\n"],
    ["one two three four five\n", "th|ree", "ONE two three four FIVE\n", "ONE two thXree four FIVE\n"],
    ["one two three four five\n", "three| four", "one two FOUR five\n", null],
    ["one two one two\n", "one| two one", "one two\n", null],
    ["same\n\nsame\n\nend\n", "sa|me", "same\n\nsame\n\nsame\n\nend\n", null],
    ["| a | bc | d |\n|---|---|---|\n| e | f | g |\n", "b|c", "| A | bc | D |\n|---|---|---|\n| e | f | G |\n", "| A | bXc | D |\n|---|---|---|\n| e | f | G |\n"],
    ["| a | bc | d |\n|---|---|---|\n| e | f | g |\n", "b|c", "| a | other | d |\n|---|---|---|\n| e | f | g |\n", null],
  ]) {
    await mount(first);
    await caret(at);
    await taken();
    await page.evaluate((now) => E.outside(now), now);
    assert.equal(await written("X"), want ? "ok" : "refused", now);
    await same(want ?? now, now);
  }
  // Cells and rows come and go around it, also where many cells are empty.
  await mount("| a |  |  |\n|---|---|---|\n|  | b |  |\n");
  await caret("b|");
  await taken();
  await page.evaluate(() => { E.table("row", true); E.table("column", true); });
  await caret("a|");
  await page.evaluate(() => { E.table("column", true); E.table("row", true); });
  assert.equal(await written("X"), "ok");
  assert.match(await text(), /\| bX \|/);
});

test("a choice that begins or ends inside a table or code is not written over, and one that covers them whole is", async () => {
  const table = "| ab | cd |\n|---|---|\n| ef | gh |";
  const code = "```js\nlet a;\nlet b;\n```";
  const go = async (first, from, to) => {
    await mount(first);
    await caret(from, to);
    await taken();
  };
  for (const [first, from, to] of [
    [`Start\n\n${table}\n\nAfter words\n`, "|ef", "After| words"],
    [`Start\n\n${table}\n\nAfter words\n`, "Sta|rt", "e|f"],
    [`Start\n\n${code}\n\nAfter words\n`, "let| b", "After| words"],
    [`Start\n\n${code}\n\nAfter words\n`, "Sta|rt", "let| b"],
    [`${table}\n\n${code}\n`, "|ab", "let| b"],
  ]) {
    await go(first, from, to);
    for (const words of ["NEW", ""]) assert.equal(await written(words), "refused", `${from} ${to}`);
    await same(first);
  }
  for (const [first, from, to, words, want] of [
    [`Start\n\n${table}\n\nAfter words\n`, "|ab", "After| words", "NEW", "Start\n\nNEW words\n"],
    [`Start\n\n${table}\n\nAfter words\n`, "Sta|rt", "gh|", "NEW", "StaNEW\n\nAfter words\n"],
    [`Start\n\n${code}\n\nAfter words\n`, "|let a", "After| words", "NEW", "Start\n\nNEW words\n"],
    [`Start\n\n${code}\n\nAfter words\n`, "Sta|rt", "let b;|", "", "Sta\n\nAfter words\n"],
    [`${table}\n\n${code}\n\nEnd\n`, "|ab", "let b;|", "One\n\n- two", "One\n\n- two\n\nEnd\n"],
    [`${table}\n\n${code}\n\nEnd\n`, "|ab", "let b;|", null, `${table}\n\n${code}\n\nEnd\n`],
  ]) {
    await go(first, from, to);
    assert.equal(await written(words ?? (await page.evaluate(() => at.chosen))), "ok");
    await same(want, `${from} ${to}`);
    await page.evaluate(() => E.undo());
    await same(first, "one step");
  }
});

test("pieces that a plugin writes stay in order and in place, whatever is typed, undone and changed by others, and no sign is broken", async () => {
  const { wrong, wrote, refused } = await page.evaluate(() => {
    let x = 5;
    const random = (n) => ((x = (Math.imul(x, 1103515245) + 12345) & 0x7fffffff) >>> 8) % n;
    const some = (list) => list[random(list.length)];
    const signs = (s) => [...new Intl.Segmenter().segment(s)].map((x) => x.segment);
    const flag = (n) => String.fromCodePoint(0x1f1e6 + Math.floor(n / 26), 0x1f1e6 + (n % 26));
    // Each is there once, but many begin or end as another does.
    const all = [
      ...Array.from({ length: 200 }, (_, i) => String.fromCodePoint(0x4e00 + i)),
      ...Array.from({ length: 300 }, (_, i) => flag(i)),
      ...Array.from({ length: 150 }, (_, i) => String.fromCodePoint(0x1f400 + i)).filter((s) => !/\p{EMod}/u.test(s)),
      ...["👍", "👎", "👋", "👏", "🙏"].flatMap((s) => ["🏻", "🏼", "🏽", "🏾", "🏿"].map((t) => s + t)),
      ...["👩", "👨"].flatMap((a) => ["👩", "👨"].flatMap((b) => ["👧", "👦"].map((c) => `${a}\u200d${b}\u200d${c}`))),
      ...[..."abcdefghijklmnopqrstuvwxyz"].flatMap((c) => ["\u0301\u0323", "\u0300\u0323", "\u0301\u0331"].map((m) => (c + m).normalize("NFD"))),
    ];
    const known = new Set([...all, ..."ABCDEFGHIJKLMNOPQRSTUVWXYZ \n"]);
    const wrong = [];
    let [wrote, refused] = [0, 0];
    for (let i = 0; i < 1500 && wrong.length < 4; i++) {
      const pool = [...all];
      const word = (n) => Array.from({ length: n }, () => pool.splice(random(pool.length), 1)[0]).join("");
      const words = () => Array.from({ length: 1 + random(3) }, () => word(1 + random(4))).join(" ");
      const block = () => some([words, words, () => `- ${words()}\n- ${words()}`, () => `**${words()}** ${words()}`, () => `| ${words()} | ${words()} |\n|---|---|\n| ${words()} |  |`, () => `\`\`\`\n${words()}\n${words()}\n\`\`\``])();
      const root = document.createElement("div");
      document.querySelector("#app").replaceChildren(root);
      const E = Editor.mount(root, `${Array.from({ length: 1 + random(4) }, block).join("\n\n")}\n`);
      root.focus();
      const seen = () => E.lines().map((l) => l.text).join("\n");
      const go = (l, from, to = from) => {
        root.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
        const g = l.range(from, to);
        getSelection().setBaseAndExtent(g.startContainer, g.startOffset, g.endContainer, g.endOffset);
      };
      const place = () => {
        const l = some(E.lines());
        const own = signs(l.text);
        const n = random(own.length + 1);
        return { l, own, n, o: own.slice(0, n).join("").length };
      };
      const { l, own, n, o } = place();
      go(l, o);
      const at = E.said();
      const log = [seen(), `at ${own.slice(0, n).join("")}|${own.slice(n).join("")}`];
      const letters = (some) => some.filter((s) => s.trim());
      const [left, right] = [letters(own.slice(0, n)), letters(own.slice(n))];
      let next = 0;
      let over = false;
      for (let k = 0; k < 4 + random(12); k++) {
        const before = seen();
        const pieces = (s) => s.replace(/[^A-Z]/g, "");
        const what = some(["put", "put", "put", "put", "type", "type", "delete", "back", "enter", "undo", "undo", "redo", "outside"]);
        log.push(what);
        if (what === "put") {
          try {
            at.put(String.fromCharCode(65 + next));
            next = (next + 1) % 26;
            wrote++;
            if (over) wrong.push(["written after it was undone", ...log]);
          } catch (e) {
            refused++;
            if (!/nothing was written/.test(e.message) || seen() !== before) wrong.push([e.message, ...log]);
          }
        } else if (what === "undo" || what === "redo") {
          E[what]();
          if (what === "undo" && pieces(seen()).length < pieces(before).length) over ||= true;
        } else if (what === "outside") {
          // One sign in two of the paragraphs is another now, or a paragraph came.
          const parts = E.text().split("\n\n");
          for (const _ of [1, 2]) {
            const p = random(parts.length);
            if (/[-|`*]/.test(parts[p])) parts.splice(p, 0, words());
            else {
              const s = signs(parts[p]);
              s.splice(random(s.length + 1), 0, word(1));
              parts[p] = s.join("");
            }
          }
          E.outside(parts.join("\n\n"));
        } else {
          const { l, own, n, o } = place();
          log.push(`${own.slice(0, n).join("")}|${own.slice(n).join("")}`);
          if (what === "delete") {
            // Also what is on both sides of the place, or the end of the paragraph.
            go(l, o, o + own.slice(n, n + 1 + random(3)).join("").length);
            if (!getSelection().isCollapsed) root.dispatchEvent(new InputEvent("beforeinput", { inputType: "deleteContentBackward", bubbles: true, cancelable: true }));
          } else {
            go(l, o);
            // As the browser does it, which is read from the page, if it may.
            const may = (inputType, data) => root.dispatchEvent(new InputEvent("beforeinput", { inputType, data, bubbles: true, cancelable: true }));
            const sign = word(1);
            if (what === "back") may("deleteContentBackward") && document.execCommand("delete");
            else if (what === "enter") E.type("\n");
            else if (random(2)) may("insertText", sign) && document.execCommand("insertText", false, sign);
            else E.type(word(1));
          }
        }
        const now = signs(seen());
        const text = E.text();
        if (!text.isWellFormed()) wrong.push(["broken", seen(), ...log]);
        // A backspace takes only the last accent, and that is what is meant.
        const odd = what !== "back" && now.find((s) => !known.has(s));
        if (what === "back") now.forEach((s) => known.add(s));
        if (odd) wrong.push([`a sign that never was: ${odd}`, seen(), ...log]);
        const mine = now.flatMap((s, i) => (/^[A-Z]$/.test(s) ? [i] : []));
        if (mine.length && next > 0) {
          const said = mine.map((i) => now[i]).join("");
          if (![..."ABCDEFGHIJKLMNOPQRSTUVWXYZ"].join("").startsWith(said) && [...said].some((c, i) => i && c < said[i - 1])) wrong.push(["out of order", seen(), ...log]);
          if (left.some((s) => now.indexOf(s) > mine[0]) || right.some((s) => now.includes(s) && now.indexOf(s) < mine.at(-1))) wrong.push(["another place", seen(), ...log]);
        }
        if (wrong.length) break;
      }
    }
    return { wrong: wrong.map((w) => JSON.stringify(w)), wrote, refused };
  });
  assert.deepEqual(wrong, []);
  assert.ok(wrote > 2000 && wrote > refused, `${wrote} written, ${refused} refused`);
});

test("an accent that comes or goes alone changes no other letter, whatever the next one is to look like", async () => {
  for (const [first, keys, want] of [
    ["ab ก\u0e33\n", ["Control+b", "Backspace"], "ab ก\n"],
    ["ab e\u0323\n", ["Control+b", "Backspace"], "ab e\n"],
    ["ab e\u0323\n", ["Control+i", "Backspace", "x"], "ab ex\n"],
    ["\u0323b c\n", ["Home", "x", "y"], "x\u0323yb c\n"], // the browser goes on after the whole sign
  ]) {
    await mount(first);
    await page.locator(".ed").press("Control+End");
    for (const key of keys) await page.keyboard.press(key);
    await same(want, `${JSON.stringify(first)} ${keys}`);
    await page.evaluate(() => { for (let i = 0; i < 9; i++) E.undo(); });
    await same(first);
  }
  // An accent that has no letter keeps its own look when something is written in front of it, or the space there goes.
  for (const [first, at, key, want] of [
    ["a [\u0323b](https://a.se) c\n", 2, "x", "a x[\u0323b](https://a.se) c\n"],
    ["a [\u0323b](https://a.se) c\n", 1, "Delete", "a[\u0323b](https://a.se) c\n"],
    ["*b*\u0323 c\n", 1, "x", "*bx*\u0323 c\n"],
  ]) {
    await mount(first);
    await page.evaluate((o) => { const g = E.lines()[0].range(o, o); document.querySelector(".ed").dispatchEvent(new MouseEvent("mousedown", { bubbles: true })); getSelection().collapse(g.startContainer, g.startOffset); }, at);
    await page.keyboard.press(key);
    await same(want, `${JSON.stringify(first)} ${key}`);
  }
});

check("what a script commands is done as if a key had been pressed, or not at all", async () => {
  const command = (...how) => page.evaluate((how) => document.execCommand(...how), how);
  await mount("# Title\n\nOne two\n\n| a | b |\n|---|---|\n| c | d |\n");
  await caret("One| two");
  assert.equal(await command("insertParagraph"), true);
  await type("x");
  await same("# Title\n\nOne\n\nx two\n\n| a | b |\n|---|---|\n| c | d |\n");
  await command("delete");
  await command("delete");
  await command("insertText", false, "!");
  await type("?");
  await same("# Title\n\nOne!? two\n\n| a | b |\n|---|---|\n| c | d |\n");
  await command("insertLineBreak");
  await command("forwardDelete");
  await same("# Title\n\nOne!?\ntwo\n\n| a | b |\n|---|---|\n| c | d |\n");
  await command("undo");
  await command("undo");
  await command("redo");
  await same("# Title\n\nOne!?\n two\n\n| a | b |\n|---|---|\n| c | d |\n");
  // At once after the caret was put there, and over several blocks.
  await mount(S);
  await page.evaluate(() => {
    const [a, b] = [...document.querySelectorAll(".ed p")];
    getSelection().setBaseAndExtent(a.firstChild, 5, b.firstChild, 6);
    document.execCommand("insertParagraph");
    document.execCommand("insertText", false, "Then");
  });
  await same(S.replace(" para here.\n\nSecond", "\n\nThen"));
  await caret("Fir|st");
  await caret("Fir|", "First|");
  await command("bold");
  await same(S.replace("First para here.\n\nSecond", "Fir**st**\n\nThen"));
  // What it knows nothing of does nothing.
  const before = await text();
  const html = () => page.evaluate(() => document.querySelector(".ed").innerHTML);
  const drawn = await html();
  for (const how of [["insertHTML", false, "<h1>x</h1><p>y</p>"], ["insertUnorderedList"], ["formatBlock", false, "h2"], ["indent"], ["foreColor", false, "red"]]) assert.equal(await command(...how), false, how[0]);
  assert.equal(await html(), drawn);
  await same(before);
  // Fields beside it are the browser's.
  await page.evaluate(() => { const f = document.querySelector("#app").appendChild(document.createElement("textarea")); f.focus(); document.execCommand("insertText", false, "a"); document.execCommand("insertLineBreak"); });
  assert.equal(await page.evaluate(() => document.querySelector("textarea").value), "a\n");
  await same(before);
});
check("a formula that is typed is one in the file too, sign for sign, and one goes on below it", async () => {
  for (const [keys, want] of [
    [["$$x^2$$"], "$$x^2$$"],
    [["$$\\frac{a_1}{b_1} \\{ 2*a*b \\, [c] \\}$$"], "$$\\frac{a_1}{b_1} \\{ 2*a*b \\, [c] \\}$$"],
    [["$$", "Enter", "x_1 * y", "Enter", "$$"], "$$\nx_1 * y\n$$"],
  ]) {
    await mount("Before\n\nx\n\nAfter\n");
    await caret("x|");
    await key("Backspace");
    for (const k of keys) await (k === "Enter" ? key(k) : type(k));
    await same(`Before\n\n${want}\n\nAfter\n`);
    await key("Enter");
    await type("So");
    await same(`Before\n\n${want}\n\nSo\n\nAfter\n`);
    await key(...Array(30).fill("Control+z"));
    await same("Before\n\nx\n\nAfter\n");
  }
  // With words after it one leaves it as one leaves code.
  await mount("");
  await page.click(".ed");
  await type("$$x$$ is it.");
  await key("Enter", "Enter");
  await type("So");
  await same("$$x$$ is it.\n\nSo");
  // Open, it would take in what comes after it, for others too. And what is no formula is only signs.
  for (const [keys, want] of [["$$x", "\\$$x"], ["$$$$", "\\$$$$"], ["$5 and $6", "$5 and $6"], ["a $$x$$", "a $$x$$"], ["$x$", "$x$"]]) {
    await mount("");
    await page.click(".ed");
    await type(keys);
    await again(`${want}`);
  }
});
