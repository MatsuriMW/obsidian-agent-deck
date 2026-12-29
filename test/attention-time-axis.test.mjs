import assert from "node:assert/strict";
import { test } from "node:test";
import {
  DEFAULT_TIME_AXIS_LAYERS,
  TIME_AXIS_WINDOWS,
  bucketTimeAxisEvents,
  buildDayBands,
  clampSlotCount,
  normalizeTimeAxisLayers,
  normalizeTimeAxisWindow,
  resolveWindowBounds,
  splitDatedAndUndated,
} from "../src/core/attention-time-axis.js";
import {
  dayAnchorToLocalMs,
  extractInlineClockMinutes,
  normalizeDateOnly,
  resolveMemoryTimestamp,
  resolveTaskTimestamp,
} from "../src/core/task-timestamp-policy.js";

const DAY_MS = 86_400_000;

test("extractInlineClockMinutes parses bold and robot clock prefixes without lookbehind and rejects invalid times", () => {
  assert.equal(extractInlineClockMinutes("- **09:30** DONE Ship build"), 9 * 60 + 30);
  assert.equal(extractInlineClockMinutes("- DOING **14：05** Fix auth ^b1"), 14 * 60 + 5);
  assert.equal(extractInlineClockMinutes("- [x] **00:15** Late check"), 15);
  assert.equal(extractInlineClockMinutes("- DOING 🤖 08:15–09:00 Investigate bug"), 8 * 60 + 15);
  assert.equal(extractInlineClockMinutes("- DONE 🤖 **23:59** Wrap up"), 23 * 60 + 59);
  assert.equal(extractInlineClockMinutes("- TODO Plain task without clock"), null);
  assert.equal(extractInlineClockMinutes("- TODO **25:99** Bogus clock"), null);
  assert.equal(extractInlineClockMinutes("- TODO Meeting at 14:30 later in title"), null);
});

test("normalizeDateOnly and dayAnchorToLocalMs validate dates and honor business-day cutoff rollover", () => {
  assert.equal(normalizeDateOnly("2026-12-20"), "2026-12-20");
  assert.equal(normalizeDateOnly("2026-12-20T09:15:00Z"), "2026-12-20");
  assert.equal(normalizeDateOnly("2026-02-31"), "");
  assert.equal(normalizeDateOnly("not-a-date"), "");

  const noon = dayAnchorToLocalMs("2026-12-20");
  assert.equal(new Date(noon).getHours(), 12);
  assert.equal(new Date(noon).getDate(), 20);

  // Early-morning 01:30 under an 08:00 dayCutoff belongs to next calendar day 01:30
  const earlyWithCutoff = dayAnchorToLocalMs("2026-12-20", { clockMinutes: 90, dayCutoffHours: 8 });
  const dtEarly = new Date(earlyWithCutoff);
  assert.equal(dtEarly.getDate(), 21);
  assert.equal(dtEarly.getHours(), 1);
  assert.equal(dtEarly.getMinutes(), 30);

  // Daytime 10:00 stays on 2026-12-20
  const dayWithCutoff = dayAnchorToLocalMs("2026-12-20", { clockMinutes: 600, dayCutoffHours: 8 });
  assert.equal(new Date(dayWithCutoff).getDate(), 20);
  assert.equal(new Date(dayWithCutoff).getHours(), 10);
});

test("resolveTaskTimestamp arbitrates exact, day, and none tiers honestly and resolveMemoryTimestamp prefers eventDate", () => {
  const exactSess = resolveTaskTimestamp({ linkedSessionLastAt: 1_700_000_000_000, pathDay: "2026-12-20" });
  assert.equal(exactSess.tsPrecision, "exact");
  assert.equal(exactSess.tsSource, "session");
  assert.equal(exactSess.eventTs, 1_700_000_000_000);

  const exactClock = resolveTaskTimestamp({ pathDay: "2026-12-20", clockMinutes: 570 });
  assert.equal(exactClock.tsPrecision, "exact");
  assert.equal(exactClock.tsSource, "inline-clock");
  assert.equal(new Date(exactClock.eventTs).getHours(), 9);
  assert.equal(new Date(exactClock.eventTs).getMinutes(), 30);

  const dayOnly = resolveTaskTimestamp({ pathDay: "2026-12-20" });
  assert.equal(dayOnly.tsPrecision, "day");
  assert.equal(dayOnly.tsSource, "journal-day");

  const fmDate = resolveTaskTimestamp({ noteDate: "2026-12-18" });
  assert.equal(fmDate.tsPrecision, "day");
  assert.equal(fmDate.tsSource, "note-date");

  const undated = resolveTaskTimestamp({});
  assert.deepEqual(undated, { eventTs: 0, tsPrecision: "none", tsSource: "none", day: "" });

  const mem = resolveMemoryTimestamp({ eventDate: "2026-11-05", date: "2026-12-20", verifiedAt: "2026-12-21" });
  assert.equal(mem.tsPrecision, "day");
  assert.equal(mem.tsSource, "event-date");
  assert.equal(mem.day, "2026-11-05");
});

