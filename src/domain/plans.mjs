// 干预办理：计划提议、用户确认、一次例外、正式改约（新版本）、暂停/恢复、效果评估。
//
// 两条评估轴（避免用不可比夜晚制造趋势）：
//  A. 依从性：质量合格、在本版本生效区间内、无阶段/例外的夜晚，对照计划的钟点目标
//     （就寝时刻/睡眠时长）。跨口径也可评估“是否按约定作息执行”，但单独标记。
//  B. 效果趋势：只统计与计划引用基线同一 caliberId 的夜晚；样本不足只给早期信号，
//     绝不在少量不可比夜晚上下“干预有效”的结论。
//
// 已确认计划的 basis 是不可变快照；改约产生新版本，旧版本及其依据、执行记录全部保留。

import {
  PLAN_STATUS,
  MIN_TREND_NIGHTS,
  NIGHT_SCOPE,
  ROLE,
  DomainError,
  assert,
} from "./constants.mjs";
import { annotateAll } from "./comparability.mjs";
import { baselineIdFor } from "./baselines.mjs";
import { bedtimeAxis, axisToBedtimeHM, addDaysDate, dateInRange, hmToMinutes } from "../core/time.mjs";
import { median, pct, stableId } from "../core/util.mjs";

export class PlanService {
  constructor(store, baselineService) {
    this.store = store;
    this.baselines = baselineService;
  }

  get(planId) {
    return this.store.plans.get(planId) ?? null;
  }

  /** 顾问提议首个计划版本。 */
  proposePlan(input) {
    const {
      userId, coachId, title, target, periodStart, periodEnd, baselineId, at,
    } = input;
    assert(userId, "PLAN_NO_USER", "缺少用户");
    assert(coachId, "PLAN_NO_COACH", "缺少顾问");
    assert(target?.bedtimeLocal && hmToMinutes(target.bedtimeLocal) !== null,
      "PLAN_BAD_TARGET", "目标就寝时间格式应为 HH:MM");
    assert(/^\d{4}-\d{2}-\d{2}$/.test(periodStart ?? ""), "PLAN_BAD_PERIOD", "periodStart 日期无效");
    assert(/^\d{4}-\d{2}-\d{2}$/.test(periodEnd ?? ""), "PLAN_BAD_PERIOD", "periodEnd 日期无效");
    assert(periodStart <= periodEnd, "PLAN_PERIOD_ORDER", "计划周期开始不能晚于结束");

    const basis = this.baselines.basisOf(baselineId ?? baselineIdFor(userId, input.caliberId ?? ""));
    const familyId = input.familyId ?? stableId("pf", userId, title ?? "sleep-plan");
    const planId = input.planId ?? `${familyId}-v1`;

    if (!this.store.planFamilies.has(familyId)) {
      this.store.planFamilies.set(familyId, {
        familyId, userId, title: title ?? "作息干预计划", coachId,
        currentPlanId: planId, createdAt: at ?? new Date().toISOString(),
      });
    }
    const plan = {
      planId,
      familyId,
      version: 1,
      amendsPlanId: null,
      amendmentRequestId: null,
      userId,
      coachId,
      title: title ?? "作息干预计划",
      target: normalizeTarget(target),
      period: { startDate: periodStart, endDate: periodEnd },
      effectiveStartDate: periodStart,
      effectiveEndDate: periodEnd,
      startCondition: { baselineId: basis.baselineId, requireMemberConfirm: true },
      basis,
      status: PLAN_STATUS.PROPOSED,
      proposedAt: at ?? new Date().toISOString(),
      proposedBy: coachId,
      confirmedAt: null,
      confirmedBy: null,
      pause: null,
      resume: null,
      history: [{ at: at ?? new Date().toISOString(), action: "proposed", actorId: coachId, detail: "顾问提出干预计划，等待用户确认" }],
      createdAt: at ?? new Date().toISOString(),
      updatedAt: at ?? new Date().toISOString(),
    };
    this.store.plans.set(planId, plan);
    this.store.recordEvent("plan.proposed", {
      at: plan.proposedAt, planId, familyId, userId, baselineId: basis.baselineId,
      target: plan.target, period: plan.period, coachId,
    });
    return plan;
  }

