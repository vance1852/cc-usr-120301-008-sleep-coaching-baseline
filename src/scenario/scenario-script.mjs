// 本地合成场景脚本（确定性）：两个用户、不同设备/口径、旅行/轮班/生病阶段、
// 补传/重试/双路由、设备更换与固件口径升级、例外与正式改约、暂停/恢复、复盘。
//
// 步骤类型：
//   { kind:'messages', id, t, label, envelopes }  投递一批设备/手机信封
//   { kind:'action',   id, t, label, action, args } 办理动作（由 runner 映射到服务）
//   { kind:'review',   id, t, key, userId, title, spotlights }

import { buildNightMessages, lifecycleEnvelope } from "../sim/message-factory.mjs";
import { mulberry32, clamp } from "../core/util.mjs";
import { minutesToHM } from "../core/time.mjs";

export const NOW_ACT1 = "2026-12-03T15:40:00.000Z"; // 北京时间 23:40
export const NOW_ACT2 = "2026-12-07T01:45:00.000Z"; // 北京时间 09:45

export const USER = {
  LIN: "u-lin",
  CHEN: "u-chen",
  COACH: "coach-zhou",
  OPERATOR: "operator-support",
  WANG: "u-wang",
};

export const DEV = {
  LIN_BAND: "dev-lin-band",
  LIN_BORROW: "dev-lin-borrow",
  LIN_RING: "dev-lin-ring",
  LIN_PHONE: "phone-lin",
  CHEN_WATCH: "dev-chen-watch",
  CHEN_PHONE: "phone-chen",
};

export const CAL = {
  LIN_BAND: {
    caliberId: "cal-lin-band-sa230", deviceId: DEV.LIN_BAND, userId: USER.LIN,
    deviceModel: "BandLite-7", firmwareVersion: "fw-2.4.1",
    algoId: "sleep-algo", algoVersion: "2.3.0", scoreScale: "sleep-score-100-v2",
    introducedAt: "2026-10-01T00:00:00.000Z",
  },
  LIN_BORROW: {
    caliberId: "cal-borrow-ring-sa180", deviceId: DEV.LIN_BORROW, userId: USER.LIN,
    deviceModel: "RingGo-Mini", firmwareVersion: "fw-rg-1.9",
    algoId: "sleep-algo", algoVersion: "1.8.0", scoreScale: "sleep-score-100-v1",
    introducedAt: "2026-09-01T00:00:00.000Z",
  },
  LIN_RING_310: {
    caliberId: "cal-lin-ring-sa310", deviceId: DEV.LIN_RING, userId: USER.LIN,
    deviceModel: "RingAir-2", firmwareVersion: "fw-ra-4.0.2",
    algoId: "sleep-algo", algoVersion: "3.1.0", scoreScale: "sleep-score-100-v3",
    introducedAt: "2026-11-23T10:00:00.000Z",
  },
  LIN_RING_320: {
    caliberId: "cal-lin-ring-sa320", deviceId: DEV.LIN_RING, userId: USER.LIN,
    deviceModel: "RingAir-2", firmwareVersion: "fw-ra-4.1.0",
    algoId: "sleep-algo", algoVersion: "3.2.0", scoreScale: "sleep-score-100-v3.2-recal",
    introducedAt: "2026-11-28T12:00:00.000Z",
    changeNote: "固件 4.1.0：睡眠评分口径重标定，深睡/REM 分段边界调整，分数与旧口径不可直接比较",
  },
  CHEN_WATCH: {
    caliberId: "cal-chen-watch-sa190", deviceId: DEV.CHEN_WATCH, userId: USER.CHEN,
    deviceModel: "WatchFit-S2", firmwareVersion: "fw-wf-1.8.3",
    algoId: "sleep-algo", algoVersion: "1.9.0", scoreScale: "sleep-score-100-v1",
    introducedAt: "2026-09-20T00:00:00.000Z",
  },
};

export const ID = {
  LIN_BASELINE_BAND: `bl:${USER.LIN}:${CAL.LIN_BAND.caliberId}`,
  LIN_BASELINE_RING_310: `bl:${USER.LIN}:${CAL.LIN_RING_310.caliberId}`,
  LIN_BASELINE_RING_320: `bl:${USER.LIN}:${CAL.LIN_RING_320.caliberId}`,
  LIN_BASELINE_BORROW: `bl:${USER.LIN}:${CAL.LIN_BORROW.caliberId}`,
  CHEN_BASELINE: `bl:${USER.CHEN}:${CAL.CHEN_WATCH.caliberId}`,
  LIN_FAMILY: "pf-lin-routine",
  LIN_PLAN_V1: "pf-lin-routine-v1",
  LIN_PLAN_V2: "pf-lin-routine-v2",
  LIN_AMEND_REQ: "amr-lin-commute-20261201",
  CHEN_FAMILY: "pf-chen-shiftcare",
  CHEN_PLAN_V1: "pf-chen-shiftcare-v1",
  PHASE_LIN_TRAVEL: "ph-lin-travel-tokyo",
  PHASE_CHEN_SHIFT: "ph-chen-shift-rotation",
  PHASE_CHEN_ILLNESS: "ph-chen-illness-flu",
  EX_LIN_BIRTHDAY: "ex:u-lin:n:u-lin:2026-11-20",
};

