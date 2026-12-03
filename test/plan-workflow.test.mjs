import test from "node:test";
import assert from "node:assert/strict";
import { SleepService } from "../src/domain/sleep-service.mjs";
import { localToInstant, instantToLocal, addDaysDate, hmToMinutes } from "../src/core/time.mjs";

const COACH = { actorId: "coach-1", role: "health_coach" };
const MEMBER = { actorId: "u1", role: "member" };

function makeNight(userId, o) {
  const { date, bedtime = "23:30", dur = 450, score = 82, caliber = "cal-1", kind = "nocturnal", coverage = 0.97 } = o;
  const bedMins = hmToMinutes(bedtime);
  const startLocalDate = kind === "daytime" ? date : bedMins < 12 * 60 ? addDaysDate(date, 1) : date;
  const startIso = localToInstant(startLocalDate, bedtime, "Asia/Shanghai").toISOString();
  const end = new Date(Date.parse(startIso) + dur * 60000);
  const wake = instantToLocal(end, "Asia/Shanghai").hm;
  return {
    nightId: `n:${userId}:${date}:${bedtime}`, userId, bedDate: date, sleepStartLocalDate: startLocalDate,
    bedtime, wake, wakeMinutes: hmToMinutes(wake), sessionKind: kind, tzId: "Asia/Shanghai", tzOffsetMin: 480,
    sleepStartAt: startIso, sleepEndAt: end.toISOString(), durationMin: dur, score, scoreScale: "v1",
    stages: null, restingHr: 60,
    wear: { coverageRatio: coverage, gapMin: 0, quality: coverage >= 0.85 ? "high" : "low", eligibleForStats: coverage >= 0.85 },
    caliberId: caliber, route: "device", observedAt: startIso, receivedAt: startIso, backfilled: false,
    messageIds: ["m1"], envelopeIds: ["e1"], routes: ["night_summary"],
  };
}

function setup() {
  const svc = new SleepService();
  svc.seedMasterData({
    actors: [
      { actorId: "u1", role: "member", label: "用户甲" },
      { actorId: "coach-1", role: "health_coach", label: "顾问" },
    ],
    devices: [{ deviceId: "d1", kind: "sleep_band", model: "M1" }],
    bindings: [{ bindingId: "b1", deviceId: "d1", userId: "u1", startAt: "2026-01-01T00:00:00Z", endAt: null }],
    calibers: [{ caliberId: "cal-1", deviceId: "d1", userId: "u1", deviceModel: "M1", firmwareVersion: "f1", algoId: "a", algoVersion: "1", introducedAt: "2026-01-01T00:00:00Z" }],
  });
  return svc;
}

function seedBaseline(svc) {
  const beds = ["23:48", "23:42", "23:36", "23:50", "23:40", "23:33", "23:45"];
  beds.forEach((b, i) => svc.store.nights.set(
    `n:u1:2026-01-0${5 + i}:${b}`,
    makeNight("u1", { date: `2026-01-0${5 + i}`, bedtime: b, score: 80 + (i % 4) }),
  ));
  const bl = svc.baselines.recomputeCandidate("u1", "cal-1", "2026-01-12T00:00:00Z").baseline;
  svc.baselines.confirm(bl.baselineId, COACH, "2026-01-12T01:00:00Z");
  svc.baselines.acknowledge(bl.baselineId, MEMBER, "2026-01-12T02:00:00Z");
  return bl;
}

