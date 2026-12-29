import assert from "node:assert/strict";
import test from "node:test";
import { between, read } from "../../examples/agenda/ics.js";
import { known, utcOf } from "../../examples/agenda/zones.js";

const home = known("Europe/Stockholm");
const file = (...events) => ["BEGIN:VCALENDAR", "VERSION:2.0", ...events.flat(), "END:VCALENDAR", ""].join("\r\n");
const event = (...lines) => ["BEGIN:VEVENT", ...(lines.some((l) => l.startsWith("UID")) ? [] : [`UID:${Math.random()}`]), ...lines, "END:VEVENT"];
const open = (text, here = home) => read(typeof text === "string" ? new TextEncoder().encode(text) : text, here);
const at = (wall) => new Date(wall).toISOString().slice(0, 16).replace("T", " ");
/** "from - to title", or "day - day title" for whole days. */
const says = (all) => all.map((e) => (e.whole ? `${e.first} - ${e.last}` : `${at(e.from)} - ${at(e.to).slice(e.first === e.last ? 11 : 0)}`) + (e.title === "Without a title" ? "" : ` ${e.title}`));
const shown = async (first, last, ...events) => says(between(await open(file(...events)), first, last));

test("one time, in each way it can be told", async () => {
  assert.deepEqual(await shown("2026-07-01", "2026-07-31",
    event("SUMMARY:utc", "DTSTART:20260701T100000Z", "DTEND:20260701T113000Z"),
    event("SUMMARY:own zone", "DTSTART;TZID=America/New_York:20260702T100000", "DURATION:PT45M"),
    event("SUMMARY:none", "DTSTART:20260703T100000"),
    event("SUMMARY:other", 'DTSTART;TZID="/a.program/2020/Asia/Tokyo":20260704T010000', "DTEND;TZID=Asia/Tokyo:20260704T020000"),
    event("SUMMARY:over midnight", "DTSTART:20260705T220000", "DTEND:20260706T000000"),
    event("SUMMARY:ends first", "DTSTART:20260706T220000", "DTEND:20260706T210000"),
  ), ["2026-07-01 12:00 - 13:30 utc", "2026-07-02 16:00 - 16:45 own zone", "2026-07-03 10:00 - 10:00 none", "2026-07-03 18:00 - 19:00 other", "2026-07-05 22:00 - 2026-07-06 00:00 over midnight".replace("2026-07-06 00:00", "00:00"), "2026-07-06 22:00 - 22:00 ends first"]);
});

test("whole days stay on their days in every zone, and the end is the day after", async () => {
  const text = file(event("SUMMARY:one", "DTSTART;VALUE=DATE:20260329"), event("SUMMARY:three", "DTSTART;VALUE=DATE:20260330", "DTEND;VALUE=DATE:20260402"), event("SUMMARY:week", "DTSTART;VALUE=DATE:20260301", "DURATION:P1W"));
  for (const zone of ["Pacific/Kiritimati", "Pacific/Pago_Pago", "Europe/Stockholm"]) {
    const all = await open(text, known(zone));
    assert.deepEqual(says(between(all, "2026-03-01", "2026-03-31")), ["2026-03-01 - 2026-03-07 week", "2026-03-29 - 2026-03-29 one", "2026-03-30 - 2026-04-01 three"]);
    assert.deepEqual(says(between(all, "2026-04-01", "2026-04-01")), ["2026-03-30 - 2026-04-01 three"]);
    assert.deepEqual(says(between(all, "2026-04-02", "2026-04-02")), []);
  }
});

