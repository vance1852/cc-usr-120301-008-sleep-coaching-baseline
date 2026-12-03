// 本地消息工厂：按消息契约构造设备直报、手机汇总、佩戴/活动/时区/阶段等信封。
// 所有时间戳由“归属夜 + 当地钟点 + IANA 时区”推导，保证跨本地日期与时区的一致性。

import {
  localToInstant,
  instantToLocal,
  addDaysDate,
  hmToMinutes,
} from "../core/time.mjs";
import { mulberry32 } from "../core/util.mjs";

let envelopeSeq = 0;
export function nextEnvelopeId(prefix = "env") {
  envelopeSeq += 1;
  return `${prefix}-${String(envelopeSeq).padStart(5, "0")}`;
}

/** 构造一个信封（字段与 docs/message-contract.md 一致）。 */
export function makeEnvelope(e) {
  return {
    envelopeId: e.envelopeId ?? nextEnvelopeId(`env-${e.messageId ?? "x"}`),
    messageId: e.messageId,
    deviceId: e.deviceId,
    deviceEpoch: e.deviceEpoch ?? null,
    reportedBy: e.reportedBy ?? e.deviceId,
    operation: e.operation,
    sequence: e.sequence ?? null,
    observedAt: e.observedAt,
    receivedAt: e.receivedAt ?? e.observedAt,
    payload: e.payload ?? {},
  };
}