test("resolveWindowBounds handles presets, all-span, degenerate 0/1 event spans, and dayCutoff", () => {
  const now = new Date(2026, 11, 29, 15, 0, 0, 0).getTime();
  assert.deepEqual(TIME_AXIS_WINDOWS, ["7d", "30d", "90d", "all"]);
  assert.equal(normalizeTimeAxisWindow("90d"), "90d");
  assert.equal(normalizeTimeAxisWindow("bogus"), "30d");
  assert.deepEqual(normalizeTimeAxisLayers({ btw: false }), { ...DEFAULT_TIME_AXIS_LAYERS, btw: false });
  assert.equal(clampSlotCount(0), 96);
  assert.equal(clampSlotCount(120), 48);
  assert.equal(clampSlotCount(2000), 160);

  const w7 = resolveWindowBounds([], { windowPreset: "7d", now });
  assert.equal(w7.spanDays, 7);
  assert.equal(w7.endMs - w7.startMs, 7 * DAY_MS);

  const wAllEmpty = resolveWindowBounds([], { windowPreset: "all", now });
  assert.equal(wAllEmpty.spanDays, 7);

  const singleTs = new Date(2026, 11, 29, 10, 0, 0, 0).getTime();
  const wAllSingle = resolveWindowBounds([{ ts: singleTs, tsPrecision: "exact" }], { windowPreset: "all", now: singleTs });
  assert.ok(wAllSingle.endMs - wAllSingle.startMs >= DAY_MS, "single-point timeline stays >= 24h wide");
  assert.ok(singleTs >= wAllSingle.startMs && singleTs <= wAllSingle.endMs);

  const oldTs = new Date(2026, 0, 10, 12, 0, 0, 0).getTime();
  const wAllWide = resolveWindowBounds([{ ts: oldTs, tsPrecision: "day" }], { windowPreset: "all", now });
  assert.ok(wAllWide.startMs <= oldTs && wAllWide.endMs >= now);
});

test("buildDayBands keeps band DOM count <= 40 and labels <= 8 across 7d, 30d, 90d, 365d, and 5-year spans", () => {
  const endMs = new Date(2026, 11, 30, 0, 0, 0, 0).getTime();
  for (const days of [1, 7, 30, 90, 180, 365, 1825]) {
    const startMs = endMs - days * DAY_MS;
    const { bands, labels } = buildDayBands(startMs, endMs);
    assert.ok(bands.length <= 40, `span ${days}d produced ${bands.length} bands (> 40)`);
    assert.ok(labels.length >= 2 && labels.length <= 8, `span ${days}d produced ${labels.length} labels`);
    for (const b of bands) {
      assert.ok(b.startPct >= 0 && b.startPct <= 100);
      assert.ok(b.widthPct >= 0 && b.widthPct <= 100);
    }
  }
  const week = buildDayBands(endMs - 7 * DAY_MS, endMs);
  assert.ok(week.bands.some((b) => b.isWeekend), "7-day span marks weekend bands");
});

test("splitDatedAndUndated and bucketTimeAxisEvents preserve gaps, dominance priority, mixed kinds, and search boosts", () => {
  const startMs = new Date(2026, 11, 20, 0, 0, 0, 0).getTime();
  const endMs = startMs + 10 * DAY_MS;
  const events = [
    { key: "t-undated", kind: "task", layer: "tasks", ts: 0, tsPrecision: "none", tone: "todo" },
    { key: "t-early", kind: "task", layer: "tasks", ts: startMs + DAY_MS, tsPrecision: "day", tone: "done", colorTone: "done" },
    { key: "b-late", kind: "btw", layer: "btw", ts: startMs + 8 * DAY_MS + 1000, tsPrecision: "exact", tone: "btw", colorTone: "btw" },
    { key: "m-late", kind: "memory", layer: "memories", ts: startMs + 8 * DAY_MS + 2000, tsPrecision: "day", tone: "memory", colorTone: "memory" },
    { key: "f-late", kind: "task", layer: "tasks", ts: startMs + 8 * DAY_MS + 3000, tsPrecision: "exact", tone: "failed", colorTone: "failed" },
  ];

  const { dated, undated } = splitDatedAndUndated(events, { layers: { tasks: true, sessions: true, btw: true, memories: true } });
  assert.equal(undated.length, 1);
  assert.equal(undated[0].key, "t-undated");
  assert.equal(dated.length, 4);

  // Layer filtering drops disabled layer cleanly
  const noBtw = splitDatedAndUndated(events, { layers: { tasks: true, sessions: true, btw: false, memories: true } });
  assert.equal(noBtw.dated.some((e) => e.key === "b-late"), false);

  const buckets = bucketTimeAxisEvents(dated, { startMs, endMs, slotCount: 60 });
  assert.equal(buckets.length, 2, "empty middle days stay empty (true temporal gap)");
  assert.ok(buckets[1].xPct - buckets[0].xPct > 50, "proportional spacing reflects elapsed time");
  assert.equal(buckets[0].precision, "day");
  assert.equal(buckets[0].height, 40);

  const late = buckets[1];
  assert.equal(late.count, 3);
  assert.equal(late.dominantTone, "failed");
  assert.equal(late.dominantKind, "mixed");
  assert.equal(late.hasBtw, true);
  assert.equal(late.hasMemory, true);
  assert.equal(late.precision, "exact");
  assert.equal(late.height, 100);

  // Search boosts low-height matching bucket and prioritizes matched event inside mixed bucket
  const searched = bucketTimeAxisEvents(dated, {
    startMs,
    endMs,
    slotCount: 60,
    searchActive: true,
    searchHitIds: new Set(["t-early", "m-late"]),
  });
  assert.equal(searched[0].hitCount, 1);
  assert.equal(searched[0].height, 68, "matched settled tick is boosted so search hit stays visible");
  assert.equal(searched[1].primaryEvent.key, "m-late", "matched event moves to front of bucket");
});
