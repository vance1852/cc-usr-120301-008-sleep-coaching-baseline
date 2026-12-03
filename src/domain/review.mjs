// 复盘 / 解释聚合：把观察、可比性分组、基线、计划版本、阶段、例外、
// 摄入健康度和“下一步决定队列”聚合成一份可审计的 Brief（JSON + 文本渲染）。

import {
  BASELINE_STATUS,
  PLAN_STATUS,
  MIN_BASELINE_NIGHTS,
  MIN_TREND_NIGHTS,
  PHASE_LABEL,
} from "./constants.mjs";
import {
  annotateAll,
  buildComparabilityGroups,
} from "./comparability.mjs";
import { resolveEnvelopeUserId } from "../ingest/ingest-service.mjs";
import { bedtimeAxis, minutesToHM, dateInRange } from "../core/time.mjs";
import { median } from "../core/util.mjs";
import { stableId } from "../core/util.mjs";

export class ReviewService {
  constructor(store, baselineService, planService) {
    this.store = store;
    this.baselines = baselineService;
    this.plans = planService;
  }

  /** 生成（并落一条不可变复盘记录）。 */
  runReview(userId, at = new Date().toISOString(), meta = {}) {
    this.baselines.recomputeAll(userId, at);
    const brief = this.buildBrief(userId, at);
    const review = {
      reviewId: stableId("rv", userId, at, meta.title ?? "review"),
      userId,
      at,
      title: meta.title ?? "阶段复盘",
      brief,
    };
    this.store.reviews.push(review);
    this.store.recordEvent("review.run", { at, reviewId: review.reviewId, userId, title: review.title });
    return review;
  }

