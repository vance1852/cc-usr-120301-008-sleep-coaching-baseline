// 语义摄取：把通过 Inbox 去重后的信封转换为领域事实。
// 富消息使用 payload.schema = "sleep-night/v1" 等；
// 对 fixtures/scenario.json 这类只有 syntheticValue 的契约骨架信封，
// 只做信封级接收留痕，不伪造健康事实。

import { evaluateWear } from "../domain/comparability.mjs";
import { localToInstant, instantToLocal, deriveBedDate, hmToMinutes } from "../core/time.mjs";
import { DomainError } from "../domain/constants.mjs";

export class IngestService {
  constructor(store, { phases } = {}) {
    this.store = store;
    this.phases = phases ?? null;
    /** nightId -> 最新 wear_quality 报告 */
    this.wearByNight = new Map();
  }

  /**
   * 解析信封归属用户：显式 payload.userId → 设备在观察时刻的有效绑定
   * → 手机汇总消息的 relayedDeviceId 绑定 → reportedBy 成员角色。
   */
  resolveUserId(envelope, payload = envelope.payload ?? {}) {
    return resolveEnvelopeUserId(this.store, envelope, payload);
  }

  /** 装载角色/设备主数据（场景种子）。 */
  seedMasterData(data = {}) {
    for (const actor of data.actors ?? []) {
      this.store.actors.set(actor.actorId, { ...actor });
    }
    for (const device of data.devices ?? []) {
      const existing = this.store.devices.get(device.deviceId) ?? {};
      this.store.devices.set(device.deviceId, { ...existing, ...device });
    }
    for (const binding of data.bindings ?? []) {
      this.#upsertBinding(binding);
    }
    for (const caliber of data.calibers ?? []) {
      this.store.calibers.set(caliber.caliberId, { ...caliber });
    }
  }

  handle(envelope) {
    const { operation, payload } = envelope;

    // 契约骨架合成消息：不产生业务事实。
    if (payload && payload.syntheticValue !== undefined && !payload.schema) {
      this.store.recordEvent("ingest.contract_synthetic", {
        envelopeId: envelope.envelopeId, messageId: envelope.messageId, operation,
        note: "合成契约信封：仅完成接收/去重，未映射为健康事实",
      });
      return { handled: "contract_synthetic" };
    }

    try {
      switch (operation) {
        case "device_registered":
        case "device_profile":
        case "caliber_changed":
          return this.#handleProfile(envelope);
        case "binding_changed":
          return this.#handleBinding(envelope);
        case "timezone_changed":
          return this.#handleTimezone(envelope);
        case "life_stage_marked":
          return this.#handleLifeStage(envelope);
        case "wear_quality":
          return this.#handleWearQuality(envelope);
        case "activity_daily":
          return this.#handleActivity(envelope);
        case "night_summary":
        case "phone_night_report":
          return this.#handleNight(envelope);
        case "plan_confirmed":
        case "plan_proposed":
        case "exception_marked":
          // 业务办理以服务 API 为准；线上收到的同名回执只留痕。
          this.store.recordEvent("ingest.business_receipt", {
            envelopeId: envelope.envelopeId, operation, messageId: envelope.messageId,
          });
          return { handled: "business_receipt" };
        default:
          this.store.recordEvent("ingest.unknown_operation", {
            envelopeId: envelope.envelopeId, operation, messageId: envelope.messageId,
          });
          return { handled: "unknown", operation };
      }
    } catch (err) {
      if (err instanceof DomainError) {
        this.store.unresolved.push({ kind: "domain_error", envelopeId: envelope.envelopeId, code: err.code, message: err.message });
        this.store.recordEvent("ingest.domain_error", {
          envelopeId: envelope.envelopeId, code: err.code, message: err.message,
        });
        return { handled: "error", code: err.code, message: err.message };
      }
      throw err;
    }
  }