test("计划开始条件：只能引用已确认基线；用户确认后才 active，且权限受控", () => {
  const svc = setup();
  // 无基线时提议被拒
  assert.throws(
    () => svc.plans.proposePlan({
      userId: "u1", coachId: "coach-1", title: "p",
      target: { bedtimeLocal: "23:30" }, periodStart: "2026-01-12", periodEnd: "2026-02-01",
      baselineId: "bl:u1:cal-1", at: "2026-01-12T00:00:00Z",
    }),
    (err) => err.code === "BASELINE_NOT_FOUND",
  );

  const bl = seedBaseline(svc);
  const plan = svc.plans.proposePlan({
    familyId: "f1", planId: "f1-v1", userId: "u1", coachId: "coach-1", title: "测试计划",
    target: { bedtimeLocal: "23:30", bedtimeToleranceMin: 20, minSleepMin: 420 },
    periodStart: "2026-01-12", periodEnd: "2026-02-01", baselineId: bl.baselineId,
    at: "2026-01-12T03:00:00Z",
  });
  assert.equal(plan.status, "proposed");
  // 顾问不能代替用户确认
  assert.throws(
    () => svc.plans.confirmPlan("f1-v1", COACH, "2026-01-12T04:00:00Z"),
    (err) => err.code === "PLAN_CONFIRM_FORBIDDEN",
  );
  const active = svc.plans.confirmPlan("f1-v1", MEMBER, "2026-01-12T05:00:00Z");
  assert.equal(active.status, "active");
  assert.equal(active.basis.nightIds.length, 7);
});

test("足够同口径夜晚支持继续（positive_signal）；少量夜晚只给 insufficient_sample", () => {
  const svc = setup();
  const bl = seedBaseline(svc);
  svc.plans.proposePlan({
    familyId: "f1", planId: "f1-v1", userId: "u1", coachId: "coach-1", title: "p",
    target: { bedtimeLocal: "23:30", bedtimeToleranceMin: 20, minSleepMin: 420 },
    periodStart: "2026-01-12", periodEnd: "2026-02-01", baselineId: bl.baselineId, at: "2026-01-12T03:00:00Z",
  });
  svc.plans.confirmPlan("f1-v1", MEMBER, "2026-01-12T05:00:00Z");

  // 仅 2 个执行夜 → 样本不足
  svc.store.nights.set("n12", makeNight("u1", { date: "2026-01-12", bedtime: "23:25" }));
  svc.store.nights.set("n13", makeNight("u1", { date: "2026-01-13", bedtime: "23:35" }));
  let ev = svc.plans.evaluatePlan("f1-v1", "2026-01-14T00:00:00Z");
  assert.equal(ev.counts.effectSample, 2);
  assert.equal(ev.verdict, "insufficient_sample");

  // 补到 5 夜且全部达标、就寝早于基线典型 23:42
  ["23:28", "23:22", "23:31", "23:27"].forEach((b, i) => {
    svc.store.nights.set(`n${14 + i}`, makeNight("u1", { date: `2026-01-${14 + i}`, bedtime: b }));
  });
  ev = svc.plans.evaluatePlan("f1-v1", "2026-01-19T00:00:00Z");
  assert.equal(ev.counts.effectSample, 6); // 12,13 + 14..17
  assert.equal(ev.counts.effectAdherent, 6);
  assert.equal(ev.verdict, "positive_signal");
  assert.match(ev.verdictReason, /可支持继续/);
});