  /** 用户确认计划（开始条件：引用基线已顾问确认；成员本人确认）。 */
  confirmPlan(planId, actor, at = new Date().toISOString()) {
    const plan = this.store.plans.get(planId);
    assert(plan, "PLAN_NOT_FOUND", `计划不存在：${planId}`);
    assert(actor?.role === ROLE.MEMBER && actor.actorId === plan.userId,
      "PLAN_CONFIRM_FORBIDDEN", "只有计划所属用户可以确认计划", { actorId: actor?.actorId });
    assert(plan.status === PLAN_STATUS.PROPOSED, "PLAN_NOT_PROPOSABLE",
      `计划当前状态 ${plan.status}，不能确认`);
    const baseline = this.store.baselines.get(plan.startCondition.baselineId);
    assert(baseline && baseline.status === "confirmed",
      "PLAN_START_CONDITION_UNMET", "开始条件未满足：引用的个人基线尚未经顾问确认",
      { baselineId: plan.startCondition.baselineId, status: baseline?.status });

    plan.status = PLAN_STATUS.ACTIVE;
    plan.confirmedAt = at;
    plan.confirmedBy = actor.actorId;
    plan.updatedAt = at;
    plan.history.push({ at, action: "confirmed", actorId: actor.actorId, detail: "用户确认计划，计划按目标周期开始执行" });
    this.store.recordEvent("plan.confirmed", { at, planId, familyId: plan.familyId, userId: plan.userId, actorId: actor.actorId });

    // 若是改约版本：旧版本正式被替代。
    if (plan.amendsPlanId) {
      const old = this.store.plans.get(plan.amendsPlanId);
      if (old && old.status !== PLAN_STATUS.AMENDED) {
        old.status = PLAN_STATUS.AMENDED;
        old.supersededAt = at;
        old.supersededByPlanId = plan.planId;
        old.effectiveEndDate = addDaysDate(plan.effectiveStartDate, -1);
        old.updatedAt = at;
        old.history.push({
          at, action: "amended", actorId: actor.actorId,
          detail: `被正式改约版本 ${plan.planId} 替代；原目标周期内依据与执行记录保留`,
        });
      }
      const family = this.store.planFamilies.get(plan.familyId);
      if (family) family.currentPlanId = plan.planId;
      const req = plan.amendmentRequestId ? this.store.amendmentRequests.get(plan.amendmentRequestId) : null;
      if (req) {
        req.status = "confirmed";
        req.confirmedAt = at;
        req.newPlanId = plan.planId;
      }
    }
    return plan;
  }

  /** 用户提出正式改约请求（区别于一次例外）。 */
  requestAmendment(input) {
    const { planId, userId, target, periodStart, periodEnd, reason, actorId, at } = input;
    const plan = this.store.plans.get(planId);
    assert(plan, "PLAN_NOT_FOUND", `计划不存在：${planId}`);
    assert(userId === plan.userId && actorId === plan.userId, "AMEND_FORBIDDEN", "只有计划所属用户可以提出改约");
    assert([PLAN_STATUS.ACTIVE, PLAN_STATUS.PAUSED].includes(plan.status),
      "AMEND_BAD_STATUS", `计划状态 ${plan.status} 下不能改约`);
    assert(target?.bedtimeLocal, "AMEND_BAD_TARGET", "改约需要新的就寝目标");
    const requestId = input.amendmentRequestId ?? stableId("amr", plan.familyId, at ?? Date.now());
    const req = {
      amendmentRequestId: requestId,
      familyId: plan.familyId,
      planId,
      userId: plan.userId,
      target: normalizeTarget(target),
      period: { startDate: periodStart ?? plan.period.startDate, endDate: periodEnd ?? plan.period.endDate },
      reason: reason ?? null,
      requestedBy: actorId,
      requestedAt: at ?? new Date().toISOString(),
      status: "pending_coach",
    };
    this.store.amendmentRequests.set(requestId, req);
    plan.history.push({ at: req.requestedAt, action: "amendment_requested", actorId, detail: `用户请求正式改约：${reason ?? ""}` });
    this.store.recordEvent("plan.amendment_requested", { at: req.requestedAt, requestId, planId, userId, reason });
    return req;
  }