  buildBrief(userId, at = new Date().toISOString()) {
    const store = this.store;
    const user = store.actors.get(userId) ?? { actorId: userId, label: userId, role: "member" };
    const annotated = annotateAll(
      store.nightsOfUser(userId),
      store.phasesOfUser(userId),
      store.exceptionsOfUser(userId),
    );
    const groups = buildComparabilityGroups(annotated);

    const caliberGroups = [...groups.values()].map((g) => {
      const caliber = store.calibers.get(g.caliberId) ?? null;
      const reasonCounts = new Map();
      for (const ex of g.excluded) {
        for (const r of ex.reasons) reasonCounts.set(r, (reasonCounts.get(r) ?? 0) + 1);
      }
      return {
        caliberId: g.caliberId,
        caliber: caliber ? {
          deviceModel: caliber.deviceModel,
          firmwareVersion: caliber.firmwareVersion,
          algo: `${caliber.algoId}@${caliber.algoVersion}`,
          scoreScale: caliber.scoreScale,
          introducedAt: caliber.introducedAt,
          changeNote: caliber.changeNote ?? null,
        } : null,
        totalNights: g.nights.length,
        eligibleNights: g.eligible.length,
        windowStart: g.windowStart,
        windowEnd: g.windowEnd,
        eligibleWindowStart: g.eligibleWindowStart,
        eligibleWindowEnd: g.eligibleWindowEnd,
        excludedCount: g.excluded.length,
        exclusionReasons: [...reasonCounts.entries()].map(([reason, count]) => ({ reason, count })),
        comparableWith: `同一用户 + 同一口径 ${g.caliberId} 的 ${g.eligible.length} 个合格夜晚可相互比较`,
      };
    }).sort((a, b) => (a.windowStart ?? "").localeCompare(b.windowStart ?? ""));

    const baselines = store.baselinesOfUser(userId).map((b) => ({
      baselineId: b.baselineId,
      code: b.code,
      caliberId: b.caliberId,
      status: b.status,
      progress: b.progress,
      windowStart: b.windowStart ?? b.snapshot?.windowStart ?? null,
      windowEnd: b.windowEnd ?? b.snapshot?.windowEnd ?? null,
      confirmedAt: b.confirmedAt ?? null,
      confirmedBy: b.confirmedBy ?? null,
      acknowledgedAt: b.acknowledgedAt ?? null,
      snapshot: b.snapshot ? {
        windowStart: b.snapshot.windowStart,
        windowEnd: b.snapshot.windowEnd,
        nightCount: b.snapshot.nightIds.length,
        stats: b.snapshot.stats,
        caliber: b.snapshot.caliber ? {
          deviceModel: b.snapshot.caliber.deviceModel,
          firmwareVersion: b.snapshot.caliber.firmwareVersion,
          algo: `${b.snapshot.caliber.algoId}@${b.snapshot.caliber.algoVersion}`,
        } : null,
      } : null,
      frozenReason: b.frozenReason ?? null,
      historyTail: b.history.slice(-3),
    }));

    const phases = store.phasesOfUser(userId).map((p) => ({ ...p, kindLabel: PHASE_LABEL[p.kind] ?? p.kind }));
    const exceptions = store.exceptionsOfUser(userId).map((e) => ({ ...e }));

    const families = [...store.planFamilies.values()]
      .filter((f) => f.userId === userId)
      .map((f) => {
        const versions = [...store.plans.values()]
          .filter((p) => p.familyId === f.familyId)
          .sort((a, b) => a.version - b.version)
          .map((p) => {
            const evaluation = this.plans.evaluatePlan(p, at);
            const baselineComparisons = this.#baselineComparisons(userId, p, at);
            return {
              planId: p.planId,
              version: p.version,
              status: p.status,
              title: p.title,
              target: p.target,
              period: p.period,
              effectiveInterval: evaluation.effectiveInterval,
              proposedAt: p.proposedAt,
              confirmedAt: p.confirmedAt,
              confirmedBy: p.confirmedBy,
              changeReason: p.changeReason ?? null,
              amendsPlanId: p.amendsPlanId,
              basis: evaluation.basis,
              pause: p.pause ?? null,
              resume: p.resume ?? null,
              baselineComparisons,
              evaluation: {
                counts: evaluation.counts,
                verdict: evaluation.verdict,
                verdictReason: evaluation.verdictReason,
                adherenceMedianBedtime: evaluation.adherenceMedianBedtime,
                medianBedtimeDeltaVsTarget: evaluation.medianBedtimeDeltaVsTarget,
                // 只保留生效区间内的夜明细，避免把周期外夜晚混入报告
                nightResults: evaluation.results
                  .filter((r) => r.classification !== "out_of_period")
                  .map((r) => ({
                    nightId: r.nightId, bedDate: r.bedDate, classification: r.classification,
                    adherent: r.adherent, bedtimeLocal: r.bedtimeLocal, durationMin: r.durationMin,
                    score: r.score, caliberId: r.caliberId, bedtimeDeltaVsTargetMin: r.bedtimeDeltaVsTargetMin,
                    sameCaliberAsBasis: r.sameCaliberAsBasis, reasons: r.reasons,
                  })),
              },
            };
          });
        return { familyId: f.familyId, title: f.title, coachId: f.coachId, currentPlanId: f.currentPlanId, versions };
      });

    const amendmentRequests = [...store.amendmentRequests.values()]
      .filter((r) => r.userId === userId)
      .map((r) => ({ ...r }));

    // 摄入健康按用户隔离统计（服务是多用户共享存储，报告只描述当前用户的消息流）。
    const userEnvelopes = store.envelopes.filter((e) => resolveEnvelopeUserId(store, e) === userId);
    const userMessageIds = new Set(userEnvelopes.map((e) => e.messageId));
    const userDuplicateEvents = store.events.filter(
      (e) => e.type === "message.duplicate" && userMessageIds.has(e.messageId),
    );
    const userConflicts = store.messageConflicts.filter(
      (c) => resolveEnvelopeUserId(store, c.envelope) === userId,
    );
    const userEnvelopeIds = new Set(userEnvelopes.map((e) => e.envelopeId));
    const userUnresolved = store.unresolved.filter((u) => u.envelopeId && userEnvelopeIds.has(u.envelopeId));
    const ingestHealth = {
      envelopesReceived: userEnvelopes.length,
      uniqueMessages: userMessageIds.size,
      duplicateDeliveries: userDuplicateEvents.length,
      conflicts: userConflicts.length,
      unresolved: userUnresolved.length,
      nightsStored: store.nightsOfUser(userId).length,
      backfilledNights: annotated.filter((n) => n.backfilled).length,
      mergedRoutesNights: annotated.filter((n) => n.messageIds.length > 1 || n.routes.length > 1).length,
      timezoneChanges: store.tzChanges.filter((c) => c.userId === userId).length,
    };

    const decisions = deriveNextDecisions(userId, at, {
      baselines, families, phases, amendmentRequests, groups: caliberGroups,
    });

    return {
      generatedAt: at,
      user: { actorId: user.actorId, label: user.label ?? user.actorId, role: user.role, homeTzId: user.homeTzId ?? "Asia/Shanghai" },
      ingestHealth,
      caliberGroups,
      baselines,
      phases,
      exceptions,
      families,
      amendmentRequests,
      decisions,
    };
  }