export const MASTER_DATA = {
  actors: [
    { actorId: USER.LIN, role: "member", label: "林晚", homeTzId: "Asia/Shanghai" },
    { actorId: USER.CHEN, role: "member", label: "陈默", homeTzId: "Asia/Shanghai" },
    { actorId: USER.COACH, role: "health_coach", label: "周敏（健康顾问）" },
    { actorId: USER.OPERATOR, role: "support_operator", label: "支持运维" },
    { actorId: USER.WANG, role: "member", label: "王磊（借用戒指原主人）", homeTzId: "Asia/Shanghai" },
  ],
  devices: [
    { deviceId: DEV.LIN_BAND, kind: "sleep_band", model: "BandLite-7", registeredAt: "2026-10-01T08:00:00.000Z", firmwareVersion: CAL.LIN_BAND.firmwareVersion, algoId: CAL.LIN_BAND.algoId, algoVersion: CAL.LIN_BAND.algoVersion, currentCaliberId: CAL.LIN_BAND.caliberId },
    { deviceId: DEV.LIN_BORROW, kind: "health_ring", model: "RingGo-Mini", registeredAt: "2026-09-01T00:00:00.000Z", firmwareVersion: CAL.LIN_BORROW.firmwareVersion, algoId: CAL.LIN_BORROW.algoId, algoVersion: CAL.LIN_BORROW.algoVersion, currentCaliberId: CAL.LIN_BORROW.caliberId },
    { deviceId: DEV.LIN_RING, kind: "health_ring", model: "RingAir-2", registeredAt: "2026-11-23T10:00:00.000Z", firmwareVersion: CAL.LIN_RING_310.firmwareVersion, algoId: CAL.LIN_RING_310.algoId, algoVersion: CAL.LIN_RING_310.algoVersion, currentCaliberId: CAL.LIN_RING_310.caliberId },
    { deviceId: DEV.LIN_PHONE, kind: "mobile_gateway", model: "PhoneGateway-iOS", registeredAt: "2026-10-01T08:05:00.000Z" },
    { deviceId: DEV.CHEN_WATCH, kind: "sleep_band", model: "WatchFit-S2", registeredAt: "2026-09-20T00:00:00.000Z", firmwareVersion: CAL.CHEN_WATCH.firmwareVersion, algoId: CAL.CHEN_WATCH.algoId, algoVersion: CAL.CHEN_WATCH.algoVersion, currentCaliberId: CAL.CHEN_WATCH.caliberId },
    { deviceId: DEV.CHEN_PHONE, kind: "mobile_gateway", model: "PhoneGateway-Android", registeredAt: "2026-09-20T00:05:00.000Z" },
  ],
  bindings: [
    { bindingId: "b-lin-band", deviceId: DEV.LIN_BAND, userId: USER.LIN, startAt: "2026-10-01T08:00:00.000Z", endAt: "2026-11-21T02:00:00.000Z", reason: "日常佩戴，后更换戒指", source: "pairing" },
    { bindingId: "b-wang-borrow-ring", deviceId: DEV.LIN_BORROW, userId: USER.WANG, startAt: "2026-09-01T00:00:00.000Z", endAt: "2026-11-20T12:00:00.000Z", reason: "设备原主人", source: "pairing" },
    { bindingId: "b-lin-borrow", deviceId: DEV.LIN_BORROW, userId: USER.LIN, startAt: "2026-11-21T12:00:00.000Z", endAt: "2026-11-23T12:00:00.000Z", reason: "旧手环送修，临时借用同事 RingGo-Mini", source: "borrow" },
    { bindingId: "b-lin-ring", deviceId: DEV.LIN_RING, userId: USER.LIN, startAt: "2026-11-23T10:00:00.000Z", endAt: null, reason: "更换新戒指 RingAir-2", source: "pairing" },
    { bindingId: "b-phone-lin", deviceId: DEV.LIN_PHONE, userId: USER.LIN, startAt: "2026-10-01T08:05:00.000Z", endAt: null, source: "pairing" },
    { bindingId: "b-chen-watch", deviceId: DEV.CHEN_WATCH, userId: USER.CHEN, startAt: "2026-09-20T00:00:00.000Z", endAt: null, source: "pairing" },
    { bindingId: "b-phone-chen", deviceId: DEV.CHEN_PHONE, userId: USER.CHEN, startAt: "2026-09-20T00:05:00.000Z", endAt: null, source: "pairing" },
  ],
  calibers: [CAL.LIN_BAND, CAL.LIN_BORROW, CAL.LIN_RING_310, CAL.LIN_RING_320, CAL.CHEN_WATCH],
};

// ---------- 构造辅助 ----------

function R(bedDate, bedtime, durationMin, score, opts = {}) {
  return { bedDate, bedtime, durationMin, score, ...opts };
}

function linSpec(row, overrides = {}) {
  const tag = `lin-${row.bedDate.slice(5).replace("-", "")}-${row.bedtime.replace(":", "")}`;
  return {
    tag,
    userId: USER.LIN,
    deviceId: row.device ?? DEV.LIN_BAND,
    phoneDeviceId: row.phone ?? DEV.LIN_PHONE,
    reportedBy: USER.LIN,
    caliber: row.caliber ?? CAL.LIN_BAND,
    bedDate: row.bedDate,
    bedtime: row.bedtime,
    durationMin: row.durationMin,
    score: row.score,
    tzId: row.tz ?? "Asia/Shanghai",
    sessionKind: row.sessionKind ?? "nocturnal",
    route: row.route ?? "device",
    coverageRatio: row.coverageRatio ?? 0.97,
    gapEvents: row.gapEvents ?? [],
    wearQualityHint: row.wearQualityHint ?? "high",
    restingHr: row.hr,
    duplicate: row.duplicate ?? false,
    receivedAt: row.receivedAt ?? null,
    ...overrides,
  };
}

function batchEnvelopes(specs) {
  return specs.flatMap((s) => buildNightMessages(s));
}

function lifecycle(step) {
  return lifecycleEnvelope({
    envelopeId: step.envelopeId,
    messageId: step.messageId,
    deviceId: step.deviceId,
    reportedBy: step.reportedBy ?? step.userId,
    operation: step.operation,
    observedAt: step.t,
    receivedAt: step.receivedAt ?? step.t,
    payload: step.payload,
  });
}

// ---------- 林晚：第一幕时间线（截至 2026-12-03 深夜） ----------

