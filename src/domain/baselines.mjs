// 个人基线服务。
// 关键纪律：
// 1) 基线绑定 (userId, caliberId)，设备更换/固件或算法口径升级 -> 新 caliberId -> 独立基线；
// 2) 最小样本 MIN_BASELINE_NIGHTS 个“同口径+佩戴合格+无阶段+非例外”夜晚才形成候选；
// 3) 顾问确认后基线成为不可变快照（当时纳入的夜晚与统计被保留，供干预依据追溯）；
// 4) 口径被升级或设备解绑后，未确认的采集基线冻结，绝不自动延长到旧基线。

import {
  BASELINE_STATUS,
  MIN_BASELINE_NIGHTS,
  ROLE,
  DomainError,
  assert,
} from "./constants.mjs";
import {
  annotateAll,
  buildComparabilityGroups,
  computeNightStats,
} from "./comparability.mjs";
import { stableId } from "../core/util.mjs";

export function baselineIdFor(userId, caliberId) {
  return `bl:${userId}:${caliberId}`;
}

export class BaselineService {
  constructor(store) {
    this.store = store;
  }

  /** 取得某用户当前带标注的全部夜晚。 */
  annotatedNights(userId) {
    return annotateAll(
      this.store.nightsOfUser(userId),
      this.store.phasesOfUser(userId),
      this.store.exceptionsOfUser(userId),
    );
  }

  groupsFor(userId) {
    return buildComparabilityGroups(this.annotatedNights(userId));
  }

  get(baselineId) {
    return this.store.baselines.get(baselineId) ?? null;
  }

  forCaliber(userId, caliberId) {
    return this.store.baselines.get(baselineIdFor(userId, caliberId)) ?? null;
  }

  /**
   * 根据当前观察重算某口径的采集进度/候选统计。
   * 已确认基线是快照，不被新夜晚改写。
   */
  recomputeCandidate(userId, caliberId, at = new Date().toISOString()) {
    const id = baselineIdFor(userId, caliberId);
    const groups = this.groupsFor(userId);
    const group = groups.get(`${userId}::${caliberId}`);
    const caliber = this.store.calibers.get(caliberId) ?? null;

    let baseline = this.store.baselines.get(id);
    if (!baseline) {
      baseline = {
        baselineId: id,
        code: stableId("BL", userId, caliberId).slice(0, 8).toUpperCase(),
        userId,
        caliberId,
        caliber: caliber ? { ...caliber } : { caliberId },
        status: BASELINE_STATUS.COLLECTING,
        requiredNights: MIN_BASELINE_NIGHTS,
        includedNightIds: [],
        candidateStats: null,
        snapshot: null,
        progress: { eligible: 0, required: MIN_BASELINE_NIGHTS, missing: MIN_BASELINE_NIGHTS },
        history: [],
        createdAt: at,
        updatedAt: at,
      };
      this.store.baselines.set(id, baseline);
      this.#history(baseline, at, "created", "系统建立口径基线采集档");
    }

    // 已确认：冻结快照，只更新“确认后新增夜晚”的提示，不改动依据。
    if (baseline.status === BASELINE_STATUS.CONFIRMED) {
      const snapshotIds = new Set(baseline.includedNightIds);
      baseline.postConfirmNightIds = (group?.eligible ?? [])
        .map((n) => n.nightId)
        .filter((nid) => !snapshotIds.has(nid));
      baseline.updatedAt = at;
      return { baseline, group, changed: false, frozen: true };
    }

    if (baseline.status === BASELINE_STATUS.FROZEN) {
      baseline.updatedAt = at;
      return { baseline, group, changed: false, frozen: true };
    }

    const eligible = group?.eligible ?? [];
    const stats = computeNightStats(eligible);
    const previousStatus = baseline.status;
    baseline.caliber = caliber ? { ...caliber } : baseline.caliber;
    baseline.includedNightIds = eligible.map((n) => n.nightId);
    baseline.candidateStats = stats;
    baseline.progress = {
      eligible: eligible.length,
      required: MIN_BASELINE_NIGHTS,
      missing: Math.max(0, MIN_BASELINE_NIGHTS - eligible.length),
    };
    baseline.windowStart = group?.eligibleWindowStart ?? null;
    baseline.windowEnd = group?.eligibleWindowEnd ?? null;
    baseline.updatedAt = at;

    if (eligible.length >= MIN_BASELINE_NIGHTS) {
      baseline.status = BASELINE_STATUS.CANDIDATE;
      if (previousStatus !== BASELINE_STATUS.CANDIDATE) {
        this.#history(baseline, at, "candidate_ready", `已积累 ${eligible.length} 个同口径合格夜晚，形成候选基线`);
        this.store.recordEvent("baseline.candidate_ready", {
          at, baselineId: id, userId, caliberId, n: eligible.length,
        });
      }
    } else {
      baseline.status = BASELINE_STATUS.COLLECTING;
    }
    return { baseline, group, changed: true, frozen: false };
  }