  /**
   * 计划版本的“跨基线对照”：计划依据是提议时锁定的快照（可能是旧口径），
   * 而计划执行期可能已经有了同口径的新确认基线。这里用新基线作为效果参照
   * 再评估一次（只作对照展示，不改写计划的原始依据）。
   */
  #baselineComparisons(userId, plan, at) {
    const out = [];
    const confirmed = this.store
      .baselinesOfUser(userId)
      .filter((b) => b.status === BASELINE_STATUS.CONFIRMED && b.snapshot?.stats && b.caliberId !== plan.basis.caliberId);
    for (const b of confirmed) {
      const pseudoPlan = {
        ...plan,
        basis: { ...plan.basis, baselineId: b.baselineId, caliberId: b.caliberId, stats: b.snapshot.stats },
      };
      const ev = this.plans.evaluatePlan(pseudoPlan, at);
      if (ev.counts.effectSample === 0) continue;
      const axes = ev.results
        .filter((r) => r.countedInEffect && Number.isFinite(bedtimeAxis(r.bedtimeLocal)))
        .map((r) => bedtimeAxis(r.bedtimeLocal));
      const medianAxis = axes.length ? Math.round(median(axes)) : null;
      const deltaVsBaseline =
        medianAxis !== null && b.snapshot.stats.bedtimeAxisMedian != null
          ? medianAxis - b.snapshot.stats.bedtimeAxisMedian
          : null;
      out.push({
        baselineId: b.baselineId,
        caliberId: b.caliberId,
        baselineBedtime: b.snapshot.stats.bedtimeMedian,
        baselineWindow: `${b.snapshot.windowStart}~${b.snapshot.windowEnd}`,
        effectSample: ev.counts.effectSample,
        effectAdherent: ev.counts.effectAdherent,
        medianBedtime: medianAxis === null ? null : minutesToHM(medianAxis),
        deltaVsBaselineMin: deltaVsBaseline,
        verdict: ev.verdict,
        verdictReason: ev.verdictReason,
      });
    }
    return out;
  }
}

/**
 * 下一步决定队列：明确“下一次数据或确认会影响哪项决定”。
 */