export function buildLinAct1Steps() {
  const steps = [];
  const msg = (id, t, label, envelopes) => steps.push({ kind: "messages", id, t, label, envelopes });
  const act = (id, t, label, action, args) => steps.push({ kind: "action", id, t, label, action, args });
  const review = (id, t, key, title, spotlights) =>
    steps.push({ kind: "review", id, t, key, userId: USER.LIN, title, spotlights });

  // 10/12–10/31 旧手环基线期（20 夜；10/19 低佩戴；10/26 重试）
  const octRows = [
    R("2026-10-12", "23:48", 442, 78),
    R("2026-10-13", "23:56", 436, 76),
    R("2026-10-14", "23:31", 455, 82),
    R("2026-10-15", "00:14", 428, 74),
    R("2026-10-16", "23:40", 448, 80),
    R("2026-10-17", "23:22", 462, 85),
    R("2026-10-18", "23:50", 440, 79),
    R("2026-10-19", "23:10", 452, 72, { coverageRatio: 0.62, wearQualityHint: "low", gapEvents: [{ durationMin: 120, reason: "表带松动，夜间多次脱离" }] }),
    R("2026-10-20", "23:44", 446, 81),
    R("2026-10-21", "23:36", 452, 83),
    R("2026-10-22", "23:58", 432, 77),
    R("2026-10-23", "23:28", 458, 84),
    R("2026-10-24", "00:06", 438, 78),
    R("2026-10-25", "23:42", 449, 82),
    R("2026-10-26", "23:19", 461, 86, { duplicate: true }),
    R("2026-10-27", "23:51", 441, 80),
    R("2026-10-28", "23:33", 454, 83),
    R("2026-10-29", "23:47", 447, 81),
    R("2026-10-30", "23:25", 460, 85),
    R("2026-10-31", "23:59", 435, 76),
  ];
  msg("lin-g-oct", "2026-10-31T23:59:00.000Z", "旧手环 BandLite-7 基线积累期：10/12–10/31 共 20 夜（含 10/19 低佩戴排除、10/26 同一消息重投）", batchEnvelopes(octRows.map(linSpec)));

  // 11/01–11/02 双路由
  msg("lin-g-nov0102", "2026-11-02T23:30:00.000Z", "11/01–11/02：设备直报 + 手机汇总双路由（同 nightId 合并）",
    batchEnvelopes([
      linSpec(R("2026-11-01", "23:39", 450, 82, { route: "dual" })),
      linSpec(R("2026-11-02", "23:30", 456, 84, { route: "dual" })),
    ]));

  // 11/04–11/08
  msg("lin-g-nov0408", "2026-11-08T23:46:00.000Z", "11/04–11/08：手机端先汇总的 5 夜",
    batchEnvelopes([
      linSpec(R("2026-11-04", "23:52", 439, 79, { route: "dual" })),
      linSpec(R("2026-11-05", "23:34", 453, 83, { route: "dual" })),
      linSpec(R("2026-11-06", "23:41", 448, 81, { route: "dual" })),
      linSpec(R("2026-11-07", "23:27", 457, 85, { route: "dual" })),
      linSpec(R("2026-11-08", "23:46", 444, 82, { route: "dual" })),
    ]));

  // 11/03 补传（接收时间 11/09 晚）
  msg("lin-g-backfill", "2026-11-09T14:10:05.000Z", "补传：归属 11/03 的夜晚在 11/09 22:10（北京）才由手机同步补传",
    batchEnvelopes([
      linSpec(R("2026-11-03", "23:45", 445, 80, { route: "dual", receivedAt: "2026-11-09T14:10:05.000Z" })),
    ]));

  act("lin-a-recompute-bl1", "2026-11-09T14:20:00.000Z", "系统重算旧手环口径候选基线（27 个合格夜 ≥ 7）",
    "baseline.recompute", { userId: USER.LIN, caliberId: CAL.LIN_BAND.caliberId, at: "2026-11-09T14:20:00.000Z" });
  act("lin-a-confirm-bl1", "2026-11-10T01:30:00.000Z", "顾问周敏确认基线 BL-林晚-旧手环（快照锁定 10/12–11/08 的 27 夜）",
    "baseline.confirm", { baselineId: ID.LIN_BASELINE_BAND, actorId: USER.COACH, at: "2026-11-10T01:30:00.000Z" });
  act("lin-a-propose-p1", "2026-11-10T01:40:00.000Z", "顾问提出干预 P1：目标就寝 23:30±20 分、睡眠 ≥7h，周期 11/11–12/07，依据 BL-1",
    "plan.propose", {
      at: "2026-11-10T01:40:00.000Z",
      input: {
        familyId: ID.LIN_FAMILY, planId: ID.LIN_PLAN_V1, userId: USER.LIN, coachId: USER.COACH,
        title: "规律就寝 4 周（旧手环基线）",
        target: { bedtimeLocal: "23:30", bedtimeToleranceMin: 20, minSleepMin: 420, wakeLocal: "07:10" },
        periodStart: "2026-11-11", periodEnd: "2026-12-07",
        baselineId: ID.LIN_BASELINE_BAND,
      },
    });
  act("lin-a-ack-bl1", "2026-11-10T12:10:00.000Z", "林晚在手机端知悉确认基线覆盖范围",
    "baseline.acknowledge", { baselineId: ID.LIN_BASELINE_BAND, actorId: USER.LIN, at: "2026-11-10T12:10:00.000Z" });
  act("lin-a-confirm-p1", "2026-11-10T12:20:00.000Z", "林晚确认 P1，计划 11/11 开始执行",
    "plan.confirm", { planId: ID.LIN_PLAN_V1, actorId: USER.LIN, at: "2026-11-10T12:20:00.000Z" });

  // 旅行阶段标记（手机消息）
  msg("lin-m-phase-travel", "2026-11-11T12:30:00.000Z", "林晚通过手机标记旅行阶段：东京出差 11/12–11/18（Asia/Tokyo）",
    [lifecycle({
      envelopeId: "env-lin-phase-travel", messageId: "msg-lin-phase-travel", deviceId: DEV.LIN_PHONE,
      operation: "life_stage_marked", t: "2026-11-11T12:30:00.000Z", userId: USER.LIN,
      payload: { phaseId: ID.PHASE_LIN_TRAVEL, userId: USER.LIN, kind: "travel", startDate: "2026-11-12", endDate: "2026-11-18", tzId: "Asia/Tokyo", label: "东京出差", note: "客户现场，含晚间应酬；手机时区随当地切换", markedAt: "2026-11-11T12:30:00.000Z" },
    })]);

  // 11/11 在家的计划首夜
  msg("lin-g-1111", "2026-11-11T23:14:00.000Z", "P1 第 1 夜（上海）：23:47 入睡，达标边缘",
    batchEnvelopes([linSpec(R("2026-11-11", "23:47", 446, 80, { route: "phone", hr: 59 }))]));

  msg("lin-m-tz-out", "2026-11-12T06:05:00.000Z", "手机时区变更：Asia/Shanghai → Asia/Tokyo（航班抵达）",
    [lifecycle({
      envelopeId: "env-lin-tz-out", messageId: "msg-lin-tz-out", deviceId: DEV.LIN_PHONE,
      operation: "timezone_changed", t: "2026-11-12T06:05:00.000Z", userId: USER.LIN,
      payload: { tzId: "Asia/Tokyo", previousTzId: "Asia/Shanghai", effectiveAt: "2026-11-12T06:05:00.000Z", note: "落地东京自动切换" },
    })]);

  // 东京 6 夜（归属日 11/12–11/17，当地钟点；含 11/17 晚应酬凌晨才睡的差夜）
  msg("lin-g-tokyo", "2026-11-17T21:57:00.000Z", "东京旅行 6 夜（同旧手环口径但处于 travel 阶段 + 时区切换；分数偏低含时差/应酬，全部保留但移出基线与效果样本）",
    batchEnvelopes([
      linSpec(R("2026-11-12", "23:52", 402, 69, { tz: "Asia/Tokyo", route: "phone", hr: 66 })),
      linSpec(R("2026-11-13", "00:21", 396, 66, { tz: "Asia/Tokyo", route: "phone", hr: 68 })),
      linSpec(R("2026-11-14", "23:40", 420, 72, { tz: "Asia/Tokyo", route: "phone", hr: 64 })),
      linSpec(R("2026-11-15", "00:05", 408, 70, { tz: "Asia/Tokyo", route: "phone", hr: 65 })),
      linSpec(R("2026-11-16", "23:18", 430, 75, { tz: "Asia/Tokyo", route: "phone" })),
      linSpec(R("2026-11-17", "00:47", 362, 61, { tz: "Asia/Tokyo", route: "phone", hr: 72, note: "客户晚宴至凌晨" })),
    ]));

  msg("lin-m-tz-back", "2026-11-18T12:40:00.000Z", "返程抵达上海：时区切回 Asia/Shanghai",
    [lifecycle({
      envelopeId: "env-lin-tz-back", messageId: "msg-lin-tz-back", deviceId: DEV.LIN_PHONE,
      operation: "timezone_changed", t: "2026-11-18T12:40:00.000Z", userId: USER.LIN,
      payload: { tzId: "Asia/Shanghai", previousTzId: "Asia/Tokyo", effectiveAt: "2026-11-18T12:40:00.000Z" },
    })]);

  msg("lin-g-home-after-travel", "2026-11-19T23:35:00.000Z", "回家后恢复两夜（11/18 恢复夜、11/19）：同口径正常阶段，P1 依从良好",
    batchEnvelopes([
      linSpec(R("2026-11-18", "23:24", 452, 83, { route: "phone" })),
      linSpec(R("2026-11-19", "23:31", 455, 84, { route: "phone" })),
    ]));

  // 11/20 夜：生日聚会，凌晨 01:12 入睡（归属夜仍为 11/20）
  msg("lin-g-exception-night", "2026-11-20T23:51:00.000Z", "11/20 夜：朋友生日，凌晨 01:12 才入睡、仅 6h38m、评分 68（真实测量保留）",
    batchEnvelopes([linSpec(R("2026-11-20", "01:12", 398, 68, { route: "device", hr: 63 }))]));
  act("lin-a-exception", "2026-11-21T01:20:00.000Z", "林晚登记一次例外（“昨晚朋友生日，一次性”）——不改计划目标",
    "exception.mark", { userId: USER.LIN, nightId: `n:${USER.LIN}:2026-11-20`, bedDate: "2026-11-20", kind: "one_off_late_bed", note: "朋友生日聚会，凌晨才睡；属一次例外，不是作息改约", actorId: USER.LIN, at: "2026-11-21T01:20:00.000Z" });

  // 设备更换 / 借用
  msg("lin-m-band-unbind", "2026-11-21T02:00:00.000Z", "旧手环 BandLite-7 解绑（送修/更换），旧口径不再产生新夜晚",
    [lifecycle({
      envelopeId: "env-lin-band-unbind", messageId: "msg-lin-band-unbind", deviceId: DEV.LIN_BAND,
      operation: "binding_changed", t: "2026-11-21T02:00:00.000Z", userId: USER.LIN,
      payload: { bindingId: "b-lin-band", deviceId: DEV.LIN_BAND, userId: USER.LIN, action: "unbound", startAt: "2026-10-01T08:00:00.000Z", endAt: "2026-11-21T02:00:00.000Z", reason: "更换设备" },
    })]);
  msg("lin-m-borrow-bind", "2026-11-21T12:00:00.000Z", "临时借用同事王磊的 RingGo-Mini，建立临时绑定（11/21–11/23）",
    [lifecycle({
      envelopeId: "env-lin-borrow-bind", messageId: "msg-lin-borrow-bind", deviceId: DEV.LIN_BORROW,
      operation: "binding_changed", t: "2026-11-21T12:00:00.000Z", userId: USER.LIN,
      payload: { bindingId: "b-lin-borrow", deviceId: DEV.LIN_BORROW, userId: USER.LIN, action: "borrow_start", startAt: "2026-11-21T12:00:00.000Z", endAt: "2026-11-23T12:00:00.000Z", reason: "旧手环送修，临时借用" },
    })]);
  msg("lin-g-borrow", "2026-11-22T23:09:00.000Z", "借用戒指 2 夜（口径 cal-borrow-ring-sa180，仅 2 夜，不建基线、不并入旧基线）",
    batchEnvelopes([
      linSpec(R("2026-11-21", "23:20", 438, 74, { device: DEV.LIN_BORROW, caliber: CAL.LIN_BORROW, route: "phone" })),
      linSpec(R("2026-11-22", "23:05", 451, 78, { device: DEV.LIN_BORROW, caliber: CAL.LIN_BORROW, route: "phone" })),
    ]));
  msg("lin-m-ring-bind-profile", "2026-11-23T10:00:00.000Z", "新戒指 RingAir-2 绑定；上报口径 cal-lin-ring-sa310（算法 3.1.0 / 固件 4.0.2，评分量表不同）",
    [
      lifecycle({
        envelopeId: "env-lin-ring-bind", messageId: "msg-lin-ring-bind", deviceId: DEV.LIN_RING,
        operation: "binding_changed", t: "2026-11-23T10:00:00.000Z", userId: USER.LIN,
        payload: { bindingId: "b-lin-ring", deviceId: DEV.LIN_RING, userId: USER.LIN, action: "bound", startAt: "2026-11-23T10:00:00.000Z", endAt: null, reason: "更换新戒指" },
      }),
      lifecycle({
        envelopeId: "env-lin-ring-profile-310", messageId: "msg-lin-ring-profile-310", deviceId: DEV.LIN_RING,
        operation: "device_profile", t: "2026-11-23T10:01:00.000Z", userId: USER.LIN,
        payload: { ...CAL.LIN_RING_310, effectiveAt: "2026-11-23T10:00:00.000Z" },
      }),
    ]);
  msg("lin-m-borrow-end", "2026-11-23T12:00:00.000Z", "借用结束，RingGo-Mini 解绑归还（其原主人王磊的绑定历史保留）",
    [lifecycle({
      envelopeId: "env-lin-borrow-end", messageId: "msg-lin-borrow-end", deviceId: DEV.LIN_BORROW,
      operation: "binding_changed", t: "2026-11-23T12:00:00.000Z", userId: USER.LIN,
      payload: { bindingId: "b-lin-borrow", deviceId: DEV.LIN_BORROW, userId: USER.LIN, action: "borrow_end", startAt: "2026-11-21T12:00:00.000Z", endAt: "2026-11-23T12:00:00.000Z", reason: "归还同事" },
    })]);
  msg("lin-g-ring-310", "2026-11-27T23:33:00.000Z", "RingAir-2 口径 v3.1 共 5 夜（11/24 佩戴覆盖率 71% 排除）→ 合格仅 4 夜，不足基线样本",
    batchEnvelopes([
      linSpec(R("2026-11-23", "23:38", 452, 86, { caliber: CAL.LIN_RING_310, route: "phone" })),
      linSpec(R("2026-11-24", "23:52", 421, 79, { caliber: CAL.LIN_RING_310, route: "phone", coverageRatio: 0.71, wearQualityHint: "low", gapEvents: [{ durationMin: 95, reason: "戒指松动且夜间充电" }] })),
      linSpec(R("2026-11-25", "23:29", 460, 88, { caliber: CAL.LIN_RING_310, route: "phone" })),
      linSpec(R("2026-11-26", "23:44", 447, 85, { caliber: CAL.LIN_RING_310, route: "phone" })),
      linSpec(R("2026-11-27", "23:33", 455, 87, { caliber: CAL.LIN_RING_310, route: "phone" })),
    ]));

  // 固件+算法口径升级
  msg("lin-m-caliber-320", "2026-11-28T12:00:00.000Z", "RingAir-2 固件升级 4.1.0 / 算法 3.2.0：评分口径重标定 → 新 caliber cal-lin-ring-sa320，v3.1 采集档将冻结",
    [lifecycle({
      envelopeId: "env-lin-caliber-320", messageId: "msg-lin-caliber-320", deviceId: DEV.LIN_RING,
      operation: "caliber_changed", t: "2026-11-28T12:00:00.000Z", userId: USER.LIN,
      payload: { ...CAL.LIN_RING_320, effectiveAt: "2026-11-28T12:00:00.000Z" },
    })]);
  msg("lin-g-ring-320-a", "2026-11-30T23:37:00.000Z", "新口径 v3.2 首批 3 夜（11/28–11/30）",
    batchEnvelopes([
      linSpec(R("2026-11-28", "23:41", 449, 84, { caliber: CAL.LIN_RING_320, route: "phone" })),
      linSpec(R("2026-11-29", "23:26", 458, 89, { caliber: CAL.LIN_RING_320, route: "phone" })),
      linSpec(R("2026-11-30", "23:37", 451, 86, { caliber: CAL.LIN_RING_320, route: "phone" })),
    ]));

  // 正式改约（新通勤）发生在 12/01 晚
  act("lin-a-amend-req", "2026-12-01T12:10:00.000Z", "林晚因公司搬迁、新通勤需 06:30 起床，提出【正式改约】：就寝目标提前到 22:50（不是一次性例外）",
    "amendment.request", {
      amendmentRequestId: ID.LIN_AMEND_REQ, planId: ID.LIN_PLAN_V1, userId: USER.LIN, actorId: USER.LIN,
      target: { bedtimeLocal: "22:50", bedtimeToleranceMin: 20, minSleepMin: 420, wakeLocal: "06:30" },
      periodStart: "2026-12-02", periodEnd: "2026-12-20",
      reason: "公司搬迁后通勤增加 40 分钟，需 06:30 起床；希望把就寝目标从 23:30 提前到 22:50",
      at: "2026-12-01T12:10:00.000Z",
    });
  act("lin-a-amend-propose", "2026-12-01T13:00:00.000Z", "顾问拟定改约版本 P1-v2（保留 v1 依据与执行记录），等待林晚确认",
    "amendment.propose", { requestId: ID.LIN_AMEND_REQ, actorId: USER.COACH, at: "2026-12-01T13:00:00.000Z" });
  act("lin-a-amend-confirm", "2026-12-01T13:20:00.000Z", "林晚确认改约 v2：12/02 起按 22:50 目标执行；v1 归档为 amended",
    "plan.confirm", { planId: ID.LIN_PLAN_V2, actorId: USER.LIN, at: "2026-12-01T13:20:00.000Z" });

  msg("lin-g-1201", "2026-12-01T23:20:00.000Z", "12/01 夜（v1 周期最后一夜）：23:30 入睡，恰好达成旧目标",
    batchEnvelopes([linSpec(R("2026-12-01", "23:30", 462, 90, { caliber: CAL.LIN_RING_320, route: "phone" }))]));
  msg("lin-g-1202", "2026-12-02T22:57:00.000Z", "改约 v2 第 1 夜（新口径 v3.2）：22:58 入睡、7h50m、评分 91，贴近 22:50 新目标",
    batchEnvelopes([linSpec(R("2026-12-02", "22:58", 470, 91, { caliber: CAL.LIN_RING_320, route: "phone" }))]));

  act("lin-a-recompute-all", NOW_ACT1, "复盘前重算林晚全部口径基线进度",
    "baseline.recompute_all", { userId: USER.LIN, at: NOW_ACT1 });
  act("lin-a-reconcile", NOW_ACT1, "口径对账：冻结被升级的 sa310 采集档与已归还借用口径档",
    "baseline.reconcile", { userId: USER.LIN, at: NOW_ACT1 });
  steps.push({
    kind: "action", id: "lin-a-confirm-too-early", t: "2026-12-03T15:41:00.000Z",
    label: "顾问试图把仅 5/7 的 v3.2 候选直接确认 → 服务按最小样本纪律拦截",
    action: "baseline.confirm",
    args: { baselineId: ID.LIN_BASELINE_RING_320, actorId: USER.COACH, at: "2026-12-03T15:41:00.000Z" },
    expectError: "BASELINE_NOT_READY",
  });
  review("lin-rv-act1", NOW_ACT1, "linAct1", "林晚 · 截至 12/03 深夜的阶段复盘", [
    `n:${USER.LIN}:2026-10-19`, `n:${USER.LIN}:2026-11-03`, `n:${USER.LIN}:2026-11-17`,
    `n:${USER.LIN}:2026-11-20`, `n:${USER.LIN}:2026-11-21`, `n:${USER.LIN}:2026-11-24`,
    `n:${USER.LIN}:2026-11-28`, `n:${USER.LIN}:2026-12-02`,
  ]);

  return steps;
}

