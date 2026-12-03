// 本地消息入口：兼容 docs/message-contract.md 的信封约定。
// envelopeId 标识一次接收封装；messageId 标识原始设备消息。
// 同一 messageId 的相同指纹重投 = 重试去重；同 id 不同指纹 = 冲突隔离。

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { canonicalJson } from "../core/util.mjs";

const REQUIRED = ["envelopeId", "messageId", "deviceId", "operation", "observedAt", "receivedAt", "payload"];

export function validateEnvelope(env) {
  const errors = [];
  if (!env || typeof env !== "object") return ["信封必须是对象"];
  for (const field of REQUIRED) {
    if (env[field] === undefined || env[field] === null || env[field] === "") {
      errors.push(`信封缺少字段：${field}`);
    }
  }
  if (errors.length) return errors;
  if (!Number.isFinite(Date.parse(env.observedAt))) errors.push(`observedAt 时间无效：${env.observedAt}`);
  if (!Number.isFinite(Date.parse(env.receivedAt))) errors.push(`receivedAt 时间无效：${env.receivedAt}`);
  if (typeof env.payload !== "object" || env.payload === null || Array.isArray(env.payload)) {
    errors.push("payload 必须是对象");
  }
  return errors;
}

/** 原始消息内容指纹：不含接收封装 id / 接收时间（重试时这些会变）。 */
export function envelopeFingerprint(env) {
  const core = {
    messageId: env.messageId,
    deviceId: env.deviceId,
    deviceEpoch: env.deviceEpoch ?? null,
    reportedBy: env.reportedBy ?? null,
    operation: env.operation,
    sequence: env.sequence ?? null,
    observedAt: env.observedAt,
    payload: env.payload,
  };
  return crypto.createHash("sha256").update(canonicalJson(core)).digest("hex");
}

/** JSONL 追加落盘（本地消息模拟的留痕）。 */
export class JsonlSink {
  constructor(filePath) {
    this.filePath = filePath;
    if (filePath) {
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
      fs.writeFileSync(filePath, "");
    }
  }

  write(record) {
    if (!this.filePath) return;
    fs.appendFileSync(this.filePath, `${JSON.stringify(record)}\n`, "utf8");
  }

  readAll() {
    if (!this.filePath || !fs.existsSync(this.filePath)) return [];
    return fs
      .readFileSync(this.filePath, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line));
  }
}

export class MessageInbox {
  /**
   * @param {import('../store/store.mjs').Store} store
   * @param {{sink?: JsonlSink, onAccepted?: (env:any)=>void}} options
   */
  constructor(store, options = {}) {
    this.store = store;
    this.sink = options.sink ?? null;
    this.onAccepted = options.onAccepted ?? null;
    this.stats = { accepted: 0, duplicate: 0, conflict: 0, invalid: 0 };
  }

  submit(envelope) {
    const errors = validateEnvelope(envelope);
    if (errors.length) {
      this.stats.invalid += 1;
      const record = { envelope, errors, at: new Date().toISOString() };
      this.store.unresolved.push({ kind: "invalid_envelope", ...record });
      this.store.recordEvent("message.invalid", { envelopeId: envelope?.envelopeId, errors });
      return { status: "invalid", errors };
    }

    const fingerprint = envelopeFingerprint(envelope);
    const seen = this.store.messageIndex.get(envelope.messageId);
    if (seen) {
      if (seen.fingerprint === fingerprint) {
        this.stats.duplicate += 1;
        this.store.recordEvent("message.duplicate", {
          messageId: envelope.messageId,
          envelopeId: envelope.envelopeId,
          firstEnvelopeId: seen.envelopeId,
        });
        return { status: "duplicate", messageId: envelope.messageId, firstEnvelopeId: seen.envelopeId };
      }
      this.stats.conflict += 1;
      const conflict = {
        messageId: envelope.messageId,
        envelopeId: envelope.envelopeId,
        deviceId: envelope.deviceId,
        operation: envelope.operation,
        existingEnvelopeId: seen.envelopeId,
        existingFingerprint: seen.fingerprint,
        fingerprint,
        envelope,
        at: new Date().toISOString(),
      };
      this.store.messageConflicts.push(conflict);
      this.store.recordEvent("message.conflict", {
        messageId: envelope.messageId,
        envelopeId: envelope.envelopeId,
        existingEnvelopeId: seen.envelopeId,
      });
      if (this.sink) this.sink.write({ kind: "conflict", ...conflict });
      return { status: "conflict", messageId: envelope.messageId };
    }

    this.store.messageIndex.set(envelope.messageId, {
      fingerprint,
      envelopeId: envelope.envelopeId,
      receivedAt: envelope.receivedAt,
    });
    this.store.envelopes.push(envelope);
    this.stats.accepted += 1;
    if (this.sink) this.sink.write({ kind: "envelope", envelope });
    this.store.recordEvent("message.accepted", {
      envelopeId: envelope.envelopeId,
      messageId: envelope.messageId,
      operation: envelope.operation,
      deviceId: envelope.deviceId,
      observedAt: envelope.observedAt,
      receivedAt: envelope.receivedAt,
    });
    if (this.onAccepted) this.onAccepted(envelope);
    return { status: "accepted", envelope };
  }
}

export function readJsonl(filePath) {
  return fs
    .readFileSync(filePath, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}