  recomputeAll(userId, at) {
    const results = [];
    const groups = this.groupsFor(userId);
    for (const caliberId of groups.keys()) {
      const cid = caliberId.split("::").slice(1).join("::");
      results.push(this.recomputeCandidate(userId, cid, at));
    }
    return results;
  }

  /** 顾问确认候选基线为正式个人基线。 */
  confirm(baselineId, actor, at = new Date().toISOString()) {
    const baseline = this.get(baselineId);
    assert(baseline, "BASELINE_NOT_FOUND", `基线不存在：${baselineId}`);
    assert(actor?.role === ROLE.HEALTH_COACH, "BASELINE_CONFIRM_FORBIDDEN", "只有健康顾问可以确认基线成立", {
      actorRole: actor?.role,
    });
    if (baseline.status === BASELINE_STATUS.CONFIRMED) {
      throw new DomainError("BASELINE_ALREADY_CONFIRMED", "该基线已经顾问确认并固化为快照，不能重复确认", { baselineId });
    }
    assert(
      baseline.status === BASELINE_STATUS.CANDIDATE,
      "BASELINE_NOT_READY",
      `基线尚不可确认：同口径合格夜晚 ${baseline.progress?.eligible ?? 0}/${MIN_BASELINE_NIGHTS}，且口径必须一致、阶段夜晚已排除`,
      { progress: baseline.progress, status: baseline.status },
    );

    // 以当前候选统计固化为不可变依据快照。
    const stats = baseline.candidateStats ?? computeNightStats(
      this.#nightsByIds(baseline.includedNightIds),
    );
    baseline.status = BASELINE_STATUS.CONFIRMED;
    baseline.snapshot = {
      confirmedAt: at,
      caliberId: baseline.caliberId,
      caliber: baseline.caliber ? { ...baseline.caliber } : null,
      nightIds: [...baseline.includedNightIds],
      windowStart: baseline.windowStart,
      windowEnd: baseline.windowEnd,
      stats: stats ? JSON.parse(JSON.stringify(stats)) : null,
      reason: "顾问依据同口径、佩戴合格且无临时阶段的夜晚确认",
    };
    baseline.confirmedBy = actor.actorId;
    baseline.confirmedAt = at;
    this.#history(baseline, at, "confirmed", `顾问 ${actor.actorId} 确认；纳入 ${baseline.includedNightIds.length} 夜`);
    this.store.recordEvent("baseline.confirmed", {
      at, baselineId, userId: baseline.userId, caliberId: baseline.caliberId,
      confirmedBy: actor.actorId, nightCount: baseline.includedNightIds.length,
    });
    return baseline;
  }

  /** 成员对基线知悉/确认（计划开始条件之一）。 */
  acknowledge(baselineId, actor, at = new Date().toISOString()) {
    const baseline = this.get(baselineId);
    assert(baseline, "BASELINE_NOT_FOUND", `基线不存在：${baselineId}`);
    assert(actor?.role === ROLE.MEMBER && actor.actorId === baseline.userId,
      "BASELINE_ACK_FORBIDDEN", "只有基线所属用户可以知悉确认", { actorId: actor?.actorId, userId: baseline.userId });
    assert(baseline.status === BASELINE_STATUS.CONFIRMED, "BASELINE_NOT_CONFIRMED", "基线尚未经顾问确认");
    baseline.acknowledgedBy = actor.actorId;
    baseline.acknowledgedAt = at;
    this.#history(baseline, at, "acknowledged", "用户知悉并确认该基线覆盖范围");
    this.store.recordEvent("baseline.acknowledged", { at, baselineId, actorId: actor.actorId });
    return baseline;
  }

