// 场景执行器：把 scenario-script 的步骤真正跑在 SleepService 上，
// 收集轨迹、四份复盘快照与旧契约回放结果。CLI 演示与 node:test 共用。

import path from "node:path";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { SleepService } from "../domain/sleep-service.mjs";
import { renderBrief, renderLedgerReplay } from "../domain/report-text.mjs";
import { feedbackListForSpotlights } from "../domain/feedback.mjs";
import { JsonlSink } from "../ingest/inbox.mjs";
import { makeEnvelope } from "../sim/message-factory.mjs";
import { loadScenario } from "../scenario-validator.mjs";
import {
  MASTER_DATA,
  buildLinAct1Steps,
  buildChenAct1Steps,
  buildLinAct2Steps,
  buildChenAct2Steps,
  DEV,
} from "./scenario-script.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const PROJECT_ROOT = path.resolve(HERE, "../..");

const ACTOR_ROLE = Object.fromEntries(MASTER_DATA.actors.map((a) => [a.actorId, a.role]));

export function actorOf(actorId) {
  return { actorId, role: ACTOR_ROLE[actorId] ?? "member" };
}

const OUTBOUND_OP = {
  "baseline.recompute": "baseline_progress",
  "baseline.recompute_all": "baseline_progress",
  "baseline.reconcile": "baseline_reconciled",
  "baseline.confirm": "baseline_confirmed",
  "baseline.acknowledge": "baseline_acknowledged",
  "plan.propose": "plan_proposed",
  "plan.confirm": "plan_confirmed",
  "exception.mark": "exception_marked",
  "amendment.request": "amendment_requested",
  "amendment.propose": "amendment_proposed",
  "plan.pause": "plan_paused",
  "plan.resume": "plan_resumed",
};

function outboundDeviceFor(userId) {
  return userId === "u-lin" ? DEV.LIN_PHONE : userId === "u-chen" ? DEV.CHEN_PHONE : "phone-gateway";
}

export function replayLegacyFixture(fixturePath, { artifactsDir = null } = {}) {
  const scenario = loadScenario(fixturePath);
  const jsonlPath = artifactsDir ? path.join(artifactsDir, "messages", "legacy-contract-replay.jsonl") : null;
  const svc = new SleepService({ jsonlPath });
  svc.seedMasterData({ actors: scenario.actors, devices: scenario.devices });

  const rows = [];
  for (const env of scenario.messages) {
    const r = svc.processEnvelope(env);
    let outcome = r.status;
    if (r.status === "accepted") {
      outcome = `accepted（${env.operation} → 契约留痕）`;
    } else if (r.status === "conflict") {
      outcome = "conflict（messageId 指纹不一致，隔离）";
    } else if (r.status === "duplicate") {
      outcome = "duplicate（重试去重）";
    } else if (r.status === "invalid") {
      outcome = `invalid：${(r.errors ?? []).join("；")}`;
    }
    rows.push({ envelopeId: env.envelopeId, messageId: env.messageId, operation: env.operation, deviceId: env.deviceId, outcome });
  }

  // 原样重投 env-001：验证纯重试去重。
  const retryEnv = scenario.messages[0];
  const retry = svc.processEnvelope(retryEnv);
  rows.push({
    envelopeId: `${retryEnv.envelopeId}-redelivery`,
    messageId: retryEnv.messageId,
    operation: retryEnv.operation,
    deviceId: retryEnv.deviceId,
    outcome: retry.status === "duplicate" ? "duplicate（同一 messageId 相同指纹重投，不产生第二份事实）" : retry.status,
  });

  const markdown = renderLedgerReplay(
    { rows, inbox: svc.inbox.stats, conflicts: svc.store.messageConflicts },
    path.relative(PROJECT_ROOT, fixturePath) || fixturePath,
  );
  return { svc, rows, retry, conflicts: svc.store.messageConflicts, inboxStats: svc.inbox.stats, markdown, scenario };
}