// ---------- 陈默：第一幕时间线 ----------

function buildChenNormalSpecs() {
  const rng = mulberry32(20261116);
  const specs = [];
  let d = "2026-10-08";
  while (d <= "2026-11-15") {
    const axis = 1396 + Math.round((rng() - 0.5) * 24) + (rng() < 0.12 ? 22 : 0);
    const bedtime = minutesToHM(axis);
    const durationMin = 430 + Math.round(rng() * 55);
    const score = clamp(Math.round(80 + ((durationMin - 430) / 55) * 7 + (rng() - 0.5) * 6), 72, 92);
    const opts = {};
    if (d === "2026-10-17") Object.assign(opts, { coverageRatio: 0.68, wearQualityHint: "low", score: 70, gapEvents: [{ durationMin: 140, reason: "手表佩戴过松" }] });
    if (d === "2026-11-02") Object.assign(opts, { coverageRatio: 0.8, wearQualityHint: "low", score: 74 });
    if (d === "2026-10-26") opts.duplicate = true;
    if (d === "2026-10-25") opts.receivedAt = "2026-10-28T02:15:00.000Z";
    const route = d < "2026-11-01" ? "device" : "phone";
    specs.push({
      tag: `chen-w-${d.slice(5).replace("-", "")}`,
      userId: USER.CHEN,
      deviceId: DEV.CHEN_WATCH,
      phoneDeviceId: DEV.CHEN_PHONE,
      reportedBy: USER.CHEN,
      caliber: CAL.CHEN_WATCH,
      bedDate: d, bedtime, durationMin, score: opts.score ?? score,
      tzId: "Asia/Shanghai", sessionKind: "nocturnal", route,
      coverageRatio: opts.coverageRatio ?? 0.96 + rng() * 0.03,
      gapEvents: opts.gapEvents ?? [],
      wearQualityHint: opts.wearQualityHint ?? "high",
      duplicate: opts.duplicate ?? false,
      receivedAt: opts.receivedAt ?? null,
    });
    d = (() => { const [y, m, day] = d.split("-").map(Number); return new Date(Date.UTC(y, m - 1, day + 1)).toISOString().slice(0, 10); })();
  }
  return specs;
}