test("when the clocks are changed: the hour on the wall stays where the event is, and the hour that is twice or never", async () => {
  // New York changes on the 8th of March, Stockholm on the 29th.
  assert.deepEqual(await shown("2026-03-01", "2026-04-06", event("DTSTART;TZID=America/New_York:20260302T090000", "DTEND;TZID=America/New_York:20260302T100000", "RRULE:FREQ=WEEKLY")), [
    "2026-03-02 15:00 - 16:00", "2026-03-09 14:00 - 15:00", "2026-03-16 14:00 - 15:00", "2026-03-23 14:00 - 15:00", "2026-03-30 15:00 - 16:00", "2026-04-06 15:00 - 16:00",
  ]);
  const hour = (wall) => new Date(utcOf(home, Date.parse(`${wall}Z`))).toISOString().slice(11, 16);
  assert.equal(hour("2026-03-29T01:59"), "00:59");
  assert.equal(hour("2026-03-29T02:30"), "01:30", "never: as before the change");
  assert.equal(hour("2026-03-29T03:00"), "01:00");
  assert.equal(hour("2026-10-25T02:30"), "00:30", "twice: the first");
  assert.equal(hour("2026-10-25T03:00"), "02:00");
  // Told by its end it is as long each time, told in days it ends at the same hour.
  assert.deepEqual(await shown("2026-03-28", "2026-03-30", event("SUMMARY:end", "DTSTART;TZID=Europe/Stockholm:20260327T220000", "DTEND;TZID=Europe/Stockholm:20260328T060000", "RRULE:FREQ=DAILY;COUNT=2"), event("SUMMARY:days", "DTSTART;TZID=Europe/Stockholm:20260328T120000", "DURATION:P1D")), [
    "2026-03-27 22:00 - 2026-03-28 06:00 end", "2026-03-28 12:00 - 2026-03-29 12:00 days", "2026-03-28 22:00 - 2026-03-29 07:00 end",
  ]);
});

const OUTLOOK = ["BEGIN:VTIMEZONE", "TZID:W. Europe Standard Time", "BEGIN:STANDARD", "DTSTART:16010101T030000", "TZOFFSETFROM:+0200", "TZOFFSETTO:+0100", "RRULE:FREQ=YEARLY;INTERVAL=1;BYDAY=-1SU;BYMONTH=10", "END:STANDARD",
  "BEGIN:DAYLIGHT", "DTSTART:16010101T020000", "TZOFFSETFROM:+0100", "TZOFFSETTO:+0200", "RRULE:FREQ=YEARLY;INTERVAL=1;BYDAY=-1SU;BYMONTH=3", "END:DAYLIGHT", "END:VTIMEZONE"];
test("a zone that the file describes itself, and one that nobody knows", async () => {
  const text = file(OUTLOOK, event("SUMMARY:outlook", "DTSTART;TZID=W. Europe Standard Time:20260327T090000", "RRULE:FREQ=DAILY;COUNT=4"), event("SUMMARY:nobody", "DTSTART;TZID=Mars/Base:20260327T080000"));
  const all = await open(text, known("UTC"));
  const got = between(all, "2026-03-27", "2026-03-30");
  assert.deepEqual(says(got), ["2026-03-27 08:00 - 08:00 nobody", "2026-03-27 08:00 - 08:00 outlook", "2026-03-28 08:00 - 08:00 outlook", "2026-03-29 07:00 - 07:00 outlook", "2026-03-30 07:00 - 07:00 outlook"]);
  assert.match(got[0].unsure.join(), /“Mars\/Base”, is not known here/);
  assert.equal(all.unsure, 1);
  // The same as the browser's own for many years.
  const [own, theirs] = [(await open(text)).events[0].zone, home];
  for (let t = Date.UTC(1997, 0); t < Date.UTC(2060, 0); t += 37 * 36e5) assert.equal(own.off(t), theirs.off(t), new Date(t).toISOString());
});