  /** 顾问根据改约请求生成新版本计划（仍需用户确认才生效）。 */
  proposeAmendment(requestId, coach, at = new Date().toISOString()) {
    const req = this.store.amendmentRequests.get(requestId);
    assert(req, "AMEND_REQUEST_NOT_FOUND", `改约请求不存在：${requestId}`);
    assert(coach?.role === ROLE.HEALTH_COACH, "AMEND_COACH_ONLY", "只有健康顾问可以拟定改约版本");
    assert(req.status === "pending_coach", "AMEND_REQUEST_DONE", `改约请求状态 ${req.status}`);
    const current = this.store.plans.get(req.planId);
    assert(current, "PLAN_NOT_FOUND", "原计划版本不存在");
    const family = this.store.planFamilies.get(req.familyId);
    const version = current.version + 1;
    const newPlanId = `${req.familyId}-v${version}`;
    const basis = current.basis; // 保留原依据快照；新目标是用户作息契约，效果对比另按同口径基线评估
    const plan = {
      planId: newPlanId,
      familyId: req.familyId,
      version,
      amendsPlanId: current.planId,
      amendmentRequestId: requestId,
      userId: req.userId,
      coachId: coach.actorId,
      title: `${family?.title ?? current.title}（改约 v${version}）`,
      target: req.target,
      period: { ...req.period },
      effectiveStartDate: req.period.startDate,
      effectiveEndDate: req.period.endDate,
      startCondition: { baselineId: basis.baselineId, requireMemberConfirm: true },
      basis: JSON.parse(JSON.stringify(basis)),
      changeReason: req.reason,
      status: PLAN_STATUS.PROPOSED,
      proposedAt: at,
      proposedBy: coach.actorId,
      confirmedAt: null,
      confirmedBy: null,
      pause: null,
      resume: null,
      history: [{
        at, action: "amendment_proposed", actorId: coach.actorId,
        detail: `顾问依据用户改约请求拟定 v${version}：目标 ${req.target.bedtimeLocal}；原因：${req.reason ?? ""}`,
      }],
      createdAt: at,
      updatedAt: at,
    };
    this.store.plans.set(newPlanId, plan);
    req.status = "pending_member";
    req.proposedPlanId = newPlanId;
    req.proposedAt = at;
    this.store.recordEvent("plan.amendment_proposed", { at, requestId, newPlanId, amendsPlanId: current.planId });
    return plan;
  }

  /** 登记一次例外（用户临时改变作息的一次性事实，不改计划目标）。 */
  markException(input) {
    const { userId, nightId, bedDate, kind, note, actorId, at } = input;
    assert(userId && actorId === userId, "EXCEPTION_FORBIDDEN", "例外只能由所属用户登记");
    const night = nightId
      ? this.store.nights.get(nightId)
      : this.store.nightsOfUser(userId).find((n) => n.bedDate === bedDate);
    assert(night, "EXCEPTION_NIGHT_NOT_FOUND", "找不到要登记为例外的睡眠夜", { nightId, bedDate });
    const exceptionId = stableId("ex", userId, night.nightId);
    if (this.store.exceptions.has(exceptionId)) return { exception: this.store.exceptions.get(exceptionId), created: false };
    const exception = {
      exceptionId,
      userId,
      nightId: night.nightId,
      bedDate: night.bedDate,
      kind: kind ?? "one_off_other",
      note: note ?? null,
      recordedBy: actorId,
      at: at ?? new Date().toISOString(),
    };
    this.store.exceptions.set(exceptionId, exception);
    this.store.recordEvent("exception.marked", {
      at: exception.at, exceptionId, userId, nightId: night.nightId, bedDate: night.bedDate, kind: exception.kind, note,
    });
    return { exception, created: true };
  }

  pause(planId, actor, reason, at = new Date().toISOString()) {
    const plan = this.store.plans.get(planId);
    assert(plan, "PLAN_NOT_FOUND", `计划不存在：${planId}`);
    assert(actor?.role === ROLE.HEALTH_COACH, "PLAN_PAUSE_COACH_ONLY", "只有顾问可以暂停计划");
    assert(plan.status === PLAN_STATUS.ACTIVE, "PLAN_NOT_ACTIVE", `计划状态 ${plan.status}，无需暂停`);
    plan.status = PLAN_STATUS.PAUSED;
    plan.pause = { at, by: actor.actorId, reason: reason ?? null };
    plan.updatedAt = at;
    plan.history.push({ at, action: "paused", actorId: actor.actorId, detail: reason ?? "顾问暂停计划考核" });
    this.store.recordEvent("plan.paused", { at, planId, userId: plan.userId, reason });
    return plan;
  }

  resume(planId, actor, at = new Date().toISOString()) {
    const plan = this.store.plans.get(planId);
    assert(plan, "PLAN_NOT_FOUND", `计划不存在：${planId}`);
    assert(actor?.role === ROLE.HEALTH_COACH, "PLAN_RESUME_COACH_ONLY", "只有顾问可以恢复计划");
    assert(plan.status === PLAN_STATUS.PAUSED, "PLAN_NOT_PAUSED", `计划状态 ${plan.status}，不能恢复`);
    plan.status = PLAN_STATUS.ACTIVE;
    plan.resume = { at, by: actor.actorId };
    plan.updatedAt = at;
    plan.history.push({ at, action: "resumed", actorId: actor.actorId, detail: "临时阶段结束，恢复原计划考核（基线与依据不变）" });
    this.store.recordEvent("plan.resumed", { at, planId, userId: plan.userId });
    return plan;
  }