export function buildChenAct1Steps() {
  const steps = [];
  const msg = (id, t, label, envelopes) => steps.push({ kind: "messages", id, t, label, envelopes });
  const act = (id, t, label, action, args) => steps.push({ kind: "action", id, t, label, action, args });
  const review = (id, t, key, title, spotlights) =>
    steps.push({ kind: "review", id, t, key, userId: USER.CHEN, title, spotlights });

  const normal = buildChenNormalSpecs();
  // 拆成两组：10 月（含补传/重试/低佩戴）与 11/01–11/15
  const oct = normal.filter((s) => s.bedDate < "2026-11-01");
  const nov = normal.filter((s) => s.bedDate >= "2026-11-01");
  msg("chen-g-oct", "2026-10-31T23:59:00.000Z", `陈默 WatchFit-S2 基线期 10/08–10/31：${oct.length} 夜（含 2 夜低佩戴、10/26 重试、10/25 补传）`, batchEnvelopes(oct));
  msg("chen-g-nov-base", "2026-11-15T23:59:00.000Z", `陈默基线期 11/01–11/15：${nov.length} 夜（手机汇总）`, batchEnvelopes(nov));

  act("chen-a-recompute-bl", "2026-11-16T00:30:00.000Z", "系统重算陈默 WatchFit 口径候选基线（37 个合格夜）",
    "baseline.recompute", { userId: USER.CHEN, caliberId: CAL.CHEN_WATCH.caliberId, at: "2026-11-16T00:30:00.000Z" });
  act("chen-a-confirm-bl", "2026-11-16T02:00:00.000Z", "顾问确认陈默基线 BL-陈默-WatchFit（10/08–11/15）",
    "baseline.confirm", { baselineId: ID.CHEN_BASELINE, actorId: USER.COACH, at: "2026-11-16T02:00:00.000Z" });
  act("chen-a-propose-p1", "2026-11-16T02:10:00.000Z", "顾问提议 P-陈默：非班次日 23:00±25 入睡、≥7h，周期 11/17–12/14",
    "plan.propose", {
      at: "2026-11-16T02:10:00.000Z",
      input: {
        familyId: ID.CHEN_FAMILY, planId: ID.CHEN_PLAN_V1, userId: USER.CHEN, coachId: USER.COACH,
        title: "班次间隙的规律睡眠",
        target: { bedtimeLocal: "23:00", bedtimeToleranceMin: 25, minSleepMin: 420, wakeLocal: "07:00" },
        periodStart: "2026-11-17", periodEnd: "2026-12-14",
        baselineId: ID.CHEN_BASELINE,
      },
    });
  act("chen-a-ack-bl", "2026-11-16T12:30:00.000Z", "陈默知悉基线",
    "baseline.acknowledge", { baselineId: ID.CHEN_BASELINE, actorId: USER.CHEN, at: "2026-11-16T12:30:00.000Z" });
  act("chen-a-confirm-p1", "2026-11-16T12:40:00.000Z", "陈默确认计划",
    "plan.confirm", { planId: ID.CHEN_PLAN_V1, actorId: USER.CHEN, at: "2026-11-16T12:40:00.000Z" });

  // 计划执行的 8 个正常夜（11/17–11/24），依从良好
  const planRows = [
    R("2026-11-17", "23:18", 446, 82), R("2026-11-18", "23:05", 452, 85),
    R("2026-11-19", "22:58", 448, 84), R("2026-11-20", "23:12", 441, 81),
    R("2026-11-21", "22:55", 460, 88), R("2026-11-22", "23:02", 455, 86),
    R("2026-11-23", "22:48", 468, 90), R("2026-11-24", "23:08", 451, 87),
  ];
  msg("chen-g-plan8", "2026-11-24T23:08:00.000Z", "P-陈默执行首周 8 个正常夜：就寝集中在 22:48–23:18，全部达标",
    batchEnvelopes(planRows.map((r) => ({
      tag: `chen-p-${r.bedDate.slice(5).replace("-", "")}`, userId: USER.CHEN, deviceId: DEV.CHEN_WATCH,
      phoneDeviceId: DEV.CHEN_PHONE, reportedBy: USER.CHEN, caliber: CAL.CHEN_WATCH,
      bedDate: r.bedDate, bedtime: r.bedtime, durationMin: r.durationMin, score: r.score,
      tzId: "Asia/Shanghai", sessionKind: "nocturnal", route: "phone", coverageRatio: 0.97,
    }))));

  // 轮班阶段预告标记（11/24 晚）
  msg("chen-m-phase-shift", "2026-11-24T13:00:00.000Z", "陈默标记轮班阶段：夜班轮转 11/25–12/05（22:00–06:00，睡眠改为白天）",
    [lifecycle({
      envelopeId: "env-chen-phase-shift", messageId: "msg-chen-phase-shift", deviceId: DEV.CHEN_PHONE,
      operation: "life_stage_marked", t: "2026-11-24T13:00:00.000Z", userId: USER.CHEN,
      payload: { phaseId: ID.PHASE_CHEN_SHIFT, userId: USER.CHEN, kind: "shift", startDate: "2026-11-25", endDate: "2026-12-05", label: "夜班轮转", note: "22:00-06:00 夜班，下班后白天睡眠；排班已知", markedAt: "2026-11-24T13:00:00.000Z" },
    })]);

  // 11/25 中点复盘：8 个同口径夜 → 积极信号 → 继续
  review("chen-rv-mid", "2026-11-25T01:00:00.000Z", "chenMid", "陈默 · 计划首周复盘（支持继续）", [
    `n:${USER.CHEN}:2026-11-23`, `n:${USER.CHEN}:2026-11-24`,
  ]);

  // 轮班白天睡眠前两夜
  msg("chen-g-shift-1", "2026-11-27T05:30:00.000Z", "轮班开始：11/26、11/27 白天睡眠（碎片化、时长偏短，真实记录保留）",
    batchEnvelopes([
      { tag: "chen-s-1126", userId: USER.CHEN, deviceId: DEV.CHEN_WATCH, phoneDeviceId: DEV.CHEN_PHONE, reportedBy: USER.CHEN, caliber: CAL.CHEN_WATCH, bedDate: "2026-11-26", bedtime: "07:20", durationMin: 360, score: 68, tzId: "Asia/Shanghai", sessionKind: "daytime", route: "phone", coverageRatio: 0.92, restingHr: 68 },
      { tag: "chen-s-1127", userId: USER.CHEN, deviceId: DEV.CHEN_WATCH, phoneDeviceId: DEV.CHEN_PHONE, reportedBy: USER.CHEN, caliber: CAL.CHEN_WATCH, bedDate: "2026-11-27", bedtime: "08:05", durationMin: 330, score: 64, tzId: "Asia/Shanghai", sessionKind: "daytime", route: "phone", coverageRatio: 0.9, restingHr: 70 },
    ]));

  act("chen-a-pause", "2026-11-26T06:00:00.000Z", "顾问依据轮班阶段暂停 P-陈默的夜间就寝考核（基线与依据不变，阶段结束可恢复）",
    "plan.pause", { planId: ID.CHEN_PLAN_V1, actorId: USER.COACH, reason: "进入夜班轮转阶段，原 23:00 夜间就寝目标不适用；白天睡眠另行观察，计划暂停考核", at: "2026-11-26T06:00:00.000Z" });

  // 生病阶段
  msg("chen-m-phase-illness", "2026-11-28T00:30:00.000Z", "陈默标记生病阶段：感冒发烧 11/28–11/30（与轮班重叠，标签并存）",
    [lifecycle({
      envelopeId: "env-chen-phase-illness", messageId: "msg-chen-phase-illness", deviceId: DEV.CHEN_PHONE,
      operation: "life_stage_marked", t: "2026-11-28T00:30:00.000Z", userId: USER.CHEN,
      payload: { phaseId: ID.PHASE_CHEN_ILLNESS, userId: USER.CHEN, kind: "illness", startDate: "2026-11-28", endDate: "2026-11-30", label: "感冒发烧", note: "体温 38.5℃，请假在家，睡眠增多、静息心率升高", markedAt: "2026-11-28T00:30:00.000Z" },
    })]);

  msg("chen-g-illness", "2026-11-30T13:30:00.000Z", "生病 3 个白天长睡夜（评分低、心率高）：阶段解释，不删除、不入基线",
    batchEnvelopes([
      { tag: "chen-i-1128", userId: USER.CHEN, deviceId: DEV.CHEN_WATCH, phoneDeviceId: DEV.CHEN_PHONE, reportedBy: USER.CHEN, caliber: CAL.CHEN_WATCH, bedDate: "2026-11-28", bedtime: "12:40", durationMin: 520, score: 58, tzId: "Asia/Shanghai", sessionKind: "daytime", route: "phone", coverageRatio: 0.95, restingHr: 78 },
      { tag: "chen-i-1129", userId: USER.CHEN, deviceId: DEV.CHEN_WATCH, phoneDeviceId: DEV.CHEN_PHONE, reportedBy: USER.CHEN, caliber: CAL.CHEN_WATCH, bedDate: "2026-11-29", bedtime: "11:50", durationMin: 500, score: 61, tzId: "Asia/Shanghai", sessionKind: "daytime", route: "phone", coverageRatio: 0.94, restingHr: 76 },
      { tag: "chen-i-1130", userId: USER.CHEN, deviceId: DEV.CHEN_WATCH, phoneDeviceId: DEV.CHEN_PHONE, reportedBy: USER.CHEN, caliber: CAL.CHEN_WATCH, bedDate: "2026-11-30", bedtime: "13:10", durationMin: 480, score: 66, tzId: "Asia/Shanghai", sessionKind: "daytime", route: "phone", coverageRatio: 0.93, restingHr: 74 },
    ]));

  msg("chen-g-shift-2", "2026-12-03T14:05:00.000Z", "病后恢复轮班 12/01–12/03 三个白天睡眠夜（指标回升）",
    batchEnvelopes([
      { tag: "chen-s-1201", userId: USER.CHEN, deviceId: DEV.CHEN_WATCH, phoneDeviceId: DEV.CHEN_PHONE, reportedBy: USER.CHEN, caliber: CAL.CHEN_WATCH, bedDate: "2026-12-01", bedtime: "07:40", durationMin: 380, score: 72, tzId: "Asia/Shanghai", sessionKind: "daytime", route: "phone", coverageRatio: 0.92, restingHr: 66 },
      { tag: "chen-s-1202", userId: USER.CHEN, deviceId: DEV.CHEN_WATCH, phoneDeviceId: DEV.CHEN_PHONE, reportedBy: USER.CHEN, caliber: CAL.CHEN_WATCH, bedDate: "2026-12-02", bedtime: "08:15", durationMin: 395, score: 74, tzId: "Asia/Shanghai", sessionKind: "daytime", route: "phone", coverageRatio: 0.91, restingHr: 65 },
      { tag: "chen-s-1203", userId: USER.CHEN, deviceId: DEV.CHEN_WATCH, phoneDeviceId: DEV.CHEN_PHONE, reportedBy: USER.CHEN, caliber: CAL.CHEN_WATCH, bedDate: "2026-12-03", bedtime: "07:50", durationMin: 370, score: 71, tzId: "Asia/Shanghai", sessionKind: "daytime", route: "phone", coverageRatio: 0.92, restingHr: 66 },
    ]));

  act("chen-a-recompute-all", NOW_ACT1, "复盘前重算陈默基线进度（正式基线保持快照）",
    "baseline.recompute_all", { userId: USER.CHEN, at: NOW_ACT1 });
  review("chen-rv-act1", NOW_ACT1, "chenAct1", "陈默 · 截至 12/03 的阶段复盘（计划暂停中）", [
    `n:${USER.CHEN}:2026-11-23`, `n:${USER.CHEN}:2026-11-26`, `n:${USER.CHEN}:2026-11-28`, `n:${USER.CHEN}:2026-12-03`,
  ]);

  return steps;
}

