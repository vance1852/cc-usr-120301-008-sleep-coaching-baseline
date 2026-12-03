// 临时生活阶段（旅行/轮班/生病）办理。
// 阶段只改变观察的“解释范围”，不删除、不改写任何真实测量。

import { PHASE_KIND, DomainError, assert } from "./constants.mjs";
import { dateInRange } from "../core/time.mjs";
import { stableId } from "../core/util.mjs";

const VALID_KINDS = new Set(Object.values(PHASE_KIND));

export class PhaseService {
  constructor(store) {
    this.store = store;
  }

  /**
   * @param {object} input
   * @param {string} input.userId
   * @param {'travel'|'shift'|'illness'|'other'} input.kind
   * @param {string} input.startDate YYYY-MM-DD（含）
   * @param {string} input.endDate YYYY-MM-DD（含）
   * @param {string} [input.tzId] 阶段所在时区（旅行关键）
   * @param {string} [input.label]
   * @param {string} [input.note]
   * @param {string} input.actorId 办理人（member actorId）
   * @param {string} input.at 办理时刻 ISO
   * @param {string} [input.phaseId] 消息携带的稳定 id（幂等）
   * @param {string} [input.sourceMessageId]
   */
  mark(input) {
    const { userId, kind, startDate, endDate, actorId, at } = input;
    assert(userId, "PHASE_NO_USER", "缺少用户");
    assert(VALID_KINDS.has(kind), "PHASE_BAD_KIND", `未知阶段类型：${kind}`);
    assert(/^\d{4}-\d{2}-\d{2}$/.test(startDate ?? ""), "PHASE_BAD_DATE", "startDate 必须是 YYYY-MM-DD");
    assert(/^\d{4}-\d{2}-\d{2}$/.test(endDate ?? ""), "PHASE_BAD_DATE", "endDate 必须是 YYYY-MM-DD");
    assert(startDate <= endDate, "PHASE_DATE_ORDER", "阶段开始日期不能晚于结束日期", { startDate, endDate });

    const phaseId = input.phaseId ?? stableId("ph", userId, kind, startDate, endDate);
    const existing = this.store.phases.get(phaseId);
    if (existing) return { phase: existing, created: false };

    const phase = {
      phaseId,
      userId,
      kind,
      startDate,
      endDate,
      tzId: input.tzId ?? null,
      label: input.label ?? null,
      note: input.note ?? null,
      markedBy: actorId ?? userId,
      markedAt: at ?? new Date().toISOString(),
      sourceMessageId: input.sourceMessageId ?? null,
    };
    this.store.phases.set(phaseId, phase);
    this.store.recordEvent("phase.marked", {
      at: phase.markedAt,
      phaseId,
      userId,
      kind,
      startDate,
      endDate,
      tzId: phase.tzId,
      actorId: phase.markedBy,
      sourceMessageId: phase.sourceMessageId,
    });
    return { phase, created: true };
  }

  /** 提前结束阶段（用户说“今天起恢复正常”）。 */
  endEarly(phaseId, endDate, actorId, at) {
    const phase = this.store.phases.get(phaseId);
    assert(phase, "PHASE_NOT_FOUND", `阶段不存在：${phaseId}`);
    assert(dateInRange(endDate, phase.startDate, phase.endDate) || endDate < phase.endDate,
      "PHASE_END_INVALID", "提前结束日期必须落在原区间内或更早", { phaseId, endDate });
    phase.endDate = endDate;
    phase.endedEarlyBy = actorId;
    phase.endedEarlyAt = at;
    this.store.recordEvent("phase.ended_early", { at, phaseId, endDate, actorId });
    return phase;
  }

  overlapsNight(phase, bedDate) {
    return dateInRange(bedDate, phase.startDate, phase.endDate);
  }
}