  /** 评估单个夜晚对某计划版本的归类。night 需已 annotate。 */
  evaluateNight(plan, night) {
    const result = {
      nightId: night.nightId,
      bedDate: night.bedDate,
      bedtimeLocal: night.bedtime,
      durationMin: night.durationMin,
      score: night.score,
      caliberId: night.caliberId,
      sessionKind: night.sessionKind,
      classification: null,
      adherent: null,
      sameCaliberAsBasis: night.caliberId === plan.basis.caliberId,
      bedtimeDeltaVsTargetMin: null,
      bedtimeOk: null,
      durationOk: null,
      countedInEffect: false,
      reasons: [],
    };

    if (!dateInRange(night.bedDate, plan.effectiveStartDate, plan.effectiveEndDate)) {
      result.classification = NIGHT_SCOPE.OUT_OF_PERIOD;
      return result;
    }
    if (night.phaseIds.length) {
      result.classification = NIGHT_SCOPE.PHASE_EXCLUDED;
      result.reasons.push(`phase:${night.phaseKinds.join("+")}`);
      return result;
    }
    if (night.exceptionIds.length) {
      result.classification = NIGHT_SCOPE.EXCEPTION;
      result.reasons.push("user_declared_one_off");
      const metric = adherenceMetrics(plan, night);
      Object.assign(result, metric);
      return result;
    }
    const wearOk = (night.wear?.quality ?? night.quality) !== "low" &&
      (night.wear?.coverageRatio ?? 1) >= 0.85 && Number.isFinite(night.durationMin) && night.durationMin >= 300;
    if (!wearOk) {
      result.classification = NIGHT_SCOPE.QUALITY_EXCLUDED;
      result.reasons.push("wear_or_duration_quality");
      return result;
    }

    const metric = adherenceMetrics(plan, night);
    Object.assign(result, metric);
    if (!result.sameCaliberAsBasis) {
      result.classification = NIGHT_SCOPE.CROSS_CALIBER_REFERENCE;
      result.reasons.push("caliber_differs_from_baseline");
    } else {
      result.classification = result.adherent ? NIGHT_SCOPE.ADHERENT : NIGHT_SCOPE.DEVIATION;
      result.countedInEffect = true;
    }
    return result;
  }

