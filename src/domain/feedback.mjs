// 夜间即时反馈：每晚都能给出有用、具体的反馈；
// 但跨口径/样本不足时绝不输出趋势性结论。

import { MIN_BASELINE_NIGHTS } from "./constants.mjs";
import { phaseExplanation } from "./comparability.mjs";
import { minutesToHM, bedtimeAxis } from "../core/time.mjs";

function durationText(min) {
  if (!Number.isFinite(min)) return "时长未知";
  const h = Math.floor(min / 60);
  const m = min % 60;
  return h ? `${h} 小时 ${m} 分` : `${m} 分钟`;
}

/**
 * @param {object} night 已 annotate 的夜晚
 * @param {object} ctx { store, baselines }
 */
export function feedbackForNight(night, ctx) {
  const { store, baselines } = ctx;
  const lines = [];
  let tone = "info";
  const title = `${night.bedDate} 睡眠夜 · ${night.bedtime} 入睡 / ${night.wake ?? "--:--"} 醒来 · ${night.tzId}${night.sessionKind === "daytime" ? "（白天睡眠）" : ""}`;

  lines.push(`睡眠时长 ${durationText(night.durationMin)}${Number.isFinite(night.score) ? `，设备睡眠评分 ${night.score}` : ""}${Number.isFinite(night.restingHr) ? `，静息心率 ${night.restingHr} bpm` : ""}。`);

  const phaseText = phaseExplanation(night, new Map(store.phases));
  if (phaseText) {
    tone = "info";
    lines.push(`解释范围：${phaseText}。该夜真实数据保留，但不并入个人基线与计划效果趋势。`);
  }
  if (night.exceptionIds.length) {
    tone = "warn";
    const ex = [...store.exceptions.values()].find((e) => night.exceptionIds.includes(e.exceptionId));
    lines.push(`已登记为一次例外（${ex?.note ?? "用户声明的一次性作息变化"}）：单独记录，不修改计划目标，也不作为趋势偏离。`);
  }
  if (!night.wear?.eligibleForStats) {
    tone = "warn";
    lines.push(`佩戴质量不足：覆盖率 ${((night.wear?.coverageRatio ?? 1) * 100).toFixed(0)}%、质量档 ${night.wear?.quality ?? "未知"}；该夜保留用于查看，但不进入基线统计。`);
  }
  if (night.backfilled) {
    lines.push(`该观察为补传：观察时间 ${night.observedAt}，入口接收 ${night.receivedAt}；已按睡眠归属日归档。`);
  }
  if (night.messageIds.length > 1 || night.routes.length > 1) {
    lines.push(`已合并 ${night.routes.length} 条来源路由（${night.routes.join("、")}），重复投递按 messageId 去重。`);
  }

  // 同口径已确认基线：可以做同口径比较。
  const confirmed = baselines.forCaliber(night.userId, night.caliberId);
  if (confirmed?.status === "confirmed" && confirmed.snapshot?.stats) {
    const s = confirmed.snapshot.stats;
    const cmp = [];
    if (Number.isFinite(night.score) && s.scoreMedian != null) {
      const d = Math.round(night.score - s.scoreMedian);
      cmp.push(`评分${d >= 0 ? "高于" : "低于"}该口径基线中位数 ${s.scoreMedian} 的 ${Math.abs(d)} 分`);
      if (d >= 3) tone = tone === "warn" ? tone : "good";
    }
    if (Number.isFinite(night.durationMin) && s.durationMedianMin) {
      const d = night.durationMin - s.durationMedianMin;
      cmp.push(`时长较基线中位 ${durationText(s.durationMedianMin)} ${d >= 0 ? "多" : "少"} ${Math.abs(d)} 分钟`);
    }
    if (night.bedtime && s.bedtimeAxisMedian != null && night.sessionKind !== "daytime") {
      const axis = bedtimeAxis(night.bedtime);
      const d = Math.round(axis - s.bedtimeAxisMedian);
      cmp.push(`就寝较基线典型时刻 ${s.bedtimeMedian} ${d <= 0 ? "早" : "晚"} ${Math.abs(d)} 分钟`);
      if (d <= -10) tone = "good";
      if (d > 40) tone = "warn";
    }
    if (cmp.length) lines.push(`与当前基线（${confirmed.baselineId}，覆盖 ${confirmed.snapshot.windowStart}~${confirmed.snapshot.windowEnd}，${s.n} 夜，同口径）对比：${cmp.join("；")}。`);
  } else {
    // 非同口径正式基线：只讲自身指标与采集进度，不跨口径比分数。
    const group = baselines.groupsFor(night.userId).get(`${night.userId}::${night.caliberId}`);
    const eligibleN = group?.eligible.length ?? 0;
    const bl = confirmed ?? baselines.forCaliber(night.userId, night.caliberId);
    if (bl?.status === "frozen") {
      lines.push(`口径 ${night.caliberId} 的采集基线已冻结（${bl.frozenReason ?? "口径已变更"}）；今晚数据仍保留在该口径分组中。`);
    } else if (eligibleN < MIN_BASELINE_NIGHTS) {
      lines.push(`当前口径 ${night.caliberId} 已积累 ${eligibleN}/${MIN_BASELINE_NIGHTS} 个合格夜晚；满 ${MIN_BASELINE_NIGHTS} 个并经顾问确认前不建立新基线。新旧口径评分算法不同，不直接比较分数，也不把新夜晚延长到旧基线。`);
    } else {
      lines.push(`口径 ${night.caliberId} 已有 ${eligibleN} 个合格夜晚，候选基线已可提交顾问确认。`);
    }
  }

  return { nightId: night.nightId, bedDate: night.bedDate, title, tone, lines, trendClaim: false };
}

export function feedbackListForSpotlights(nightIds, ctx) {
  const out = [];
  for (const nid of nightIds) {
    const night = ctx.store.nights.get(nid);
    if (!night) continue;
    const annotated = ctx.baselines.annotatedNights(night.userId).find((n) => n.nightId === nid) ?? night;
    out.push(feedbackForNight(annotated, ctx));
  }
  return out;
}

export { durationText, minutesToHM };
