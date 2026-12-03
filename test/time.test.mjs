import test from "node:test";
import assert from "node:assert/strict";
import {
  localToInstant,
  instantToLocal,
  deriveBedDate,
  bedtimeAxis,
  minutesToHM,
  tzOffsetMinAt,
  dateRange,
  addDaysDate,
} from "../src/core/time.mjs";

test("时区偏移：上海 +480、东京 +540、柏林 DST 切换", () => {
  assert.equal(tzOffsetMinAt("2026-11-12T15:00:00Z", "Asia/Shanghai"), 480);
  assert.equal(tzOffsetMinAt("2026-11-12T15:00:00Z", "Asia/Tokyo"), 540);
  assert.equal(tzOffsetMinAt("2026-10-15T12:00:00Z", "Europe/Berlin"), 120);
  assert.equal(tzOffsetMinAt("2026-12-01T12:00:00Z", "Europe/Berlin"), 60);
});

test("本地墙钟↔瞬间往返（东京跨日）", () => {
  const iso = localToInstant("2026-11-12", "23:52", "Asia/Tokyo").toISOString();
  assert.equal(iso, "2026-11-12T14:52:00.000Z");
  const back = instantToLocal(iso, "Asia/Tokyo");
  assert.equal(back.date, "2026-11-12");
  assert.equal(back.hm, "23:52");
  assert.equal(back.offsetMin, 540);
});

test("跨午夜 nocturnal 睡眠归属到前一个自然日", () => {
  // 凌晨 01:12 入睡（实际本地日期 11-21），归属夜 bedDate = 11-20
  assert.equal(deriveBedDate("2026-11-21", "01:12", "nocturnal"), "2026-11-20");
  // 23:47 入睡归属当天
  assert.equal(deriveBedDate("2026-11-11", "23:47", "nocturnal"), "2026-11-11");
  // 轮班后的白天睡眠按入睡自然日归属
  assert.equal(deriveBedDate("2026-11-26", "07:20", "daytime"), "2026-11-26");
});

test("就寝轴在午夜连续：23:42=1422，次日 00:15=1455，01:12=1512", () => {
  assert.equal(bedtimeAxis("23:42"), 1422);
  assert.equal(bedtimeAxis("00:15"), 1455);
  assert.equal(bedtimeAxis("01:12"), 1512);
  assert.equal(minutesToHM(1455), "00:15");
  // 环形差值：目标 23:30(1410)，凌晨 01:12(1512) 晚 102 分钟
  let delta = bedtimeAxis("01:12") - bedtimeAxis("23:30");
  if (delta > 720) delta -= 1440;
  assert.equal(delta, 102);
});

test("日期工具", () => {
  assert.equal(addDaysDate("2026-11-30", 1), "2026-12-01");
  assert.deepEqual(dateRange("2026-12-01", "2026-12-03"), ["2026-12-01", "2026-12-02", "2026-12-03"]);
});