export function deriveNextDecisions(userId, at, ctx) {
  const decisions = [];
  const atDate = at.slice(0, 10);

  for (const b of ctx.baselines ?? []) {
    if (b.status === BASELINE_STATUS.CANDIDATE) {
      decisions.push({
        id: `dec:confirm-baseline:${b.baselineId}`,
        priority: "high",
        kind: "confirm_baseline",
        title: `可确认新基线：${b.caliberId}（${b.progress?.eligible ?? 0} 夜）`,
        detail: `样本已达 ${MIN_BASELINE_NIGHTS} 个同口径合格夜晚；顾问确认后用户知悉，该快照将成为后续干预的依据。`,
        actors: ["health_coach", "member"],
        ready: true,
        affects: ["新个人基线生效", "同口径计划效果对比"],
        action: { type: "baseline.confirm", baselineId: b.baselineId },
      });
    } else if (b.status === BASELINE_STATUS.COLLECTING) {
      const missing = b.progress?.missing ?? MIN_BASELINE_NIGHTS - (b.progress?.eligible ?? 0);
      decisions.push({
        id: `dec:collect-baseline:${b.baselineId}`,
        priority: "medium",
        kind: "collect_baseline_nights",
        title: `积累 ${b.caliberId} 同口径夜晚（${b.progress?.eligible ?? 0}/${MIN_BASELINE_NIGHTS}）`,
        detail: `还需 ${missing} 个佩戴合格、无旅行/轮班/生病阶段、非例外的同口径夜晚；若固件或算法再次改口径，计数重新开始。`,
        actors: ["device", "member"],
        ready: false,
        trigger: `下一个 ${b.caliberId} 高质量睡眠夜到达`,
        affects: ["基线候选进度", "基线确认决定"],
        action: { type: "wait_data", caliberId: b.caliberId, missing },
      });
    } else if (b.status === BASELINE_STATUS.FROZEN) {
      decisions.push({
        id: `dec:frozen-baseline:${b.baselineId}`,
        priority: "low",
        kind: "baseline_frozen",
        badge: "已冻结",
        title: `旧口径采集档已冻结：${b.caliberId}`,
        detail: b.frozenReason ?? "口径已变更或设备绑定结束；其中夜晚保留为历史观察，不会延长任何正式基线。",
        actors: ["system"],
        ready: false,
        affects: ["可比性分组说明"],
      });
    } else if (b.status === BASELINE_STATUS.CONFIRMED) {
      decisions.push({
        id: `dec:baseline-active:${b.baselineId}`,
        priority: "info",
        kind: "baseline_active",
        badge: b.acknowledgedAt ? "生效中" : "待用户知悉",
        title: `正式基线有效：${b.caliberId}（${b.snapshot?.nightCount ?? 0} 夜，${b.snapshot?.windowStart}~${b.snapshot?.windowEnd}）`,
        detail: b.acknowledgedAt ? "用户已知悉确认；计划依据已锁定该快照。" : "顾问已确认，等待用户知悉确认。",
        actors: b.acknowledgedAt ? ["system"] : ["member"],
        ready: !b.acknowledgedAt,
        affects: ["进行中计划的当时依据"],
        action: b.acknowledgedAt ? null : { type: "baseline.acknowledge", baselineId: b.baselineId },
      });
    }
  }

  for (const req of ctx.amendmentRequests ?? []) {
    if (req.status === "pending_coach") {
      decisions.push({
        id: `dec:amr-coach:${req.amendmentRequestId}`,
        priority: "high", kind: "propose_amendment",
        title: "用户已请求正式改约，等待顾问拟定新版本",
        detail: `新目标就寝 ${req.target?.bedtimeLocal}；原因：${req.reason ?? "—"}`,
        actors: ["health_coach"], ready: true,
        affects: ["计划新版本", "旧版本归档保留"],
        action: { type: "amendment.propose", requestId: req.amendmentRequestId },
      });
    } else if (req.status === "pending_member") {
      decisions.push({
        id: `dec:amr-member:${req.amendmentRequestId}`,
        priority: "high", kind: "confirm_amendment",
        title: "改约新版本等待用户确认",
        detail: `新版本 ${req.proposedPlanId} 确认后，旧版本归档为 amended，依据与执行记录保留。`,
        actors: ["member"], ready: true,
        affects: ["计划当前版本切换"],
        action: { type: "plan.confirm", planId: req.proposedPlanId },
      });
    }
  }

  for (const family of ctx.families ?? []) {
    const current = family.versions.find((v) => v.planId === family.currentPlanId) ?? family.versions.at(-1);
    if (!current) continue;
    if (current.status === PLAN_STATUS.PROPOSED) {
      decisions.push({
        id: `dec:plan-confirm:${current.planId}`,
        priority: "high", kind: "confirm_plan",
        title: `计划待用户确认：${current.title}`,
        detail: `目标就寝 ${current.target.bedtimeLocal}（容差 ${current.target.bedtimeToleranceMin} 分钟）、睡眠 ≥${current.target.minSleepMin} 分钟；周期 ${current.period.startDate}~${current.period.endDate}。`,
        actors: ["member"], ready: true,
        affects: ["计划开始执行"],
        action: { type: "plan.confirm", planId: current.planId },
      });
    }
    if (current.status === PLAN_STATUS.ACTIVE) {
      const ev = current.evaluation;
      if (ev.verdict === "insufficient_sample") {
        const cmp = (current.baselineComparisons ?? []).find((c) => c.effectSample > 0);
        if (ev.counts.effectSample === 0 && cmp) {
          const missing = Math.max(0, MIN_TREND_NIGHTS - cmp.effectSample);
          decisions.push({
            id: `dec:plan-evidence-newcal:${current.planId}:${cmp.baselineId}`,
            priority: "medium", kind: "collect_effect_nights",
            title: `改约 v${current.version} 按新口径基线积累证据（${cmp.effectSample}/${MIN_TREND_NIGHTS}）`,
            detail: `计划原始依据是旧口径 ${current.basis.caliberId}（设备已更换/口径已升级，不会再产生同口径夜晚，依据快照保留）；执行夜属于 ${cmp.caliberId}，已对照新确认基线 ${cmp.baselineId}：区间内 ${cmp.effectSample} 夜达标 ${cmp.effectAdherent}，就寝中位 ${cmp.medianBedtime}（较新基线典型 ${cmp.baselineBedtime} ${cmp.deltaVsBaselineMin <= 0 ? "早" : "晚"} ${Math.abs(cmp.deltaVsBaselineMin)} 分钟）。还需 ${missing} 个同口径合格夜晚才能下“改约是否生效”的趋势结论。`,
            actors: ["device", "health_coach"], ready: false,
            trigger: `下一个 ${cmp.caliberId} 合格夜晚到达（当前进度 ${cmp.effectSample}/${MIN_TREND_NIGHTS}）`,
            affects: ["改约目标是否生效", "下一次复盘的继续/调整决定"],
          });
        } else {
          decisions.push({
            id: `dec:plan-evidence:${current.planId}`,
            priority: "medium", kind: "collect_effect_nights",
            title: `计划 ${current.version} 效果证据积累中`,
            detail: ev.verdictReason,
            actors: ["device", "health_coach"], ready: false,
            trigger: `下一个与依据同口径的合格夜晚到达后，效果样本 ${ev.counts.effectSample}/${MIN_TREND_NIGHTS} 更新`,
            affects: ["是否继续/暂停/重建基线的复盘结论"],
          });
        }
      } else {
        decisions.push({
          id: `dec:plan-review:${current.planId}`,
          priority: "medium", kind: "schedule_review",
          title: `计划 ${current.version} 可安排复盘`,
          detail: ev.verdictReason,
          actors: ["health_coach", "member"], ready: true,
          affects: ["继续/调整/改约决定"],
        });
      }
    }
    if (current.status === PLAN_STATUS.PAUSED) {
      const ongoingPhase = (ctx.phases ?? []).find((p) => p.startDate <= atDate && atDate <= p.endDate);
      if (ongoingPhase) {
        decisions.push({
          id: `dec:plan-wait-phase:${current.planId}`,
          priority: "medium", kind: "wait_phase_end",
          title: `计划暂停中：等待${PHASE_LABEL[ongoingPhase.kind] ?? "临时阶段"}结束（${ongoingPhase.endDate}）`,
          detail: current.pause?.reason ?? "阶段期间原作息目标不适用；观察继续记录。",
          actors: ["member", "health_coach"], ready: false,
          trigger: `${ongoingPhase.endDate} 之后恢复正常口径夜晚`,
          affects: ["计划恢复考核"],
        });
      } else {
        decisions.push({
          id: `dec:plan-resume:${current.planId}`,
          priority: "high", kind: "resume_plan",
          title: `临时阶段已结束，可恢复计划 ${current.version}`,
          detail: "基线与依据未变（同设备同口径）；顾问可恢复考核。",
          actors: ["health_coach"], ready: true,
          affects: ["计划状态回到 active"],
          action: { type: "plan.resume", planId: current.planId },
        });
      }
    }
  }

  // 数据触发总览：每个仍在采集的口径，下一夜影响进度；冻结/已确认口径不再推进
  const frozenCalibers = new Set(
    (ctx.baselines ?? []).filter((b) => b.status === BASELINE_STATUS.FROZEN).map((b) => b.caliberId),
  );
  for (const g of ctx.groups ?? []) {
    if (frozenCalibers.has(g.caliberId)) continue;
    if (g.eligibleNights < MIN_BASELINE_NIGHTS) {
      decisions.push({
        id: `dec:trigger:${g.caliberId}`,
        priority: "low", kind: "data_trigger",
        title: `下一次数据影响：${g.caliberId}`,
        detail: `若下一夜佩戴合格且无阶段标记，基线进度 ${g.eligibleNights}→${g.eligibleNights + 1}；达到 ${MIN_BASELINE_NIGHTS} 即生成候选基线并进入确认流程。`,
        actors: ["device"], ready: false, affects: ["基线候选", "该口径后续计划效果对比"],
      });
    }
  }

  return decisions;
}