export async function runScenario(options = {}) {
  const {
    logger = () => {},
    artifactsDir = null,
    includeLegacy = true,
    quiet = false,
  } = options;

  const log = quiet ? () => {} : logger;
  if (artifactsDir) fs.mkdirSync(path.join(artifactsDir, "messages"), { recursive: true });

  const inboundPath = artifactsDir ? path.join(artifactsDir, "messages", "inbound-device-phone.jsonl") : null;
  const svc = new SleepService({ jsonlPath: inboundPath });
  svc.seedMasterData(MASTER_DATA);
  const outboundSink = artifactsDir ? new JsonlSink(path.join(artifactsDir, "messages", "outbound-service.jsonl")) : null;

  const trace = [];
  const reports = {};

  function publishOutbound(step, result) {
    if (!outboundSink) return;
    let userId = step.args?.userId ?? step.args?.input?.userId ?? null;
    if (!userId && step.args?.baselineId) userId = step.args.baselineId.split(":")[1] ?? null;
    if (!userId && step.args?.planId) userId = svc.store.plans.get(step.args.planId)?.userId ?? null;
    if (!userId && result?.userId) userId = result.userId;
    const env = makeEnvelope({
      envelopeId: `out-${step.id}`,
      messageId: `msg-out-${step.id}`,
      deviceId: outboundDeviceFor(userId),
      reportedBy: "sleep-service",
      operation: OUTBOUND_OP[step.action] ?? "service_notice",
      observedAt: step.t,
      receivedAt: step.t,
      payload: {
        direction: "outbound",
        action: step.action,
        label: step.label,
        resultSummary: summarizeActionResult(step.action, result),
      },
    });
    outboundSink.write({ kind: "outbound", envelope: env });
  }

  function summarizeActionResult(action, result) {
    if (!result) return null;
    if (action === "baseline.confirm" || action === "baseline.acknowledge") {
      return { baselineId: result.baselineId, status: result.status, nightCount: result.snapshot?.nightIds?.length ?? result.includedNightIds?.length ?? null };
    }
    if (action.startsWith("plan." ) || action.startsWith("amendment.")) {
      return { planId: result.planId ?? result.proposedPlanId ?? null, status: result.status, version: result.version ?? null, requestId: result.amendmentRequestId ?? null };
    }
    if (action === "exception.mark") return { exceptionId: result.exception?.exceptionId, created: result.created };
    if (action === "baseline.recompute" || action === "baseline.recompute_all") {
      const arr = Array.isArray(result) ? result : [result];
      return arr.map((r) => ({ baselineId: r.baseline?.baselineId ?? r.baselineId, status: r.baseline?.status ?? r.status, eligible: r.baseline?.progress?.eligible ?? r.progress?.eligible ?? null }));
    }
    if (action === "baseline.reconcile") return result;
    return null;
  }

  function execAction(step) {
    const a = step.args;
    const actor = a.actorId ? actorOf(a.actorId) : { actorId: "system", role: "system" };
    let result;
    try {
      switch (step.action) {
        case "baseline.recompute":
          result = svc.baselines.recomputeCandidate(a.userId, a.caliberId, a.at);
          break;
        case "baseline.recompute_all":
          result = svc.baselines.recomputeAll(a.userId, a.at);
          break;
        case "baseline.reconcile":
          result = svc.baselines.reconcileCalibers(a.userId, a.at);
          break;
        case "baseline.confirm":
          result = svc.baselines.confirm(a.baselineId, actor, a.at);
          break;
        case "baseline.acknowledge":
          result = svc.baselines.acknowledge(a.baselineId, actor, a.at);
          break;
        case "plan.propose":
          result = svc.plans.proposePlan(a.input);
          break;
        case "plan.confirm":
          result = svc.plans.confirmPlan(a.planId, actor, a.at);
          break;
        case "exception.mark":
          result = svc.plans.markException(a);
          break;
        case "amendment.request":
          result = svc.plans.requestAmendment(a);
          break;
        case "amendment.propose":
          result = svc.plans.proposeAmendment(a.requestId, actor, a.at);
          break;
        case "plan.pause":
          result = svc.plans.pause(a.planId, actor, a.reason, a.at);
          break;
        case "plan.resume":
          result = svc.plans.resume(a.planId, actor, a.at);
          break;
        default:
          throw new Error(`未知步骤动作：${step.action}`);
      }
    } catch (err) {
      if (step.expectError && err.code === step.expectError) {
        trace.push({ stepId: step.id, kind: "action", action: step.action, at: step.t, ok: false, rejected: err.code, message: err.message });
        log(`  🛡️ [纪律拦截] ${step.label}`);
        log(`     → ${err.code}：${err.message}`);
        return { rejected: err.code };
      }
      throw err;
    }
    trace.push({ stepId: step.id, kind: "action", action: step.action, at: step.t, ok: true, summary: summarizeActionResult(step.action, result) });
    log(`  ✅ [${step.t.slice(0, 16).replace("T", " ")}] ${step.label}`);
    publishOutbound(step, result);
    return result;
  }

  function execMessages(step) {
    const results = svc.processEnvelopes(step.envelopes);
    const accepted = results.filter((r) => r.status === "accepted").length;
    const duplicate = results.filter((r) => r.status === "duplicate").length;
    const conflict = results.filter((r) => r.status === "conflict").length;
    const invalid = results.filter((r) => r.status === "invalid").length;
    trace.push({ stepId: step.id, kind: "messages", at: step.t, envelopes: step.envelopes.length, accepted, duplicate, conflict, invalid });
    const flags = [
      duplicate ? `重试去重×${duplicate}` : null,
      conflict ? `冲突隔离×${conflict}` : null,
      invalid ? `无效×${invalid}` : null,
    ].filter(Boolean).join("，");
    log(`  📥 ${step.label}（信封 ${step.envelopes.length}，受理 ${accepted}${flags ? `，${flags}` : ""}）`);
    if (conflict > 0) {
      for (const r of results.filter((x) => x.status === "conflict")) {
        log(`     ⚠️ messageId ${r.messageId} 同 ID 不同指纹 → 冲突隔离`);
      }
    }
  }

  function execReview(step) {
    const review = svc.runReview(step.userId, step.t, step.title);
    const spotlights = feedbackListForSpotlights(step.spotlights ?? [], { store: svc.store, baselines: svc.baselines });
    const markdown = renderBrief(review.brief, { spotlights });
    reports[step.key] = { key: step.key, title: step.title, at: step.t, markdown, brief: review.brief, review, spotlights };
    const bStatus = review.brief.baselines.map((b) => `${b.caliberId.split("-").slice(-2).join("-")}:${b.status}`).join(", ");
    const fam = review.brief.families.map((f) => {
      const cur = f.versions.find((v) => v.planId === f.currentPlanId) ?? f.versions.at(-1);
      return `${cur.planId}=${cur.status}/${cur.evaluation.verdict}(effect n=${cur.evaluation.counts.effectSample})`;
    }).join("；");
    trace.push({ stepId: step.id, kind: "review", key: step.key, at: step.t, baselines: bStatus, plans: fam });
    log(`  📊 复盘快照【${step.key}】${step.title}`);
    log(`     基线：${bStatus}`);
    log(`     计划：${fam}`);
    return review;
  }

  const groups = [buildLinAct1Steps(), buildChenAct1Steps(), buildLinAct2Steps(), buildChenAct2Steps()];
  for (const group of groups) {
    for (const step of group) {
      if (step.kind === "messages") execMessages(step);
      else if (step.kind === "action") execAction(step);
      else if (step.kind === "review") execReview(step);
    }
  }

  let legacy = null;
  if (includeLegacy) {
    const fixturePath = path.join(PROJECT_ROOT, "fixtures", "scenario.json");
    legacy = replayLegacyFixture(fixturePath, { artifactsDir });
    log(`  🧩 旧契约 fixtures/scenario.json 回放：受理 ${legacy.inboxStats.accepted}，重试 ${legacy.inboxStats.duplicate}，冲突 ${legacy.inboxStats.conflict}`);
  }

  if (artifactsDir) {
    fs.writeFileSync(path.join(artifactsDir, "state-snapshot.json"), JSON.stringify(svc.snapshot(), null, 2), "utf8");
    const combined = [
      "# 睡眠管理服务 · 本地合成场景完整报告",
      "",
      `生成时间（场景时钟终态）：${new Date().toISOString()}`,
      "",
      ...Object.values(reports).map((r) => r.markdown),
      legacy ? legacy.markdown : "",
    ].join("\n\n---\n\n");
    fs.writeFileSync(path.join(artifactsDir, "demo-report.md"), combined, "utf8");
  }

  return { svc, reports, trace, legacy, artifactsDir, PROJECT_ROOT };
}