function hashRng(tag) {
  let h = 2166136261;
  for (let i = 0; i < tag.length; i += 1) {
    h ^= tag.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return mulberry32(h >>> 0);
}

function defaultHr(tag, base = 60, spread = 4) {
  const r = hashRng(tag);
  return Math.round(base + (r() - 0.5) * 2 * spread);
}

/**
 * 构造一个睡眠夜的全部线消息：wear_quality + activity_daily +
 * night_summary（设备直报）或 phone_night_report（手机先汇总），可选重试与双路由。
 *
 * spec 关键字段：
 *  tag 唯一短标签；userId；nightId；bedDate 归属夜(YYYY-MM-DD)；
 *  bedtime 入睡当地钟点(HH:MM，可跨午夜)；durationMin；score；
 *  tzId；sessionKind 'nocturnal'|'daytime'；deviceId；phoneDeviceId；caliber；
 *  route 'device'|'phone'|'dual'；coverageRatio；wearQualityHint；
 *  observedAt/receivedAt（补传时显式给出）；duplicate 是否追加同 messageId 重投。
 */
export function buildNightMessages(spec) {
  const {
    tag,
    userId,
    nightId = `n:${userId}:${spec.bedDate}`,
    bedDate,
    bedtime,
    durationMin,
    score,
    tzId = "Asia/Shanghai",
    sessionKind = "nocturnal",
    deviceId,
    phoneDeviceId = null,
    caliber,
    route = "device",
    coverageRatio = 0.97,
    gapEvents = [],
    wearQualityHint = "high",
    restingHr = defaultHr(`${tag}-hr`, sessionKind === "daytime" ? 70 : 60, sessionKind === "daytime" ? 8 : 4),
    avgHr = null,
    steps = null,
    activeMin = null,
    observedAt: observedAtOverride = null,
    receivedAt: receivedAtOverride = null,
    deliveryDelayMs = 45_000,
    duplicate = false,
    contractVersion = "v2",
    reportedBy = userId,
    deviceEpoch = null,
  } = spec;

  //  nocturnal 的凌晨钟点（<12:00）实际发生在归属日的次日凌晨。
  const bedMins = hmToMinutes(bedtime);
  const startLocalDate = sessionKind === "daytime"
    ? bedDate
    : bedMins < 12 * 60 ? addDaysDate(bedDate, 1) : bedDate;

  const startIso = localToInstant(startLocalDate, bedtime, tzId).toISOString();
  const endIso = new Date(Date.parse(startIso) + durationMin * 60_000).toISOString();
  const wake = instantToLocal(endIso, tzId).hm;
  const tzOffsetMin = instantToLocal(startIso, tzId).offsetMin;

  const summaryObservedAt = observedAtOverride ?? new Date(Date.parse(endIso) + 8 * 60_000).toISOString();
  const summaryReceivedAt = receivedAtOverride ?? new Date(Date.parse(summaryObservedAt) + deliveryDelayMs).toISOString();
  const wearObservedAt = new Date(Date.parse(endIso) + 2 * 60_000).toISOString();
  const wearReceivedAt = new Date(Date.parse(summaryReceivedAt) - 3_000).toISOString();
  const actObservedAt = new Date(Date.parse(endIso) + 1 * 60_000).toISOString();
  const actReceivedAt = new Date(Date.parse(summaryReceivedAt) - 1_000).toISOString();

  const rng = hashRng(`${tag}-phys`);
  const stages = spec.stages ?? {
    deepMin: Math.round(durationMin * (0.16 + rng() * 0.05)),
    remMin: Math.round(durationMin * (0.2 + rng() * 0.05)),
    lightMin: Math.round(durationMin * (0.55 + rng() * 0.06)),
    awakeMin: Math.round(8 + rng() * 18),
  };
  const phys = {
    restingHr,
    avgHr: avgHr ?? restingHr + Math.round(4 + rng() * 5),
    hrvRmssd: spec.hrvRmssd ?? Math.round(38 + rng() * 18),
    steps: steps ?? Math.round(4200 + rng() * 6500),
    activeMin: activeMin ?? Math.round(35 + rng() * 70),
  };

  const basePayload = {
    schema: "sleep-night/v1",
    nightId,
    bedDate,
    sleepStartLocalDate: startLocalDate,
    bedtime,
    wake,
    sessionKind,
    tzId,
    tzOffsetMin,
    sleepStartAt: startIso,
    sleepEndAt: endIso,
    durationMin,
    score,
    stages,
    ...phys,
    wear: { coverageRatio, windowMin: durationMin + 30, wornMin: Math.round((durationMin + 30) * coverageRatio), gapEvents, qualityHint: wearQualityHint },
    caliber,
    contractVersion,
  };

  const envelopes = [];

  envelopes.push(makeEnvelope({
    envelopeId: `env-${tag}-wear`,
    messageId: `msg-${tag}-wear`,
    deviceId,
    deviceEpoch,
    reportedBy,
    operation: "wear_quality",
    observedAt: wearObservedAt,
    receivedAt: wearReceivedAt,
    payload: {
      nightId,
      coverageRatio,
      windowMin: durationMin + 30,
      wornMin: Math.round((durationMin + 30) * coverageRatio),
      missingMin: Math.round((durationMin + 30) * (1 - coverageRatio)),
      gapEvents,
      qualityHint: wearQualityHint,
      contractVersion,
    },
  }));

  envelopes.push(makeEnvelope({
    envelopeId: `env-${tag}-act`,
    messageId: `msg-${tag}-act`,
    deviceId: phoneDeviceId ?? deviceId,
    deviceEpoch,
    reportedBy,
    operation: "activity_daily",
    observedAt: actObservedAt,
    receivedAt: actReceivedAt,
    payload: {
      date: bedDate,
      tzId,
      steps: phys.steps,
      activeMin: phys.activeMin,
      calories: Math.round(1800 + rng() * 500),
      contractVersion,
    },
  }));

  const summaryEnvelope = makeEnvelope({
    envelopeId: `env-${tag}-sum`,
    messageId: `msg-${tag}-sum`,
    deviceId,
    deviceEpoch,
    reportedBy,
    operation: "night_summary",
    observedAt: summaryObservedAt,
    receivedAt: summaryReceivedAt,
    payload: { ...basePayload, route: "device" },
  });

  if (route === "device") {
    envelopes.push(summaryEnvelope);
  } else if (route === "phone") {
    envelopes.push(makeEnvelope({
      envelopeId: `env-${tag}-phone`,
      messageId: `msg-${tag}-phone`,
      deviceId: phoneDeviceId ?? deviceId,
      deviceEpoch,
      reportedBy,
      operation: "phone_night_report",
      observedAt: summaryObservedAt,
      receivedAt: new Date(Date.parse(summaryReceivedAt) + 2000).toISOString(),
      payload: {
        ...basePayload,
        route: "phone_aggregated",
        relayedDeviceId: deviceId,
        aggregatedFrom: ["device:night_summary", "device:hr_trace", "device:wear_status"],
      },
    }));
  } else {
    // dual：设备先报，手机随后用原始流汇总并覆盖为权威路由。
    envelopes.push(summaryEnvelope);
    envelopes.push(makeEnvelope({
      envelopeId: `env-${tag}-phone`,
      messageId: `msg-${tag}-phone`,
      deviceId: phoneDeviceId ?? deviceId,
      deviceEpoch,
      reportedBy,
      operation: "phone_night_report",
      observedAt: summaryObservedAt,
      receivedAt: new Date(Date.parse(summaryReceivedAt) + 180_000).toISOString(),
      payload: {
        ...basePayload,
        route: "phone_aggregated",
        relayedDeviceId: deviceId,
        aggregatedFrom: ["device:night_summary", "device:hr_trace", "device:wear_status"],
      },
    }));
  }

  if (duplicate) {
    // 传输重试：同一 messageId、同一内容指纹，仅 envelopeId/receivedAt 不同。
    envelopes.push(makeEnvelope({
      envelopeId: `env-${tag}-sum-retry`,
      messageId: `msg-${tag}-sum`,
      deviceId,
      deviceEpoch,
      reportedBy,
      operation: "night_summary",
      observedAt: summaryObservedAt,
      receivedAt: new Date(Date.parse(summaryReceivedAt) + 120_000).toISOString(),
      payload: { ...basePayload, route: "device" },
    }));
  }

  return envelopes;
}

export function lifecycleEnvelope(spec) {
  return makeEnvelope({
    envelopeId: spec.envelopeId,
    messageId: spec.messageId,
    deviceId: spec.deviceId,
    deviceEpoch: spec.deviceEpoch ?? null,
    reportedBy: spec.reportedBy ?? spec.userId,
    operation: spec.operation,
    observedAt: spec.observedAt,
    receivedAt: spec.receivedAt ?? spec.observedAt,
    payload: spec.payload,
  });
}