  freeze(baselineId, reason, at = new Date().toISOString(), actorId = "system") {
    const baseline = this.get(baselineId);
    assert(baseline, "BASELINE_NOT_FOUND", `基线不存在：${baselineId}`);
    if (baseline.status === BASELINE_STATUS.CONFIRMED) return baseline; // 正式基线永不被自动冻结
    if (baseline.status === BASELINE_STATUS.FROZEN) return baseline;
    baseline.status = BASELINE_STATUS.FROZEN;
    baseline.frozenReason = reason;
    baseline.frozenAt = at;
    this.#history(baseline, at, "frozen", reason, actorId);
    this.store.recordEvent("baseline.frozen", { at, baselineId, reason, actorId });
    return baseline;
  }

  /**
   * 口径对账：同设备出现更新口径（旧 caliber 不再有新夜晚），或设备绑定已结束，
   * 则把未确认的采集基线冻结。已确认基线保留为历史依据。
   */
  reconcileCalibers(userId, at = new Date().toISOString()) {
    const actions = [];
    const now = Date.parse(at);
    const calibers = [...this.store.calibers.values()].filter((c) => c.userId === userId || !c.userId);
    // 同 deviceModel 下的口径代际
    const byModel = new Map();
    for (const c of calibers) {
      const key = c.deviceModel ?? c.deviceId ?? c.caliberId;
      if (!byModel.has(key)) byModel.set(key, []);
      byModel.get(key).push(c);
    }
    for (const baseline of this.store.baselinesOfUser(userId)) {
      if (baseline.status === BASELINE_STATUS.CONFIRMED || baseline.status === BASELINE_STATUS.FROZEN) continue;
      const caliber = this.store.calibers.get(baseline.caliberId);
      if (!caliber) continue;

      // 1) 同型号设备已有更新的口径代际，且更新口径的引入时间晚于本口径。
      const siblings = byModel.get(caliber.deviceModel ?? caliber.deviceId) ?? [];
      const newer = siblings.filter((c) => c.introducedAt && Date.parse(c.introducedAt) > Date.parse(caliber.introducedAt ?? 0));
      if (newer.length) {
        this.freeze(baseline.baselineId,
          `设备 ${caliber.deviceModel} 口径已升级至 ${newer.map((c) => c.caliberId).join(",")}，旧口径不再累积；不可自动并入新基线`,
          at, "system:caliber-reconcile");
        actions.push({ baselineId: baseline.baselineId, action: "frozen", reason: "caliber_upgraded" });
        continue;
      }

      // 2) 产生该口径的设备当前无有效绑定（更换/归还/借用结束）。
      const deviceId = caliber.deviceId;
      if (deviceId) {
        const active = this.store.bindings.some(
          (b) => b.deviceId === deviceId && b.userId === userId &&
            Date.parse(b.startAt) <= now && (!b.endAt || Date.parse(b.endAt) > now),
        );
        if (!active) {
          this.freeze(baseline.baselineId,
            `设备 ${deviceId} 对用户 ${userId} 的绑定已结束，该口径不再产生新夜晚`,
            at, "system:binding-reconcile");
          actions.push({ baselineId: baseline.baselineId, action: "frozen", reason: "binding_ended" });
        }
      }
    }
    return actions;
  }

  /** 干预计划引用基线时，取不可变依据；若引用的是已确认基线则返回快照。 */
  basisOf(baselineId) {
    const baseline = this.get(baselineId);
    assert(baseline, "BASELINE_NOT_FOUND", `计划引用的基线不存在：${baselineId}`);
    assert(baseline.status === BASELINE_STATUS.CONFIRMED && baseline.snapshot,
      "BASELINE_NOT_CONFIRMED", "计划只能引用已经顾问确认的基线作为依据");
    return {
      baselineId: baseline.baselineId,
      code: baseline.code,
      userId: baseline.userId,
      caliberId: baseline.caliberId,
      caliber: JSON.parse(JSON.stringify(baseline.snapshot.caliber ?? baseline.caliber)),
      capturedAt: baseline.confirmedAt,
      windowStart: baseline.snapshot.windowStart,
      windowEnd: baseline.snapshot.windowEnd,
      nightIds: [...baseline.snapshot.nightIds],
      stats: JSON.parse(JSON.stringify(baseline.snapshot.stats)),
    };
  }

  #nightsByIds(ids) {
    return ids.map((id) => this.store.nights.get(id)).filter(Boolean);
  }

  #history(baseline, at, action, detail, actorId = "system") {
    baseline.history.push({ at, action, detail, actorId });
  }
}

export { DomainError };
