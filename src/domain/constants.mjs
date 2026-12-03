// 领域常量与规则阈值。所有“能不能比较 / 能不能下结论”的口径集中在这里。

export const ROLE = Object.freeze({
  MEMBER: "member",
  HEALTH_COACH: "health_coach",
  SUPPORT_OPERATOR: "support_operator",
});

export const PHASE_KIND = Object.freeze({
  TRAVEL: "travel",
  SHIFT: "shift",
  ILLNESS: "illness",
  OTHER: "other",
});

export const PHASE_LABEL = Object.freeze({
  travel: "旅行",
  shift: "轮班",
  illness: "生病",
  other: "临时阶段",
});

export const BASELINE_STATUS = Object.freeze({
  COLLECTING: "collecting", // 同口径夜晚不足，候选尚未形成
  CANDIDATE: "candidate", // 已满足最小样本，系统算出候选基线
  CONFIRMED: "confirmed", // 顾问确认（用户可再知悉确认），成为正式依据
  FROZEN: "frozen", // 口径被升级/设备解绑，非确认基线停止累积
});

export const PLAN_STATUS = Object.freeze({
  PROPOSED: "proposed",
  ACTIVE: "active",
  PAUSED: "paused",
  AMENDED: "amended", // 被新版本改约替代，旧版本与依据保留
  COMPLETED: "completed",
  CANCELLED: "cancelled",
});

export const EXCEPTION_KIND = Object.freeze({
  ONE_OFF_LATE: "one_off_late_bed",
  ONE_OFF_EARLY: "one_off_early_wake",
  OTHER: "one_off_other",
});

// 建立个人基线所需的最少“同口径 + 佩戴合格 + 无临时阶段 + 非例外”夜晚数。
export const MIN_BASELINE_NIGHTS = 7;
// 对干预效果下趋势性结论所需的最少可评估夜晚数（少于此只给早期信号）。
export const MIN_TREND_NIGHTS = 5;
// 佩戴质量门槛：夜间覆盖比例低于此值不进入基线/效果样本。
export const MIN_WEAR_COVERAGE = 0.85;
// 合理睡眠时长下限（分钟），低于此视为记录异常而非完整睡眠。
export const MIN_SLEEP_MINUTES = 300;

export const QUALITY = Object.freeze({ HIGH: "high", MEDIUM: "medium", LOW: "low" });

export const NIGHT_SCOPE = Object.freeze({
  ASSESSABLE: "assessable", // 同口径、在计划周期内、无阶段/例外/质量问题，可进入效果样本
  ADHERENT: "adherent",
  DEVIATION: "deviation",
  PHASE_EXCLUDED: "phase_excluded",
  EXCEPTION: "exception",
  QUALITY_EXCLUDED: "quality_excluded",
  CROSS_CALIBER_REFERENCE: "cross_caliber_reference",
  OUT_OF_PERIOD: "out_of_period",
});

export class DomainError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = "DomainError";
    this.code = code;
    this.details = details;
  }
}

export function assert(condition, code, message, details) {
  if (!condition) throw new DomainError(code, message, details);
}
