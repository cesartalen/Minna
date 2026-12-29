// The calendar example counts days and weeks right, wherever the computer is.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { test } from "node:test";
import { beginning, months, plus, weekOf, weeksOf } from "../../examples/calendar/days.js";

test("weeks begin and are counted as people do in each country", () => {
  const at = (day, language, choice = "auto") => { const { year, week, from } = weekOf(day, weeksOf(choice, language)); return `${year} ${week} ${from}`; };
  assert.equal(at("2026-12-31", "sv-SE"), "2026 53 2026-12-28");
  assert.equal(at("2027-01-03", "sv-SE"), "2026 53 2026-12-28");
  assert.equal(at("2027-01-04", "sv-SE"), "2027 1 2027-01-04");
  assert.equal(at("2024-12-30", "de-DE"), "2025 1 2024-12-30");
  assert.equal(at("2026-12-31", "en-US"), "2027 1 2026-12-27");
  assert.equal(at("2026-12-26", "en-US"), "2026 52 2026-12-20");
  assert.equal(at("2026-12-31", "en-US", "monday"), "2026 53 2026-12-28");
  assert.equal(weeksOf("auto", "ar-EG").first, 6);
  // Against another way of counting ISO weeks: the week of its Thursday.
  for (let day = "1999-12-20"; day < "2045-01-10"; day = plus(day, 1)) {
    const thursday = plus(beginning(day, { first: 1 }), 3);
    const { year, week } = weekOf(day, { first: 1, least: 4 });
    assert.equal(`${year} ${week}`, `${thursday.slice(0, 4)} ${Math.floor((Date.parse(thursday) - Date.parse(`${thursday.slice(0, 4)}-01-01`)) / 6048e5) + 1}`, day);
  }
});

test("a browser that does not say how many days the first week has gives the same weeks", () => {
  const { getWeekInfo } = Intl.Locale.prototype;
  const whole = ["sv-SE", "en-US", "en-GB", "pt-PT", "ar-EG", "fr-CA", "ja-JP", "en"].map((l) => [l, weeksOf("auto", l)]);
  Intl.Locale.prototype.getWeekInfo = function () { const { minimalDays: _, ...others } = getWeekInfo?.call(this) ?? this.weekInfo; return others; };
  try {
    for (const [l, weeks] of whole) assert.deepEqual(weeksOf("auto", l), weeks, l);
  } finally {
    if (getWeekInfo) Intl.Locale.prototype.getWeekInfo = getWeekInfo;
    else delete Intl.Locale.prototype.getWeekInfo;
  }
});

test("no day is lost or doubled by summer time, and today is that of the place", () => {
  assert.equal(months("2026-01-31", 1), "2026-02-28");
  assert.equal(months("2024-03-31", -1), "2024-02-29");
  const code = `import { plus, today } from ${JSON.stringify(new URL("../../examples/calendar/days.js", import.meta.url).href)};
    let n = 0; for (let d = "2026-01-01"; d < "2027-01-01"; d = plus(d, 1)) n++;
    console.log(n, today(new Date("2026-03-29T00:30:00Z")), today(new Date("2026-10-25T23:30:00Z")));`;
  const inZone = (TZ) => execFileSync(process.execPath, ["--input-type=module", "-e", code], { env: { ...process.env, TZ } }).toString().trim();
  assert.equal(inZone("Europe/Stockholm"), "365 2026-03-29 2026-10-26");
  assert.equal(inZone("Pacific/Kiritimati"), "365 2026-03-29 2026-10-26");
  assert.equal(inZone("America/Los_Angeles"), "365 2026-03-28 2026-10-25");
});