test("it comes again: a number of times, until, except, more, moved, taken away", async () => {
  const daily = (...more) => event("UID:a", "DTSTART;TZID=Europe/Stockholm:20260105T090000", "DURATION:PT1H", ...more);
  const days = async (...events) => (await shown("2026-01-01", "2026-01-31", ...events)).map((x) => x.slice(8, 16).trim() + x.slice(24));
  assert.deepEqual(await days(daily("RRULE:FREQ=DAILY;COUNT=3")), ["05 09:00", "06 09:00", "07 09:00"]);
  assert.deepEqual(await days(daily("RRULE:FREQ=DAILY;UNTIL=20260107T080000Z")), ["05 09:00", "06 09:00", "07 09:00"], "just then is still with it");
  assert.deepEqual(await days(daily("RRULE:FREQ=DAILY;UNTIL=20260107T075959Z")), ["05 09:00", "06 09:00"]);
  assert.deepEqual(await days(daily("RRULE:FREQ=DAILY;UNTIL=20260107")), ["05 09:00", "06 09:00", "07 09:00"]);
  assert.deepEqual(await days(daily("RRULE:FREQ=DAILY;COUNT=5", "EXDATE;TZID=Europe/Stockholm:20260106T090000,20260107T090000", "EXDATE:20260108T080000Z")), ["05 09:00", "09 09:00"]);
  assert.deepEqual(await days(daily("RRULE:FREQ=DAILY;COUNT=3", "EXDATE;VALUE=DATE:20260106")), ["05 09:00", "07 09:00"]);
  assert.deepEqual(await days(daily("RDATE;TZID=Europe/Stockholm:20260110T120000", "RDATE:20260111T080000Z")), ["05 09:00", "10 12:00", "11 09:00"]);
  const moved = (...more) => event("UID:a", "RECURRENCE-ID:20260106T080000Z", ...more);
  assert.deepEqual(await days(daily("SUMMARY:S", "RRULE:FREQ=DAILY;COUNT=3"), moved("SUMMARY:moved", "DTSTART;TZID=Europe/Stockholm:20260120T150000")), ["05 09:00 S", "07 09:00 S", "20 15:00 moved"].map((x) => x));
  const gone = between(await open(file(daily("RRULE:FREQ=DAILY;COUNT=3"), moved("STATUS:CANCELLED", "DTSTART:20260106T080000Z"))), "2026-01-01", "2026-01-31");
  assert.deepEqual(gone.map((e) => e.cancelled), [false, true, false]);
  // Whole days.
  assert.deepEqual(await shown("2026-01-01", "2026-01-31", event("UID:b", "DTSTART;VALUE=DATE:20260105", "RRULE:FREQ=WEEKLY;UNTIL=20260119", "EXDATE;VALUE=DATE:20260112")), ["2026-01-05 - 2026-01-05", "2026-01-19 - 2026-01-19"]);
  // An older version of the same one.
  assert.deepEqual(await days(daily("SEQUENCE:2", "SUMMARY:new"), event("UID:a", "SEQUENCE:1", "SUMMARY:old", "DTSTART:20260109T080000Z")), ["05 09:00 new"]);
});

test("what is not followed is said at the event, and the first time is still there", async () => {
  for (const [line, why] of [["RRULE:FREQ=HOURLY", /only the first time/], ["RRULE:FREQ=MONTHLY;RSCALE=CHINESE", /only the first time/], ["RRULE:FREQ=DAILY;INTERVAL=0", /only the first time/], ["RRULE:nonsense", /only the first time/], ["EXRULE:FREQ=DAILY", /taken away by a rule/], ["what is this", /could not be read/]]) {
    const got = between(await open(file(event("DTSTART:20260105T090000", line))), "2026-01-01", "2026-01-31");
    assert.equal(got.length, 1, line);
    assert.match(got[0].unsure.join(), why);
  }
  const all = await open(file(event("UID:a", "DTSTART:20260105T080000Z", "RRULE:FREQ=DAILY;COUNT=4"), event("UID:a", "RECURRENCE-ID;RANGE=THISANDFUTURE:20260107T080000Z", "DTSTART:20260107T100000Z")));
  assert.deepEqual(between(all, "2026-01-01", "2026-01-31").map((e) => [e.first.slice(8), e.unsure.length]), [["05", 0], ["06", 0], ["07", 0], ["08", 1]]);
});

