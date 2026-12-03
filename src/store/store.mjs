// 本地存储：内存集合 + 领域事件日志 + JSON 快照。
// 演示与测试都在单进程内运行；CLI 演示结束时导出快照到 data/ 供检查。

export class Store {
  constructor() {
    /** @type {Map<string, any>} actorId -> actor */
    this.actors = new Map();
    /** @type {Map<string, any>} deviceId -> device 主数据 */
    this.devices = new Map();
    /** @type {Array<any>} 绑定关系（含历史区间） */
    this.bindings = [];
    /** @type {Map<string, any>} caliberId -> 口径档案（设备型号+固件+算法代际） */
    this.calibers = new Map();

    /** 接收入口信封台账（按接收顺序） */
    this.envelopes = [];
    /** messageId -> { fingerprint, envelopeId, status } */
    this.messageIndex = new Map();
    /** 同 messageId 但内容指纹冲突的投递 */
    this.messageConflicts = [];
    /** 无法归属到用户的信封 */
    this.unresolved = [];

    /** @type {Map<string, any>} nightId -> SleepNight 规范事实 */
    this.nights = new Map();
    this.wearReports = [];
    this.activityReports = [];
    this.tzChanges = [];

    /** @type {Map<string, any>} phaseId -> LifePhase */
    this.phases = new Map();
    /** @type {Map<string, any>} exceptionId -> ScheduleException */
    this.exceptions = new Map();

    /** @type {Map<string, any>} baselineId -> Baseline */
    this.baselines = new Map();
    /** planFamilyId -> family */
    this.planFamilies = new Map();
    /** planId -> PlanVersion */
    this.plans = new Map();
    /** amendmentRequestId -> request */
    this.amendmentRequests = new Map();

    /** @type {Array<any>} 复盘记录（不可变快照） */
    this.reviews = [];

    /** 领域事件流（办理动作与重要 ingestion 事件） */
    this.events = [];
  }

  recordEvent(type, payload = {}) {
    const event = { seq: this.events.length + 1, type, at: payload.at ?? new Date().toISOString(), ...payload };
    delete event.at;
    event.at = payload.at ?? new Date().toISOString();
    this.events.push(event);
    return event;
  }

  /** 某设备在指定瞬间的有效绑定（绑定区间包含 observedAt）。 */
  activeBinding(deviceId, instantIso) {
    const t = Date.parse(instantIso);
    return this.bindings.find((b) => {
      if (b.deviceId !== deviceId) return false;
      const start = Date.parse(b.startAt);
      const end = b.endAt ? Date.parse(b.endAt) : Number.POSITIVE_INFINITY;
      return start <= t && t < end;
    }) ?? null;
  }

  /** 某用户的全部睡眠夜（规范事实），按 bedDate 排序。 */
  nightsOfUser(userId) {
    return [...this.nights.values()]
      .filter((n) => n.userId === userId)
      .sort((a, b) => (a.bedDate < b.bedDate ? -1 : a.bedDate > b.bedDate ? 1 : a.bedtimeAxis - b.bedtimeAxis));
  }

  phasesOfUser(userId) {
    return [...this.phases.values()].filter((p) => p.userId === userId);
  }

  exceptionsOfUser(userId) {
    return [...this.exceptions.values()]
      .filter((e) => e.userId === userId)
      .sort((a, b) => (a.at < b.at ? -1 : 1));
  }

  baselinesOfUser(userId) {
    return [...this.baselines.values()].filter((b) => b.userId === userId);
  }

  plansOfUser(userId) {
    return [...this.plans.values()]
      .filter((p) => p.userId === userId)
      .sort((a, b) => (a.createdAt < b.createdAt ? -1 : 1));
  }

  exportSnapshot() {
    return {
      exportedAt: new Date().toISOString(),
      actors: [...this.actors.values()],
      devices: [...this.devices.values()],
      bindings: this.bindings,
      calibers: [...this.calibers.values()],
      envelopeCount: this.envelopes.length,
      messageConflicts: this.messageConflicts,
      unresolved: this.unresolved,
      nights: [...this.nights.values()],
      wearReports: this.wearReports,
      activityReports: this.activityReports,
      tzChanges: this.tzChanges,
      phases: [...this.phases.values()],
      exceptions: [...this.exceptions.values()],
      baselines: [...this.baselines.values()],
      planFamilies: [...this.planFamilies.values()],
      plans: [...this.plans.values()],
      amendmentRequests: [...this.amendmentRequests.values()],
      reviews: this.reviews,
      events: this.events,
    };
  }
}