  /** 评估整个计划版本。 */
  evaluatePlan(planIdOrPlan, at = new Date().toISOString()) {
    const plan = typeof planIdOrPlan === "string" ? this.store.plans.get(planIdOrPlan) : planIdOrPlan;
    assert(plan, "PLAN_NOT_FOUND", "计划不存在");
    const annotated = annotateAll(
      this.store.nightsOfUser(plan.userId),
      this.store.phasesOfUser(plan.userId),
      this.store.exceptionsOfUser(plan.userId),
    );
    const results = annotated
      .filter((n) => dateInRange(n.bedDate, plan.period.startDate, plan.period.endDate) ||
        dateInRange(n.bedDate, plan.effectiveStartDate, plan.effectiveEndDate))
      .map((n) => this.evaluateNight(plan, n));

    const inWindow = results.filter((r) => r.classification !== NIGHT_SCOPE.OUT_OF_PERIOD);
    const adherenceSet = inWindow.filter((r) =>
      [NIGHT_SCOPE.ADHERENT, NIGHT_SCOPE.DEVIATION, NIGHT_SCOPE.CROSS_CALIBER_REFERENCE].includes(r.classification));
    const effectSet = inWindow.filter((r) => r.countedInEffect);
    const exceptionNights = inWindow.filter((r) => r.classification === NIGHT_SCOPE.EXCEPTION);
    const phaseNights = inWindow.filter((r) => r.classification === NIGHT_SCOPE.PHASE_EXCLUDED);
    const qualityNights = inWindow.filter((r) => r.classification === NIGHT_SCOPE.QUALITY_EXCLUDED);
    const crossCaliber = inWindow.filter((r) => r.classification === NIGHT_SCOPE.CROSS_CALIBER_REFERENCE);

    const adherentCount = adherenceSet.filter((r) => r.adherent).length;
    const effectAdherent = effectSet.filter((r) => r.adherent).length;
    const bedDeltas = effectSet.map((r) => r.bedtimeDeltaVsTargetMin).filter((n) => Number.isFinite(n));
    const effectBedAxes = effectSet
      .map((r) => bedtimeAxis(r.bedtimeLocal))
      .filter((n) => Number.isFinite(n));

    let verdict;
    let verdictReason;
    if (effectSet.length < MIN_TREND_NIGHTS) {
      verdict = "insufficient_sample";
      verdictReason = `与计划依据同口径的可评估夜晚仅 ${effectSet.length} 个（趋势判定至少需要 ${MIN_TREND_NIGHTS} 个）；` +
        `另有跨口径依从记录 ${crossCaliber.length} 夜、阶段夜晚 ${phaseNights.length} 夜、例外 ${exceptionNights.length} 夜，均不并入效果趋势。`;
    } else {
      const rate = pct(effectAdherent, effectSet.length);
      const vsBasis = effectBedAxes.length && plan.basis.stats?.bedtimeAxisMedian != null
        ? Math.round(median(effectBedAxes) - plan.basis.stats.bedtimeAxisMedian)
        : null;
      if (rate >= 70 && (vsBasis === null || vsBasis <= 5)) {
        verdict = "positive_signal";
        verdictReason = `同口径 ${effectSet.length} 夜中 ${effectAdherent} 夜达标（${rate}%），就寝中位数较基线${vsBasis === null ? "" : `变化 ${vsBasis > 0 ? "+" : ""}${vsBasis} 分钟`}；可支持继续计划。`;
      } else if (rate < 50) {
        verdict = "negative_signal";
        verdictReason = `同口径 ${effectSet.length} 夜仅 ${effectAdherent} 夜达标（${rate}%），需要复盘目标或执行障碍。`;
      } else {
        verdict = "mixed_signal";
        verdictReason = `同口径 ${effectSet.length} 夜达标率 ${rate}%，信号不一致，建议结合阶段与佩戴质量复盘。`;
      }
    }

    return {
      planId: plan.planId,
      familyId: plan.familyId,
      version: plan.version,
      status: plan.status,
      target: plan.target,
      effectiveInterval: { startDate: plan.effectiveStartDate, endDate: plan.effectiveEndDate },
      basis: {
        baselineId: plan.basis.baselineId,
        caliberId: plan.basis.caliberId,
        windowStart: plan.basis.windowStart,
        windowEnd: plan.basis.windowEnd,
        nightCount: plan.basis.nightIds.length,
        stats: plan.basis.stats,
      },
      evaluatedAt: at,
      counts: {
        inWindow: inWindow.length,
        adherence: adherenceSet.length,
        adherent: adherentCount,
        adherenceRate: pct(adherentCount, adherenceSet.length),
        effectSample: effectSet.length,
        effectAdherent,
        exception: exceptionNights.length,
        phaseExcluded: phaseNights.length,
        qualityExcluded: qualityNights.length,
        crossCaliberReference: crossCaliber.length,
      },
      adherenceMedianBedtime: effectBedAxes.length ? axisToBedtimeHM(median(effectBedAxes)) : null,
      medianBedtimeDeltaVsTarget: bedDeltas.length ? Math.round(median(bedDeltas)) : null,
      verdict,
      verdictReason,
      results,
      groups: { exceptionNights, phaseNights, qualityNights, crossCaliber },
    };
  }
}

function normalizeTarget(target) {
  const tol = target.bedtimeToleranceMin ?? 20;
  return {
    bedtimeLocal: target.bedtimeLocal,
    bedtimeToleranceMin: tol,
    minSleepMin: target.minSleepMin ?? 420,
    wakeLocal: target.wakeLocal ?? null,
    note: target.note ?? null,
  };
}

function adherenceMetrics(plan, night) {
  const targetAxis = bedtimeAxis(plan.target.bedtimeLocal);
  const bedAxis = bedtimeAxis(night.bedtime);
  // 环形差值：处理目标与入睡分别在午夜两侧的极端情况。
  let delta = bedAxis - targetAxis;
  if (delta > 720) delta -= 1440;
  if (delta < -720) delta += 1440;
  const bedtimeOk = Math.abs(delta) <= plan.target.bedtimeToleranceMin;
  const durationOk = Number.isFinite(night.durationMin) && night.durationMin >= plan.target.minSleepMin;
  return {
    bedtimeDeltaVsTargetMin: Math.round(delta),
    bedtimeOk,
    durationOk,
    adherent: bedtimeOk && durationOk,
  };
}
