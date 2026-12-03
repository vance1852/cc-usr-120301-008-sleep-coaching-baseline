// 时间域工具：本地日期/时刻、IANA 时区偏移、睡眠归属夜（bedDate）。
// 全部基于 Node 内置 Intl，无第三方依赖；Node 20+ 自带完整时区数据。

const DAY_MS = 24 * 60 * 60 * 1000;
const MIN_MS = 60 * 1000;

export function pad2(n) {
  return String(n).padStart(2, "0");
}

/** 解析 "HH:MM"（允许 24:00 仅用于轴计算）为分钟数。 */
export function hmToMinutes(hm) {
  if (typeof hm !== "string") return null;
  const m = /^(\d{1,2}):(\d{2})$/.exec(hm.trim());
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h > 24 || min > 59) return null;
  return h * 60 + min;
}

export function minutesToHM(minutes) {
  const m = ((Math.round(minutes) % 1440) + 1440) % 1440;
  return `${pad2(Math.floor(m / 60))}:${pad2(m % 60)}`;
}

/**
 * 就寝时刻轴：把跨午夜的晚间时刻放到 12:00 起的连续轴上。
 * 23:42 -> 1422；次日 00:15 -> 1455；凌晨 01:12 -> 1512。
 * 这样就寝中位数与“比目标晚多少分钟”都不会在午夜处断裂。
 */
export function bedtimeAxis(hmOrMinutes) {
  const mins = typeof hmOrMinutes === "number" ? hmOrMinutes : hmToMinutes(hmOrMinutes);
  if (mins === null) return null;
  return mins < 12 * 60 ? mins + 1440 : mins;
}

export function axisToBedtimeHM(axis) {
  return minutesToHM(axis);
}

/** 求某一瞬间在指定 IANA 时区相对 UTC 的偏移分钟（含 DST）。 */
export function tzOffsetMinAt(instant, tzId) {
  const date = instant instanceof Date ? instant : new Date(instant);
  const fmt = new Intl.DateTimeFormat("en-US", {
    timeZone: tzId,
    hour12: false,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
  const parts = {};
  for (const p of fmt.formatToParts(date)) {
    if (p.type !== "literal") parts[p.type] = p.value;
  }
  let hour = Number(parts.hour);
  if (hour === 24) hour = 0; // 某些环境 hourCycle 下午夜返回 24
  const asUtc = Date.UTC(
    Number(parts.year),
    Number(parts.month) - 1,
    Number(parts.day),
    hour,
    Number(parts.minute),
    Number(parts.second),
  );
  return Math.round((asUtc - date.getTime()) / MIN_MS);
}

/** 把“某时区本地日期 + HH:MM”换算为 UTC Date（两次迭代消除 DST 边界误差）。 */
export function localToInstant(dateStr, hm, tzId) {
  const [y, mo, d] = dateStr.split("-").map(Number);
  const mins = hmToMinutes(hm);
  const h = Math.floor(mins / 60);
  const mi = mins % 60;
  let guess = new Date(Date.UTC(y, mo - 1, d, h, mi, 0));
  for (let i = 0; i < 3; i += 1) {
    const offset = tzOffsetMinAt(guess, tzId);
    guess = new Date(Date.UTC(y, mo - 1, d, h, mi, 0) - offset * MIN_MS);
  }
  return guess;
}

/** 把 UTC 瞬间格式化为某时区的本地日历字段。 */
export function instantToLocal(instant, tzId) {
  const date = instant instanceof Date ? instant : new Date(instant);
  const fmt = new Intl.DateTimeFormat("en-US", {
    timeZone: tzId,
    hour12: false,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
  const parts = {};
  for (const p of fmt.formatToParts(date)) {
    if (p.type !== "literal") parts[p.type] = p.value;
  }
  let hour = Number(parts.hour);
  if (hour === 24) hour = 0;
  const offsetMin = tzOffsetMinAt(date, tzId);
  return {
    date: `${parts.year}-${parts.month}-${parts.day}`,
    hm: `${pad2(hour)}:${pad2(Number(parts.minute))}`,
    hour,
    minute: Number(parts.minute),
    offsetMin,
    iso: date.toISOString(),
  };
}

export function addDaysDate(dateStr, days) {
  const [y, m, d] = dateStr.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  return dt.toISOString().slice(0, 10);
}

export function diffDays(startDate, endDate) {
  const a = Date.parse(`${startDate}T00:00:00Z`);
  const b = Date.parse(`${endDate}T00:00:00Z`);
  return Math.round((b - a) / DAY_MS);
}

/** 枚举闭区间日期。 */
export function dateRange(startDate, endDate) {
  const out = [];
  let cur = startDate;
  let guard = 0;
  while (cur <= endDate && guard < 4000) {
    out.push(cur);
    cur = addDaysDate(cur, 1);
    guard += 1;
  }
  return out;
}

export function dateInRange(dateStr, start, end) {
  return dateStr >= start && dateStr <= end;
}

/**
 * 计算“睡眠归属夜”的 bedDate。
 * - nocturnal（夜间睡眠）：入睡发生在 00:00–11:59（跨午夜后的凌晨）时，归属前一个自然日，
 *   即“11 月 20 日晚的睡眠”即使凌晨 01:12 才入睡也记到 2026-11-20。
 * - daytime（轮班后的白天睡眠）：按入睡当地自然日归属。
 */
export function deriveBedDate(sleepStartLocalDate, startHM, sessionKind = "nocturnal") {
  const mins = hmToMinutes(startHM);
  if (sessionKind === "daytime") return sleepStartLocalDate;
  if (mins !== null && mins < 12 * 60) return addDaysDate(sleepStartLocalDate, -1);
  return sleepStartLocalDate;
}

export function isoAt(dateStr, hm, tzId) {
  return localToInstant(dateStr, hm, tzId).toISOString();
}

/** 场景固定“当前时刻”的便捷解析。 */
export function at(iso) {
  return new Date(iso);
}

export function formatInstantForTz(iso, tzId) {
  const l = instantToLocal(iso, tzId);
  return `${l.date} ${l.hm}（UTC${l.offsetMin >= 0 ? "+" : "-"}${Math.abs(l.offsetMin / 60)}）`;
}
