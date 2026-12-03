// 可比较性：回答“哪些夜晚可以放进同一条基线/同一段趋势”。
// 比较域 = 同一用户 + 同一口径(caliberId：设备型号/固件计算口径/算法代际)。
// 临时阶段（旅行/轮班/生病）与用户声明的一次例外不删除原始观察，
// 只是把夜晚移出“稳定个人状态”的解释范围。

import { MIN_WEAR_COVERAGE, MIN_SLEEP_MINUTES } from "./constants.mjs";
import { bedtimeAxis, dateInRange, minutesToHM } from "../core/time.mjs";
import { median, mean } from "../core/util.mjs";

/** 依据佩戴报告与睡眠记录判定佩戴质量是否足以进入统计。 */
export function evaluateWear(wear = {}) {
  const coverage = typeof wear.coverageRatio === "number" ? wear.coverageRatio : 1;
  const gapMin = Array.isArray(wear.gapEvents)
    ? wear.gapEvents.reduce((sum, g) => sum + (g.durationMin ?? 0), 0)
    : (wear.missingMin ?? 0);
  const declared = wear.qualityHint ?? wear.quality ?? "high";
  let quality = declared;
  if (coverage < MIN_WEAR_COVERAGE || declared === "low") quality = "low";
  else if (coverage < 0.95 || declared === "medium") quality = "medium";
  else quality = "high";

  const eligibleForStats = coverage >= MIN_WEAR_COVERAGE && quality !== "low";
  return {
    coverageRatio: Math.round(coverage * 1000) / 1000,
    gapMin,
    quality,
    eligibleForStats,
    reasons: eligibleForStats
      ? []
      : [`佩戴覆盖率 ${(coverage * 100).toFixed(0)}% 或质量档 ${quality} 未达基线门槛`],
  };
}

/**
 * 给单个夜晚附加阶段/例外标注（动态计算，阶段可后补标记）。
 * 匹配规则：
 * - 无 tzId 的阶段（本地轮班/生病等）：按睡眠归属 bedDate 落在闭区间；
 * - 带 tzId 的阶段（如东京旅行）：只标注“在该时区记录的睡眠夜”
 *   （night.tzId 与阶段时区一致），再按该时区的晚间归属 bedDate 判区间。
 *   这样不会把出发前/返程后在上海家中的夜晚，因UTC瞬间跨日而误标。
 */
export function annotateNight(night, phases, exceptions) {
  const phaseIds = [];
  const phaseKinds = [];
  for (const phase of phases) {
    if (phase.userId !== night.userId) continue;
    let inRange;
    if (phase.tzId) {
      inRange = night.tzId === phase.tzId && dateInRange(night.bedDate, phase.startDate, phase.endDate);
    } else {
      inRange = dateInRange(night.bedDate, phase.startDate, phase.endDate);
    }
    if (inRange) {
      phaseIds.push(phase.phaseId);
      if (!phaseKinds.includes(phase.kind)) phaseKinds.push(phase.kind);
    }
  }
  const exceptionIds = [];
  for (const ex of exceptions) {
    if (ex.userId !== night.userId) continue;
    if (ex.nightId === night.nightId || ex.bedDate === night.bedDate) exceptionIds.push(ex.exceptionId);
  }
  return { ...night, phaseIds, phaseKinds, exceptionIds };
}

export function annotateAll(nights, phases, exceptions) {
  return nights.map((n) => annotateNight(n, phases, exceptions));
}

/** 夜晚本身的测量质量门槛（不含阶段/例外）。 */
export function measurementUsable(night) {
  const wear = night.wear ?? {};
  const coverage = typeof wear.coverageRatio === "number" ? wear.coverageRatio : 1;
  const qualityOk = (wear.quality ?? night.quality) !== "low";
  const durationOk = Number.isFinite(night.durationMin) && night.durationMin >= MIN_SLEEP_MINUTES;
  const scoreOk = Number.isFinite(night.score);
  const reasons = [];
  if (coverage < MIN_WEAR_COVERAGE) reasons.push("wear_coverage_low");
  if (!qualityOk) reasons.push("wear_quality_low");
  if (!durationOk) reasons.push("duration_invalid");
  if (!scoreOk) reasons.push("score_missing");
  return { usable: reasons.length === 0, reasons };
}