test("一次例外只单列记录，不改目标；正式改约产生新版本并保留旧版本依据", () => {
  const svc = setup();
  const bl = seedBaseline(svc);
  svc.plans.proposePlan({
    familyId: "f1", planId: "f1-v1", userId: "u1", coachId: "coach-1", title: "p",
    target: { bedtimeLocal: "23:30", bedtimeToleranceMin: 20, minSleepMin: 420 },
    periodStart: "2026-01-12", periodEnd: "2026-02-01", baselineId: bl.baselineId, at: "2026-01-12T03:00:00Z",
  });
  svc.plans.confirmPlan("f1-v1", MEMBER, "2026-01-12T05:00:00Z");
  const exceptionNight = makeNight("u1", { date: "2026-01-17", bedtime: "01:10", dur: 390, score: 66 });
  svc.store.nights.set(exceptionNight.nightId, exceptionNight);

  const ex = svc.plans.markException({
    userId: "u1", nightId: exceptionNight.nightId, note: "聚会一次", actorId: "u1", at: "2026-01-18T01:00:00Z",
  });
  assert.ok(ex.created);
  const evBefore = svc.plans.evaluatePlan("f1-v1", "2026-01-18T02:00:00Z");
  const exRow = evBefore.results.find((r) => r.nightId === "n:u1:2026-01-17:01:10");
  assert.equal(exRow.classification, "exception");
  assert.equal(evBefore.counts.exception, 1);
  assert.equal(svc.plans.get("f1-v1").target.bedtimeLocal, "23:30"); // 目标未被例外修改

  // 正式改约流程：用户请求 → 顾问拟定 → 用户确认
  const req = svc.plans.requestAmendment({
    amendmentRequestId: "amr-1", planId: "f1-v1", userId: "u1", actorId: "u1",
    target: { bedtimeLocal: "22:50", bedtimeToleranceMin: 20, minSleepMin: 420, wakeLocal: "06:30" },
    periodStart: "2026-01-18", periodEnd: "2026-02-15", reason: "新通勤", at: "2026-01-18T12:00:00Z",
  });
  assert.equal(req.status, "pending_coach");
  const v2 = svc.plans.proposeAmendment("amr-1", COACH, "2026-01-18T13:00:00Z");
  assert.equal(v2.planId, "f1-v2");
  assert.equal(v2.version, 2);
  assert.equal(v2.status, "proposed");
  // 未确认前当前版本仍是 v1
  assert.equal(svc.store.planFamilies.get("f1").currentPlanId, "f1-v1");
  const confirmedV2 = svc.plans.confirmPlan("f1-v2", MEMBER, "2026-01-18T13:20:00Z");
  assert.equal(confirmedV2.status, "active");
  assert.equal(svc.store.planFamilies.get("f1").currentPlanId, "f1-v2");
  const v1 = svc.plans.get("f1-v1");
  assert.equal(v1.status, "amended");
  assert.equal(v1.effectiveEndDate, "2026-01-17");
  // 旧版本依据快照完整保留
  assert.equal(v1.basis.nightIds.length, 7);
  assert.equal(v1.basis.stats.bedtimeMedian, "23:42");
  // 改约请求闭环
  assert.equal(svc.store.amendmentRequests.get("amr-1").status, "confirmed");
});

test("阶段期间计划可暂停、阶段结束后恢复；顾问权限受控", () => {
  const svc = setup();
  const bl = seedBaseline(svc);
  svc.plans.proposePlan({
    familyId: "f1", planId: "f1-v1", userId: "u1", coachId: "coach-1", title: "p",
    target: { bedtimeLocal: "23:00", bedtimeToleranceMin: 25, minSleepMin: 420 },
    periodStart: "2026-01-12", periodEnd: "2026-02-10", baselineId: bl.baselineId, at: "2026-01-12T03:00:00Z",
  });
  svc.plans.confirmPlan("f1-v1", MEMBER, "2026-01-12T05:00:00Z");
  svc.phases.mark({ phaseId: "ph-shift", userId: "u1", kind: "shift", startDate: "2026-01-19", endDate: "2026-01-22", actorId: "u1", at: "2026-01-18T12:00:00Z" });
  ["2026-01-19", "2026-01-20"].forEach((d, i) => {
    svc.store.nights.set(`day${i}`, makeNight("u1", { date: d, bedtime: "07:30", dur: 360, score: 66, kind: "daytime" }));
  });
  assert.throws(
    () => svc.plans.pause("f1-v1", MEMBER, "s", "2026-01-20T00:00:00Z"),
    (err) => err.code === "PLAN_PAUSE_COACH_ONLY",
  );
  const paused = svc.plans.pause("f1-v1", COACH, "轮班阶段目标不适用", "2026-01-20T06:00:00Z");
  assert.equal(paused.status, "paused");
  const ev = svc.plans.evaluatePlan("f1-v1", "2026-01-21T00:00:00Z");
  assert.equal(ev.counts.phaseExcluded, 2);
  const resumed = svc.plans.resume("f1-v1", COACH, "2026-01-23T00:00:00Z");
  assert.equal(resumed.status, "active");
  assert.ok(resumed.resume.at);
  // 已 active 时再次恢复应被拒绝
  assert.throws(
    () => svc.plans.resume("f1-v1", COACH, "2026-01-24T00:00:00Z"),
    (err) => err.code === "PLAN_NOT_PAUSED",
  );
});