// ---------- 第二幕：推进到 12/07，新数据触发基线确认与计划恢复 ----------

export function buildLinAct2Steps() {
  const steps = [];
  const msg = (id, t, label, envelopes) => steps.push({ kind: "messages", id, t, label, envelopes });
  const act = (id, t, label, action, args) => steps.push({ kind: "action", id, t, label, action, args });
  const review = (id, t, key, title, spotlights) =>
    steps.push({ kind: "review", id, t, key, userId: USER.LIN, title, spotlights });

  msg("lin2-g-extra", "2026-12-06T23:00:00.000Z", "推进三天：v3.2 再增 3 个高质量夜（12/03、12/04、12/05）→ 该口径合格夜达 8 个",
    batchEnvelopes([
      linSpec(R("2026-12-03", "22:52", 468, 92, { caliber: CAL.LIN_RING_320, route: "phone" })),
      linSpec(R("2026-12-04", "23:04", 461, 88, { caliber: CAL.LIN_RING_320, route: "phone" })),
      linSpec(R("2026-12-05", "22:47", 475, 93, { caliber: CAL.LIN_RING_320, route: "phone" })),
    ]));

  act("lin2-a-recompute", "2026-12-07T01:00:00.000Z", "重算 v3.2 候选基线：8 夜 ≥ 7，状态 candidate",
    "baseline.recompute", { userId: USER.LIN, caliberId: CAL.LIN_RING_320.caliberId, at: "2026-12-07T01:00:00.000Z" });
  // 反向证明守卫：样本不足时不能确认（用已冻结的 sa310 与一个假想不足场景不必；这里直接确认 v32）
  act("lin2-a-confirm-bl2", "2026-12-07T01:10:00.000Z", "顾问确认新基线 BL-林晚-Ring-v3.2（覆盖 11/28–12/05 的 8 夜）——不延长旧手环基线",
    "baseline.confirm", { baselineId: ID.LIN_BASELINE_RING_320, actorId: USER.COACH, at: "2026-12-07T01:10:00.000Z" });
  act("lin2-a-ack-bl2", "2026-12-07T01:20:00.000Z", "林晚知悉新基线覆盖范围",
    "baseline.acknowledge", { baselineId: ID.LIN_BASELINE_RING_320, actorId: USER.LIN, at: "2026-12-07T01:20:00.000Z" });
  review("lin2-rv", NOW_ACT2, "linAct2", "林晚 · 12/07 复盘：新基线成立与改约 v2 早期信号", [
    `n:${USER.LIN}:2026-12-03`, `n:${USER.LIN}:2026-12-05`, `n:${USER.LIN}:2026-12-02`,
  ]);
  return steps;
}