test("long lines, signs, and letters cut in the middle", async () => {
  const text = file(event("DTSTART:20260105T090000", "SUMMARY:Räk\\, smör\\; 🎉 \\\\ and", "DESCRIPTION:one\\ntwo\\Nthree", "URL:javascript:alert(1)", "BEGIN:VALARM", "DESCRIPTION:no", "END:VALARM", "LOCATION;ALTREP=\"http://a.test/x:y;z\":Here"));
  // Folded after every 7 bytes, wherever that is.
  const bytes = [...new TextEncoder().encode(text)], cut = [];
  let on = 0;
  for (const byte of bytes) {
    if (byte === 13) on = -1;
    else if (byte !== 10 && on >= 7) (cut.push(13, 10, 32), (on = 0));
    cut.push(byte);
    on = byte === 10 ? 0 : on < 0 ? on : on + 1;
  }
  for (const it of [text, new Uint8Array(cut), `\ufeff${text.replaceAll("\r\n", "\n")}`]) {
    const [one] = between(await open(it), "2026-01-05", "2026-01-05");
    assert.deepEqual([one.title, one.text, one.place, one.link], ["Räk, smör; 🎉 \\ and", "one\ntwo\nthree", "Here", ""]);
  }
});

test("a broken file: what is whole is shown, the rest is counted, and what is no calendar is said", async () => {
  await assert.rejects(open("<!doctype html><title>Log in</title>"), /no calendar/);
  await assert.rejects(open(""), /no calendar/);
  const good = event("DTSTART:20260105T090000", "SUMMARY:good");
  for (const bad of [event("SUMMARY:no time"), event("DTSTART:20260231T090000"), event("DTSTART:tomorrow"), ["BEGIN:VEVENT", "DTSTART:20260105T090000", "SUMMARY:no end"]]) {
    const all = await open(file(bad, good));
    assert.deepEqual([all.broken, says(between(all, "2026-01-01", "2026-01-31"))], [1, ["2026-01-05 09:00 - 09:00 good"]], bad.join());
  }
  const whole = file(good, event("DTSTART:20260106T090000", "SUMMARY:second"));
  for (let i = 20; i < whole.length; i += 3) assert.ok(["object"].includes(typeof (await open(whole.slice(0, i)))));
  assert.deepEqual([(await open(whole.slice(0, -60))).cut, (await open(whole)).cut], [true, false]);
});

test("ten thousand events, and as many that never end, are quick", async () => {
  const many = Array.from({ length: 10_000 }, (_, i) => event(`SUMMARY:Event ${i}`, `DTSTART;TZID=Europe/Stockholm:${2016 + (i % 19)}${String(1 + (i % 12)).padStart(2, "0")}${String(1 + (i % 28)).padStart(2, "0")}T${String(i % 24).padStart(2, "0")}0000`, "DURATION:PT1H", `DESCRIPTION:${"words ".repeat(20)}`));
  let t = Date.now();
  const all = await open(file(...many));
  const [reading, now] = [Date.now() - t, (t = Date.now())];
  assert.ok(between(all, "2026-12-01", "2026-12-31").length > 30);
  const asking = Date.now() - now;
  const ever = await open(file(...many.slice(0, 2000).map((e, i) => [...e.slice(0, -1), `RRULE:FREQ=${["DAILY", "WEEKLY", "MONTHLY", "YEARLY"][i % 4]}`, "END:VEVENT"]), event("DTSTART:19000101T000000", "RRULE:FREQ=DAILY;BYMONTH=2;BYMONTHDAY=30"), event("DTSTART:19000101T000000", "RRULE:FREQ=DAILY;COUNT=999999999")));
  t = Date.now();
  assert.ok(between(ever, "2026-12-01", "2026-12-31").length > 5000);
  const endless = Date.now() - t;
  console.log(`# read ${reading} ms, a month ${asking} ms, 2,000 without end ${endless} ms`);
  assert.ok(reading < 5000 && asking < 300 && endless < 3000);
});