/** 是否可进入个人基线：测量合格 + 无临时阶段 + 非一次例外。 */
export function baselineEligible(night) {
  const m = measurementUsable(night);
  return m.usable && night.phaseIds.length === 0 && night.exceptionIds.length === 0;
}

/**
 * 按 (userId, caliberId) 分组并给出每组的纳入/排除清单。
 * 返回 Map<groupKey, ComparabilityGroup>。
 */
export function buildComparabilityGroups(annotatedNights) {
  const groups = new Map();
  for (const night of annotatedNights) {
    const key = `${night.userId}::${night.caliberId}`;
    if (!groups.has(key)) {
      groups.set(key, {
        key,
        userId: night.userId,
        caliberId: night.caliberId,
        nights: [],
        eligible: [],
        excluded: [],
      });
    }
    const g = groups.get(key);
    g.nights.push(night);
    if (baselineEligible(night)) {
      g.eligible.push(night);
    } else {
      const reasons = [...measurementUsable(night).reasons];
      if (night.phaseIds.length) reasons.push(`phase:${night.phaseKinds.join("+")}`);
      if (night.exceptionIds.length) reasons.push("exception");
      g.excluded.push({ nightId: night.nightId, bedDate: night.bedDate, reasons });
    }
  }
  for (const g of groups.values()) {
    g.nights.sort((a, b) => (a.bedDate < b.bedDate ? -1 : 1));
    g.eligible.sort((a, b) => (a.bedDate < b.bedDate ? -1 : 1));
    g.windowStart = g.nights[0]?.bedDate ?? null;
    g.windowEnd = g.nights[g.nights.length - 1]?.bedDate ?? null;
    g.eligibleWindowStart = g.eligible[0]?.bedDate ?? null;
    g.eligibleWindowEnd = g.eligible[g.eligible.length - 1]?.bedDate ?? null;
  }
  return groups;
}

/** 计算一组合格夜晚的描述统计（基线候选统计）。 */
export function computeNightStats(nights) {
  if (nights.length === 0) return null;
  const scores = nights.map((n) => n.score);
  const durations = nights.map((n) => n.durationMin);
  const beds = nights
    .filter((n) => n.sessionKind !== "daytime" && Number.isFinite(bedtimeAxis(n.bedtime)))
    .map((n) => bedtimeAxis(n.bedtime));
  const wakes = nights.map((n) => n.wakeMinutes).filter((n) => Number.isFinite(n));
  const hr = nights.map((n) => n.restingHr).filter((n) => Number.isFinite(n));
  const bedAxisMedian = beds.length ? Math.round(median(beds)) : null;
  return {
    n: nights.length,
    scoreMedian: round1(median(scores)),
    scoreMean: round1(mean(scores)),
    scoreMin: Math.min(...scores),
    scoreMax: Math.max(...scores),
    durationMedianMin: Math.round(median(durations)),
    durationMin: Math.min(...durations),
    durationMax: Math.max(...durations),
    bedtimeAxisMedian: bedAxisMedian,
    bedtimeMedian: bedAxisMedian === null ? null : minutesToHM(bedAxisMedian),
    wakeMedian: wakes.length ? Math.round(median(wakes)) : null,
    restingHrMedian: hr.length ? Math.round(median(hr)) : null,
  };
}

function round1(n) {
  return Math.round(n * 10) / 10;
}

/** 夜晚与阶段的人类可读解释。 */
export function phaseExplanation(night, phasesById) {
  if (!night.phaseIds.length) return null;
  return night.phaseIds
    .map((id) => phasesById.get(id))
    .filter(Boolean)
    .map((p) => {
      const label = { travel: "旅行", shift: "轮班", illness: "生病", other: "临时阶段" }[p.kind] ?? "临时阶段";
      const tz = p.tzId ? `，当地时区 ${p.tzId}` : "";
      return `${label}阶段（${p.startDate}~${p.endDate}${tz}）：${p.label ?? p.note ?? ""}`;
    })
    .join("；");
}