  #resolveUserId(envelope, payload = {}) {
    return resolveEnvelopeUserId(this.store, envelope, payload);
  }

  #handleProfile(envelope) {
    const p = envelope.payload;
    const deviceId = p.deviceId ?? envelope.deviceId;
    const device = this.store.devices.get(deviceId) ?? { deviceId, kind: p.kind ?? "unknown" };
    Object.assign(device, {
      model: p.deviceModel ?? device.model,
      kind: p.kind ?? device.kind,
      firmwareVersion: p.firmwareVersion ?? device.firmwareVersion,
      algoId: p.algoId ?? device.algoId,
      algoVersion: p.algoVersion ?? device.algoVersion,
      currentCaliberId: p.caliberId ?? device.currentCaliberId,
      registeredAt: device.registeredAt ?? envelope.observedAt,
    });
    this.store.devices.set(deviceId, device);

    if (p.caliberId) {
      const caliber = {
        caliberId: p.caliberId,
        deviceId,
        userId: p.userId ?? this.#resolveUserId(envelope, p),
        deviceModel: p.deviceModel ?? device.model,
        firmwareVersion: p.firmwareVersion ?? device.firmwareVersion,
        algoId: p.algoId ?? device.algoId,
        algoVersion: p.algoVersion ?? device.algoVersion,
        scoreScale: p.scoreScale ?? "sleep-score-100",
        introducedAt: p.effectiveAt ?? envelope.observedAt,
        changeNote: p.changeNote ?? null,
      };
      this.store.calibers.set(caliber.caliberId, caliber);
      device.currentCaliberId = caliber.caliberId;
    }
    this.store.recordEvent("ingest.profile", {
      at: envelope.receivedAt, envelopeId: envelope.envelopeId, deviceId,
      caliberId: p.caliberId ?? null, operation: envelope.operation,
    });
    return { handled: "profile", deviceId, caliberId: p.caliberId ?? null };
  }

  #upsertBinding(b) {
    const idx = this.store.bindings.findIndex((x) => x.bindingId === b.bindingId);
    if (idx >= 0) this.store.bindings[idx] = { ...this.store.bindings[idx], ...b };
    else this.store.bindings.push({ ...b });
  }

  #handleBinding(envelope) {
    const p = envelope.payload;
    const binding = {
      bindingId: p.bindingId ?? `b:${p.userId}:${p.deviceId}`,
      deviceId: p.deviceId ?? envelope.deviceId,
      userId: p.userId ?? this.#resolveUserId(envelope, p),
      startAt: p.startAt ?? envelope.observedAt,
      endAt: p.endAt ?? null,
      reason: p.reason ?? p.action ?? null,
      source: p.source ?? "message",
    };
    this.#upsertBinding(binding);
    this.store.recordEvent("ingest.binding", {
      at: envelope.receivedAt, envelopeId: envelope.envelopeId, ...binding,
    });
    return { handled: "binding", binding };
  }

  #handleTimezone(envelope) {
    const p = envelope.payload;
    const userId = p.userId ?? this.#resolveUserId(envelope, p);
    const change = {
      messageId: envelope.messageId,
      envelopeId: envelope.envelopeId,
      deviceId: envelope.deviceId,
      userId,
      at: envelope.observedAt,
      receivedAt: envelope.receivedAt,
      fromTzId: p.previousTzId ?? null,
      toTzId: p.tzId ?? p.toTzId ?? null,
      note: p.note ?? null,
    };
    this.store.tzChanges.push(change);
    this.store.recordEvent("ingest.timezone", { at: envelope.observedAt, ...change });
    return { handled: "timezone", change };
  }

  #handleLifeStage(envelope) {
    const p = envelope.payload;
    if (!this.phases) return { handled: "phase_skipped" };
    const actorId = envelope.reportedBy ?? p.actorId ?? p.userId;
    const { phase, created } = this.phases.mark({
      phaseId: p.phaseId,
      userId: p.userId ?? this.#resolveUserId(envelope, p),
      kind: p.kind,
      startDate: p.startDate,
      endDate: p.endDate,
      tzId: p.tzId ?? null,
      label: p.label ?? null,
      note: p.note ?? null,
      actorId,
      at: p.markedAt ?? envelope.observedAt,
      sourceMessageId: envelope.messageId,
    });
    return { handled: "life_stage", phaseId: phase.phaseId, created };
  }

  #handleWearQuality(envelope) {
    const p = envelope.payload;
    const report = {
      messageId: envelope.messageId,
      envelopeId: envelope.envelopeId,
      nightId: p.nightId ?? null,
      deviceId: envelope.deviceId,
      userId: p.userId ?? this.#resolveUserId(envelope, p),
      observedAt: envelope.observedAt,
      coverageRatio: p.coverageRatio,
      windowMin: p.windowMin ?? null,
      wornMin: p.wornMin ?? null,
      missingMin: p.missingMin ?? null,
      gapEvents: p.gapEvents ?? [],
      qualityHint: p.qualityHint ?? null,
    };
    this.store.wearReports.push(report);
    if (p.nightId) {
      this.wearByNight.set(p.nightId, report);
      const night = this.store.nights.get(p.nightId);
      if (night) {
        night.wear = evaluateWear({
          coverageRatio: p.coverageRatio, gapEvents: p.gapEvents,
          missingMin: p.missingMin, qualityHint: p.qualityHint,
        });
      }
    }
    this.store.recordEvent("ingest.wear_quality", {
      at: envelope.receivedAt, nightId: p.nightId ?? null, coverageRatio: p.coverageRatio,
    });
    return { handled: "wear_quality", nightId: p.nightId ?? null };
  }

  #handleActivity(envelope) {
    const p = envelope.payload;
    const report = {
      messageId: envelope.messageId,
      envelopeId: envelope.envelopeId,
      userId: p.userId ?? this.#resolveUserId(envelope, p),
      date: p.date ?? instantToLocal(envelope.observedAt, p.tzId ?? "Asia/Shanghai").date,
      steps: p.steps ?? null,
      activeMin: p.activeMin ?? null,
      calories: p.calories ?? null,
      observedAt: envelope.observedAt,
    };
    this.store.activityReports.push(report);
    return { handled: "activity", date: report.date };
  }

  #handleNight(envelope) {
    const p = envelope.payload;
    if (!p.nightId || !p.bedDate) {
      // 富契约不完整：登记但不伪造夜晚。
      this.store.unresolved.push({ kind: "night_payload_incomplete", envelopeId: envelope.envelopeId, payload: p });
      return { handled: "error", code: "NIGHT_PAYLOAD_INCOMPLETE" };
    }
    const userId = p.userId ?? this.#resolveUserId(envelope, p);
    if (!userId) {
      this.store.unresolved.push({ kind: "unresolved_user", envelopeId: envelope.envelopeId, deviceId: envelope.deviceId });
      return { handled: "error", code: "UNRESOLVED_USER" };
    }

    const tzId = p.tzId ?? "Asia/Shanghai";
    const sessionKind = p.sessionKind ?? "nocturnal";
    const sleepStartLocalDate = p.sleepStartLocalDate ?? p.bedDate;
    const bedtime = p.bedtime;
    const bedDate = p.bedDate ?? deriveBedDate(sleepStartLocalDate, bedtime, sessionKind);

    // 时间戳：优先使用消息声明的瞬间；否则由本地墙钟+时区推导。
    const sleepStartAt = p.sleepStartAt ?? localToInstant(sleepStartLocalDate, bedtime, tzId).toISOString();
    const durationMin = Number.isFinite(p.durationMin) ? p.durationMin : null;
    const sleepEndAt = p.sleepEndAt ?? (durationMin ? new Date(Date.parse(sleepStartAt) + durationMin * 60000).toISOString() : null);
    const wakeLocal = p.wake ?? (sleepEndAt ? instantToLocal(sleepEndAt, tzId).hm : null);
    const tzOffsetMin = p.tzOffsetMin ?? instantToLocal(sleepStartAt, tzId).offsetMin;

    // 口径档案自动登记（消息自带口径时）。
    const caliber = p.caliber ?? null;
    if (caliber?.caliberId && !this.store.calibers.has(caliber.caliberId)) {
      this.store.calibers.set(caliber.caliberId, {
        caliberId: caliber.caliberId,
        deviceId: envelope.deviceId,
        userId,
        deviceModel: caliber.deviceModel ?? this.store.devices.get(envelope.deviceId)?.model ?? null,
        firmwareVersion: caliber.firmwareVersion ?? null,
        algoId: caliber.algoId ?? null,
        algoVersion: caliber.algoVersion ?? null,
        scoreScale: caliber.scoreScale ?? "sleep-score-100",
        introducedAt: p.caliberEffectiveAt ?? envelope.observedAt,
        changeNote: caliber.changeNote ?? null,
      });
    }

    const wearReport = this.wearByNight.get(p.nightId);
    const wearInput = p.wear ?? {
      coverageRatio: wearReport?.coverageRatio,
      gapEvents: wearReport?.gapEvents ?? [],
      missingMin: wearReport?.missingMin,
      qualityHint: wearReport?.qualityHint,
    };
    const wear = evaluateWear(wearInput);

    const incoming = {
      nightId: p.nightId,
      userId,
      bedDate,
      sleepStartLocalDate,
      bedtime,
      wake: wakeLocal,
      wakeMinutes: hmToMinutes(wakeLocal),
      sessionKind,
      tzId,
      tzOffsetMin,
      sleepStartAt,
      sleepEndAt,
      durationMin,
      score: Number.isFinite(p.score) ? p.score : null,
      scoreScale: caliber?.scoreScale ?? this.store.calibers.get(caliber?.caliberId)?.scoreScale ?? "sleep-score-100",
      stages: p.stages ?? null,
      restingHr: p.restingHr ?? null,
      avgHr: p.avgHr ?? null,
      hrvRmssd: p.hrvRmssd ?? null,
      steps: p.steps ?? null,
      activeMin: p.activeMin ?? null,
      wear,
      caliberId: caliber?.caliberId ?? p.caliberId ?? this.store.devices.get(envelope.deviceId)?.currentCaliberId ?? "unknown-caliber",
      caliber: caliber ? { ...caliber } : null,
      route: p.route ?? (envelope.operation === "phone_night_report" ? "phone_aggregated" : "device"),
      aggregatedFrom: p.aggregatedFrom ?? null,
      observedAt: envelope.observedAt,
      receivedAt: envelope.receivedAt,
      backfilled: Date.parse(envelope.receivedAt) - Date.parse(envelope.observedAt) > 30 * 60 * 1000,
      messageIds: [envelope.messageId],
      envelopeIds: [envelope.envelopeId],
      routes: [envelope.operation],
    };

    const existing = this.store.nights.get(p.nightId);
    if (existing) {
      // 双路由合并：手机端汇总（基于原始流）为权威指标，来源全部保留。
      const phoneWins = incoming.route === "phone_aggregated" && existing.route !== "phone_aggregated";
      const merged = phoneWins
        ? { ...existing, ...incoming, messageIds: [...existing.messageIds, ...incoming.messageIds], envelopeIds: [...existing.envelopeIds, ...incoming.envelopeIds], routes: [...existing.routes, ...incoming.routes] }
        : {
            ...incoming,
            ...Object.fromEntries(Object.entries(existing).filter(([k, v]) => v !== null && v !== undefined)),
            messageIds: [...new Set([...existing.messageIds, ...incoming.messageIds])],
            envelopeIds: [...new Set([...existing.envelopeIds, ...incoming.envelopeIds])],
            routes: [...new Set([...existing.routes, ...incoming.routes])],
          };
      // 佩戴评估以最新 wear 报告/载荷为准。
      if (incoming.wear) merged.wear = incoming.wear;
      this.store.nights.set(p.nightId, merged);
      this.store.recordEvent("ingest.night_merged", {
        at: envelope.receivedAt, nightId: p.nightId, messageId: envelope.messageId,
        route: incoming.route, phoneWins,
      });
      return { handled: "night_merged", nightId: p.nightId, phoneWins };
    }

    this.store.nights.set(p.nightId, incoming);
    this.store.recordEvent("ingest.night", {
      at: envelope.receivedAt,
      nightId: p.nightId, userId, bedDate, caliberId: incoming.caliberId,
      score: incoming.score, durationMin, route: incoming.route,
      backfilled: incoming.backfilled, quality: wear.quality,
      messageId: envelope.messageId,
    });
    return { handled: "night", nightId: p.nightId };
  }
}

/** 信封 → 归属用户（供摄取与按用户统计复用）。 */
export function resolveEnvelopeUserId(store, envelope, payload = envelope.payload ?? {}) {
  if (payload.userId && store.actors.has(payload.userId)) return payload.userId;
  const binding = store.activeBinding(envelope.deviceId, envelope.observedAt);
  if (binding) return binding.userId;
  const relayed = payload.relayedDeviceId;
  if (relayed) {
    const b2 = store.activeBinding(relayed, envelope.observedAt);
    if (b2) return b2.userId;
  }
  const actor = store.actors.get(envelope.reportedBy);
  if (actor?.role === "member") return actor.actorId;
  return null;
}