export function buildChenAct2Steps() {
  const steps = [];
  const msg = (id, t, label, envelopes) => steps.push({ kind: "messages", id, t, label, envelopes });
  const act = (id, t, label, action, args) => steps.push({ kind: "action", id, t, label, action, args });
  const review = (id, t, key, title, spotlights) =>
    steps.push({ kind: "review", id, t, key, userId: USER.CHEN, title, spotlights });

  msg("chen2-g-shift-end", "2026-12-05T14:10:00.000Z", "轮班最后两个白天睡眠夜（12/04、12/05）",
    batchEnvelopes([
      { tag: "chen-s-1204", userId: USER.CHEN, deviceId: DEV.CHEN_WATCH, phoneDeviceId: DEV.CHEN_PHONE, reportedBy: USER.CHEN, caliber: CAL.CHEN_WATCH, bedDate: "2026-12-04", bedtime: "08:00", durationMin: 385, score: 73, tzId: "Asia/Shanghai", sessionKind: "daytime", route: "phone", coverageRatio: 0.92, restingHr: 65 },
      { tag: "chen-s-1205", userId: USER.CHEN, deviceId: DEV.CHEN_WATCH, phoneDeviceId: DEV.CHEN_PHONE, reportedBy: USER.CHEN, caliber: CAL.CHEN_WATCH, bedDate: "2026-12-05", bedtime: "07:35", durationMin: 390, score: 75, tzId: "Asia/Shanghai", sessionKind: "daytime", route: "phone", coverageRatio: 0.93, restingHr: 64 },
    ]));
  msg("chen2-g-normal-1206", "2026-12-06T22:42:00.000Z", "轮班结束后第一个正常夜间睡眠（12/06 夜）：22:56 入睡、7h45m、评分 88，符合恢复目标",
    batchEnvelopes([
      { tag: "chen-n-1206", userId: USER.CHEN, deviceId: DEV.CHEN_WATCH, phoneDeviceId: DEV.CHEN_PHONE, reportedBy: USER.CHEN, caliber: CAL.CHEN_WATCH, bedDate: "2026-12-06", bedtime: "22:56", durationMin: 465, score: 88, tzId: "Asia/Shanghai", sessionKind: "nocturnal", route: "phone", coverageRatio: 0.98, restingHr: 60 },
    ]));
  act("chen2-a-resume", "2026-12-07T01:25:00.000Z", "轮班/生病阶段结束且设备口径未变：顾问恢复 P-陈默（原基线继续有效，无需重建）",
    "plan.resume", { planId: ID.CHEN_PLAN_V1, actorId: USER.COACH, at: "2026-12-07T01:25:00.000Z" });
  review("chen2-rv", NOW_ACT2, "chenAct2", "陈默 · 12/07 复盘：计划恢复与首个正常夜", [
    `n:${USER.CHEN}:2026-12-05`, `n:${USER.CHEN}:2026-12-06`,
  ]);
  return steps;
}
