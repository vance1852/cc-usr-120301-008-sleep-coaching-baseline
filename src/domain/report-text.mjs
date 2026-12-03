// 把 Brief 渲染为中文 Markdown 文本，供 CLI 演示、HTTP /report 与落盘报告共用。

import { PHASE_LABEL, MIN_BASELINE_NIGHTS, MIN_TREND_NIGHTS } from "./constants.mjs";
import { durationText } from "./feedback.mjs";
import { minutesToHM } from "../core/time.mjs";

const ICON = {
  confirm_baseline: "🟢",
  collect_baseline_nights: "🟡",
  baseline_frozen: "⚪",
  baseline_active: "✅",
  propose_amendment: "🟠",
  confirm_amendment: "🟠",
  confirm_plan: "🔵",
  collect_effect_nights: "🟡",
  schedule_review: "🟢",
  wait_phase_end: "⏸️",
  resume_plan: "▶️",
  data_trigger: "🔔",
};

const VERDICT_TEXT = {
  insufficient_sample: "样本不足，暂不判定效果（仅早期信号）",
  positive_signal: "出现积极信号，支持继续",
  mixed_signal: "信号不一致，需要复盘",
  negative_signal: "未见改善，需要调整",
};

export function renderBrief(brief, options = {}) {
  const L = [];
  const push = (...lines) => L.push(...lines);
  const u = brief.user;

  push(`# 睡眠服务解释报告 · ${u.label}（${u.actorId}）`);
  push(`生成时间：${brief.generatedAt}　首页时区：${u.homeTzId}`);
  push("");

  // 0. 核心回答
  push("## 0. 系统现在能回答什么");
  const activeBaselines = brief.baselines.filter((b) => b.status === "confirmed");
  const collecting = brief.baselines.filter((b) => b.status === "collecting" || b.status === "candidate");
  push(`- 正式基线 ${activeBaselines.length} 个：${activeBaselines.map((b) => `${b.caliberId}（覆盖 ${b.snapshot?.windowStart}~${b.snapshot?.windowEnd}，${b.snapshot?.nightCount} 夜）`).join("；") || "无"}`);
  push(`- 采集中/候选基线 ${collecting.length} 个：${collecting.map((b) => `${b.caliberId} ${b.progress?.eligible ?? 0}/${MIN_BASELINE_NIGHTS}`).join("；") || "无"}`);
  const currentFamily = brief.families.at(-1);
  if (currentFamily) {
    const cur = currentFamily.versions.find((v) => v.planId === currentFamily.currentPlanId) ?? currentFamily.versions.at(-1);
    push(`- 当前干预：${cur?.title}（${cur?.status}）；效果判定：${VERDICT_TEXT[cur?.evaluation?.verdict] ?? cur?.evaluation?.verdict ?? "—"}`);
  }
  push(`- 可办理决定 ${brief.decisions.filter((d) => d.ready && (d.actors ?? []).some((a) => a !== "system")).length} 项；数据/阶段等待 ${brief.decisions.filter((d) => !d.ready).length} 项；系统归档/生效状态 ${brief.decisions.filter((d) => d.badge).length} 项（见第 6 节）。`);
  push("");

  // 1. 摄入健康
  const h = brief.ingestHealth;
  push("## 1. 设备/手机消息摄入与去重");
  push(`- 接收入口信封 ${h.envelopesReceived} 个，唯一 messageId ${h.uniqueMessages} 个；传输重试去重 ${h.duplicateDeliveries} 次；同 ID 内容冲突隔离 ${h.conflicts} 起；无法归属 ${h.unresolved} 条。`);
  push(`- 落库睡眠夜 ${h.nightsStored} 个；其中补传晚到 ${h.backfilledNights} 夜；双路由合并 ${h.mergedRoutesNights} 夜；时区变更记录 ${h.timezoneChanges} 条。`);
  push("- 规则：相同 messageId 且内容指纹一致 = 重试，不生成第二份事实；同 messageId 不同指纹 = 冲突，进隔离区交支持运维；observedAt 与 receivedAt 分别保留，补传按睡眠归属日归档。");
  push("");

  // 2. 可比较性
  push("## 2. 哪些夜晚可比较（按 用户 × 口径 分组）");
  push("比较域 = 同一用户 + 同一 caliberId（设备型号 + 固件计算口径 + 算法代际）。旅行/轮班/生病阶段与一次例外保留测量但移出基线样本；佩戴不合格夜不进统计。");
  push("");
  push("| 口径 caliberId | 设备/固件/算法 | 夜数 | 合格可入基线 | 覆盖日期(全部) | 合格窗口 | 排除原因 |");
  push("| --- | --- | --- | --- | --- | --- | --- |");
  for (const g of brief.caliberGroups) {
    const c = g.caliber ? `${g.caliber.deviceModel ?? "?"} / ${g.caliber.firmwareVersion ?? "?"} / ${g.caliber.algo ?? "?"}` : "未登记";
    const reasons = g.exclusionReasons.map((r) => `${r.reason}×${r.count}`).join("<br>") || "—";
    push(`| \`${g.caliberId}\` | ${c} | ${g.totalNights} | **${g.eligibleNights}** | ${g.windowStart} ~ ${g.windowEnd} | ${g.eligibleWindowStart ?? "—"} ~ ${g.eligibleWindowEnd ?? "—"} | ${reasons} |`);
  }
  push("");
  for (const g of brief.caliberGroups) {
    push(`- **\`${g.caliberId}\`**：${g.comparableWith}。`);
  }
  push("");

  // 3. 基线覆盖
  push("## 3. 当前个人基线覆盖什么");
  if (brief.baselines.length === 0) push("- 暂无基线档案。");
  for (const b of brief.baselines) {
    const statusText = {
      confirmed: "✅ 已确认（正式快照）",
      candidate: "🟢 候选待确认",
      collecting: "🟡 采集中",
      frozen: "⚪ 已冻结",
    }[b.status] ?? b.status;
    push(`### ${b.code} \`${b.baselineId}\` — ${statusText}`);
    push(`- 口径：\`${b.caliberId}\`${b.snapshot?.caliber ? `（${b.snapshot.caliber.deviceModel}，固件 ${b.snapshot.caliber.firmwareVersion}，算法 ${b.snapshot.caliber.algo}）` : ""}`);
    if (b.status === "confirmed" && b.snapshot) {
      const s = b.snapshot.stats;
      push(`- 覆盖夜晚：${b.snapshot.nightCount} 个同口径合格夜，${b.snapshot.windowStart} ~ ${b.snapshot.windowEnd}；确认时间 ${b.confirmedAt}（顾问 ${b.confirmedBy}），用户知悉：${b.acknowledgedAt ?? "尚未"}。`);
      if (s) {
        push(`- 快照统计：评分中位 ${s.scoreMedian}（${s.scoreMin}~${s.scoreMax}）；睡眠时长中位 ${durationText(s.durationMedianMin)}；典型就寝 ${s.bedtimeMedian}；典型醒来 ${s.wakeMedian != null ? minutesToHM(s.wakeMedian) : "--:--"}；静息心率中位 ${s.restingHrMedian ?? "—"} bpm。`);
      }
      push(`- **不覆盖**：其他口径/设备的夜晚、标记为旅行/轮班/生病的阶段夜、用户登记的例外夜、佩戴不合格夜——这些不会被自动并入。`);
    } else if (b.status === "collecting" || b.status === "candidate") {
      push(`- 进度：${b.progress?.eligible ?? 0}/${MIN_BASELINE_NIGHTS} 个合格夜晚（还需 ${b.progress?.missing ?? 0}）；窗口 ${b.windowStart ?? "—"} ~ ${b.windowEnd ?? "—"}。`);
      if (b.status === "candidate" && b.snapshot === null) {
        // candidateStats 不在 brief 中单独暴露，progress 已够；确认时固化。
        push(`- 已满足最小样本，可由顾问执行基线确认；确认前任何趋势措辞都只是候选。`);
      }
    } else if (b.status === "frozen") {
      push(`- 冻结原因：${b.frozenReason ?? "口径变更或设备解绑"}。历史夜晚仍可按该口径分组查看，但不再累积、不延长旧基线。`);
    }
    push("");
  }

  // 4. 阶段与例外
  push("## 4. 临时阶段与一次例外（测量不删除）");
  if (brief.phases.length === 0 && brief.exceptions.length === 0) push("- 无阶段标记与例外登记。");
  for (const p of brief.phases) {
    push(`- **${p.kindLabel}** \`${p.phaseId}\`：${p.startDate} ~ ${p.endDate}${p.tzId ? `，时区 ${p.tzId}` : ""}；标记人 ${p.markedBy}，时间 ${p.markedAt}；说明：${p.label ?? p.note ?? "—"}。`);
  }
  for (const e of brief.exceptions) {
    push(`- **一次例外** \`${e.exceptionId}\`：归属夜 ${e.bedDate}（${e.nightId}），类型 ${e.kind}；${e.note ?? "无说明"}；登记于 ${e.at}。仅影响该夜的解释，不修改计划目标。`);
  }
  push("");

  // 5. 干预
  push("## 5. 干预计划：版本、依据与生效评估");
  if (brief.families.length === 0) push("- 尚无干预计划。");
  for (const f of brief.families) {
    push(`### 计划族 \`${f.familyId}\` · ${f.title}`);
    for (const v of f.versions) {
      const marker = v.planId === f.currentPlanId ? "【当前版本】" : "【历史版本，依据保留】";
      push(`#### v${v.version} ${marker} \`${v.planId}\` — 状态：${v.status}`);
      push(`- 目标：就寝 ${v.target.bedtimeLocal} ± ${v.target.bedtimeToleranceMin} 分钟；睡眠 ≥ ${v.target.minSleepMin} 分钟${v.target.wakeLocal ? `；期望醒来 ${v.target.wakeLocal}` : ""}。`);
      push(`- 周期：${v.period.startDate} ~ ${v.period.endDate}；本版本生效区间 ${v.effectiveInterval.startDate} ~ ${v.effectiveInterval.endDate}。`);
      push(`- 当时依据（不可变快照）：\`${v.basis.baselineId}\` / 口径 \`${v.basis.caliberId}\`，基线窗口 ${v.basis.windowStart}~${v.basis.windowEnd}，纳入 ${v.basis.nightCount} 夜；确认于 ${v.confirmedAt ?? "未确认"}（${v.confirmedBy ?? "—"}）。`);
      if (v.changeReason) push(`- 改约原因：${v.changeReason}（由 \`${v.amendsPlanId}\` 正式改约而来）。`);
      if (v.pause) push(`- 暂停：${v.pause.at} 由 ${v.pause.by}：${v.pause.reason ?? ""}`);
      if (v.resume) push(`- 恢复：${v.resume.at} 由 ${v.resume.by}。`);
      const e = v.evaluation;
      const c = e.counts;
      const rateText = c.adherenceRate == null ? "—" : `${c.adherenceRate}%`;
      push(`- 评估计数：窗口内 ${c.inWindow} 夜；依从样本 ${c.adherence}（达标 ${c.adherent}，依从率 ${rateText}，含跨口径行为记录 ${c.crossCaliberReference}）；**同口径效果样本 ${c.effectSample}**（达标 ${c.effectAdherent}，趋势门槛 ${MIN_TREND_NIGHTS} 夜）；阶段排除 ${c.phaseExcluded}；例外单列 ${c.exception}；佩戴不合格排除 ${c.qualityExcluded}。`);
      if (e.adherenceMedianBedtime) push(`- 同口径样本就寝中位数 ${e.adherenceMedianBedtime}，相对目标中位偏移 ${e.medianBedtimeDeltaVsTarget ?? "—"} 分钟（正=更晚）。`);
      push(`- 判定：**${VERDICT_TEXT[e.verdict] ?? e.verdict}**。${e.verdictReason}`);
      for (const bc of v.baselineComparisons ?? []) {
        const deltaText = bc.deltaVsBaselineMin == null ? "" :
          `，就寝中位较该基线典型 ${bc.baselineBedtime} ${bc.deltaVsBaselineMin <= 0 ? "早" : "晚"} ${Math.abs(bc.deltaVsBaselineMin)} 分钟`;
        push(`- 对照同口径基线 \`${bc.baselineId}\`（${bc.caliberId}，覆盖 ${bc.baselineWindow}）：本版本区间内同口径夜 ${bc.effectSample} 个、达标 ${bc.effectAdherent}，就寝中位 ${bc.medianBedtime ?? "—"}${deltaText}。${VERDICT_TEXT[bc.verdict] ?? bc.verdict}（样本门槛 ${MIN_TREND_NIGHTS}）。`);
      }
      // 关键夜晚明细（非 assessable 的归类 + 部分 assessable）
      const interesting = e.nightResults.filter((r) => r.classification !== "assessable" || !r.adherent).slice(0, 12);
      if (interesting.length) {
        push("");
        push("  夜明细（偏离/排除/跨口径）：");
        for (const r of interesting) {
          push(`  - ${r.bedDate} \`${r.caliberId}\` ${r.bedtimeLocal} / ${r.durationMin}分 / 评分${r.score ?? "—"} → ${r.classification}${r.bedtimeDeltaVsTargetMin != null ? `（就寝偏移 ${r.bedtimeDeltaVsTargetMin > 0 ? "+" : ""}${r.bedtimeDeltaVsTargetMin}分）` : ""}${r.reasons?.length ? ` [${r.reasons.join(",")}]` : ""}`);
        }
      }
      push("");
    }
  }

  // 6. 下一步决定队列
  push("## 6. 下一次数据或确认会影响哪项决定");
  for (const d of brief.decisions) {
    const badge = d.badge ?? (d.ready ? "可办理" : "等待触发");
    push(`- ${ICON[d.kind] ?? "•"} **[${badge}] ${d.title}**`);
    push(`  - ${d.detail}`);
    if (d.trigger) push(`  - 触发条件：${d.trigger}`);
    if (d.actors?.length) push(`  - 办理角色：${d.actors.join("、")}；影响：${(d.affects ?? []).join("；")}`);
  }
  push("");

  if (options.spotlights?.length) {
    push("## 7. 关键夜晚的即时反馈（尽早有用，但不越界下趋势）");
    for (const f of options.spotlights) {
      push(`### ${f.title}`);
      for (const line of f.lines) push(`- ${line}`);
      push("");
    }
  }

  push("---");
  push("本报告全部数据为本地合成；比较结论严格受口径、样本量、佩戴质量与阶段范围约束。");
  return L.join("\n");
}

export function renderLedgerReplay(result, fixturePath) {
  const L = [];
  const stats = result.inbox?.stats ?? result.inbox ?? {};
  L.push(`# 契约资料回放：${fixturePath}`);
  L.push(`入口处理结果：accepted=${stats.accepted ?? 0} duplicate=${stats.duplicate ?? 0} conflict=${stats.conflict ?? 0} invalid=${stats.invalid ?? 0}`);
  L.push("");
  L.push("| envelopeId | messageId | operation | deviceId | 处理 |");
  L.push("| --- | --- | --- | --- | --- |");
  for (const row of result.rows) {
    L.push(`| ${row.envelopeId} | ${row.messageId} | ${row.operation} | ${row.deviceId} | ${row.outcome} |`);
  }
  if (result.conflicts?.length) {
    L.push("");
    L.push("## 冲突隔离");
    for (const c of result.conflicts) {
      L.push(`- messageId ${c.messageId}：${c.envelopeId} 与首次 ${c.existingEnvelopeId} 内容指纹不一致（operation/device/payload 不同），转支持运维核对，不生成事实。`);
    }
  }
  return L.join("\n");
}
