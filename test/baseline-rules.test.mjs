import test from "node:test";
import assert from "node:assert/strict";
import { SleepService } from "../src/domain/sleep-service.mjs";
import { buildNightMessages } from "../src/sim/message-factory.mjs";
import { MIN_BASELINE_NIGHTS } from "../src/domain/constants.mjs";

const COACH = { actorId: "coach-1", role: "health_coach" };

function setupUser(userId, caliberId = "cal-a") {
  const svc = new SleepService();
  svc.seedMasterData({
    actors: [
      { actorId: userId, role: "member", label: userId },
      { actorId: COACH.actorId, role: "health_coach", label: "coach" },
    ],
    devices: [
      { deviceId: `dev-${userId}`, kind: "sleep_band", model: "Model-X", registeredAt: "2026-01-01T00:00:00Z" },
      { deviceId: `phone-${userId}`, kind: "mobile_gateway", model: "Phone" },
    ],
    bindings: [
      { bindingId: `b-${userId}`, deviceId: `dev-${userId}`, userId, startAt: "2026-01-01T00:00:00Z", endAt: null },
      { bindingId: `bp-${userId}`, deviceId: `phone-${userId}`, userId, startAt: "2026-01-01T00:00:00Z", endAt: null },
    ],
    calibers: [
      { caliberId, deviceId: `dev-${userId}`, userId, deviceModel: "Model-X", firmwareVersion: "fw1", algoId: "algo", algoVersion: "1.0", scoreScale: "v1", introducedAt: "2026-01-01T00:00:00Z" },
    ],
  });
  return svc;
}

function feedNight(svc, userId, { date, bedtime = "23:30", dur = 450, score = 80, caliberId = "cal-a", tz = "Asia/Shanghai", sessionKind = "nocturnal", coverage = 0.97, tag }) {
  const envelopes = buildNightMessages({
    tag: tag ?? `${userId}-${date}`,
    userId,
    deviceId: `dev-${userId}`,
    phoneDeviceId: `phone-${userId}`,
    reportedBy: userId,
    caliber: { caliberId, deviceModel: "Model-X", firmwareVersion: "fw1", algoId: "algo", algoVersion: "1.0", scoreScale: "v1" },
    bedDate: date, bedtime, durationMin: dur, score,
    tzId: tz, sessionKind, route: "phone", coverageRatio: coverage,
  });
  svc.processEnvelopes(envelopes);
}

test(`基线最小样本纪律：${MIN_BASELINE_NIGHTS} 夜前不能确认，达标后候选可确认并固化快照`, () => {
  const svc = setupUser("u1");
  for (let i = 0; i < 6; i += 1) {
    const d = `2026-02-${String(1 + i).padStart(2, "0")}`;
    feedNight(svc, "u1", { date: d, score: 78 + i });
  }
  let bl = svc.baselines.recomputeCandidate("u1", "cal-a", "2026-02-08T00:00:00Z").baseline;
  assert.equal(bl.status, "collecting");
  assert.equal(bl.progress.eligible, 6);
  assert.throws(
    () => svc.baselines.confirm(bl.baselineId, COACH, "2026-02-08T01:00:00Z"),
    (err) => err.code === "BASELINE_NOT_READY",
  );

  feedNight(svc, "u1", { date: "2026-02-07", score: 84 });
  bl = svc.baselines.recomputeCandidate("u1", "cal-a", "2026-02-09T00:00:00Z").baseline;
  assert.equal(bl.status, "candidate");
  assert.equal(bl.progress.eligible, 7);

  const confirmed = svc.baselines.confirm(bl.baselineId, COACH, "2026-02-09T01:00:00Z");
  assert.equal(confirmed.status, "confirmed");
  assert.equal(confirmed.snapshot.nightIds.length, 7);
  const snapshotIds = [...confirmed.snapshot.nightIds];

  // 重复确认已固化基线 → 明确拒绝
  assert.throws(
    () => svc.baselines.confirm(bl.baselineId, COACH, "2026-02-09T01:30:00Z"),
    (err) => err.code === "BASELINE_ALREADY_CONFIRMED",
  );

  // 确认后再来同口径夜晚，快照不被改写
  feedNight(svc, "u1", { date: "2026-02-08", score: 90 });
  const again = svc.baselines.recomputeCandidate("u1", "cal-a", "2026-02-10T00:00:00Z").baseline;
  assert.equal(again.status, "confirmed");
  assert.deepEqual(again.snapshot.nightIds, snapshotIds);
  assert.ok(again.postConfirmNightIds.length >= 1);

  // 只有所属成员可以知悉确认
  assert.throws(
    () => svc.baselines.acknowledge(bl.baselineId, COACH, "2026-02-09T02:00:00Z"),
    (err) => err.code === "BASELINE_ACK_FORBIDDEN",
  );
  const ack = svc.baselines.acknowledge(bl.baselineId, { actorId: "u1", role: "member" }, "2026-02-09T03:00:00Z");
  assert.ok(ack.acknowledgedAt);
});

test("设备更换/口径升级产生独立分组，新口径少量夜晚不能延长旧基线", () => {
  const svc = setupUser("u2");
  for (let i = 0; i < 8; i += 1) feedNight(svc, "u2", { date: `2026-03-${String(1 + i).padStart(2, "0")}`, score: 80 });
  const oldBl = svc.baselines.confirm(
    svc.baselines.recomputeCandidate("u2", "cal-a", "2026-03-10T00:00:00Z").baseline.baselineId,
    COACH, "2026-03-10T01:00:00Z",
  );
  assert.equal(oldBl.snapshot.nightIds.length, 8);

  // 新设备 + 新口径
  svc.store.devices.set("dev-u2-new", { deviceId: "dev-u2-new", kind: "health_ring", model: "RingY", registeredAt: "2026-03-20T00:00:00Z" });
  svc.store.bindings.push({ bindingId: "b-u2-new", deviceId: "dev-u2-new", userId: "u2", startAt: "2026-03-20T00:00:00Z", endAt: null });
  svc.store.calibers.set("cal-b", { caliberId: "cal-b", deviceId: "dev-u2-new", userId: "u2", deviceModel: "RingY", firmwareVersion: "fw2", algoId: "algo", algoVersion: "3.0", scoreScale: "v3", introducedAt: "2026-03-20T00:00:00Z" });
  for (let i = 0; i < 3; i += 1) {
    const envelopes = buildNightMessages({
      tag: `u2-new-${i}`, userId: "u2", deviceId: "dev-u2-new", phoneDeviceId: "phone-u2", reportedBy: "u2",
      caliber: { caliberId: "cal-b", deviceModel: "RingY", firmwareVersion: "fw2", algoId: "algo", algoVersion: "3.0", scoreScale: "v3" },
      bedDate: `2026-03-21`, bedtime: "23:20", durationMin: 460, score: 91, route: "phone",
      // 注意：不同夜晚需要不同 bedDate；下面用 i 偏移
    });
    // 上面 date 相同会合并到同一 nightId，改为显式不同日期重发（通过 tag 不影响 nightId）
    svc.processEnvelopes(envelopes);
  }
  // 直接用三个不同日期补喂
  for (let i = 0; i < 3; i += 1) {
    const envelopes = buildNightMessages({
      tag: `u2-calb-${i}`, userId: "u2", deviceId: "dev-u2-new", phoneDeviceId: "phone-u2", reportedBy: "u2",
      caliber: { caliberId: "cal-b", deviceModel: "RingY", firmwareVersion: "fw2", algoId: "algo", algoVersion: "3.0", scoreScale: "v3" },
      bedDate: `2026-03-${String(21 + i).padStart(2, "0")}`, bedtime: "23:20", durationMin: 460, score: 91, route: "phone",
    });
    svc.processEnvelopes(envelopes);
  }

  const groups = svc.baselines.groupsFor("u2");
  assert.equal(groups.size, 2);
  assert.equal(groups.get("u2::cal-a").eligible.length, 8);
  assert.equal(groups.get("u2::cal-b").eligible.length, 3);

  const newBl = svc.baselines.recomputeCandidate("u2", "cal-b", "2026-03-25T00:00:00Z").baseline;
  assert.equal(newBl.status, "collecting");
  assert.throws(
    () => svc.baselines.confirm(newBl.baselineId, COACH, "2026-03-25T01:00:00Z"),
    (err) => err.code === "BASELINE_NOT_READY",
  );
  // 旧基线快照原样保留，未被新口径夜晚延长
  assert.equal(svc.store.baselines.get(oldBl.baselineId).snapshot.nightIds.length, 8);
});

test("旅行阶段夜晚保留测量但移出基线样本；低佩戴夜同样排除", () => {
  const svc = setupUser("u3");
  const dates = ["2026-04-01", "2026-04-02", "2026-04-03", "2026-04-04", "2026-04-05", "2026-04-06", "2026-04-07", "2026-04-08"];
  dates.forEach((d, i) => feedNight(svc, "u3", { date: d, score: 80 + i }));
  // 第 8 夜低佩戴
  feedNight(svc, "u3", { date: "2026-04-09", score: 70, coverage: 0.6, tag: "u3-low" });
  // 旅行覆盖 04-06~04-08（带东京时区的夜晚）
  svc.phases.mark({
    phaseId: "ph-travel", userId: "u3", kind: "travel", startDate: "2026-04-06", endDate: "2026-04-08",
    tzId: "Asia/Tokyo", label: "东京", actorId: "u3", at: "2026-04-05T12:00:00Z",
  });
  // 把 04-06~04-08 三夜重录为东京时区（同一 nightId 合并会保留首条 tz，因此这里直接构造新用户更简单：
  // 改为给这三夜打上海时区但阶段不带 tz 的场景在另一测试覆盖；此处验证无 tz 阶段路径）
  svc.phases.mark({
    phaseId: "ph-home-trip", userId: "u3", kind: "travel", startDate: "2026-04-02", endDate: "2026-04-03",
    label: "国内出差", actorId: "u3", at: "2026-04-01T12:00:00Z",
  });

  const bl = svc.baselines.recomputeCandidate("u3", "cal-a", "2026-04-10T00:00:00Z").baseline;
  // 04-01..08 共 8 夜；ph-home-trip 排除 04-02/03 两夜；04-09 低佩戴排除；
  // 带东京 tz 的 ph-travel 不匹配上海时区夜晚，故 04-06~08 仍合格 → 6 夜
  assert.equal(bl.progress.eligible, 6);
  const night0402 = svc.store.nights.get("n:u3:2026-04-02");
  assert.deepEqual(night0402.phaseIds ?? [], []); // 原始存储未标注，标注在读取层
  const annotated = svc.baselines.annotatedNights("u3");
  const a0402 = annotated.find((n) => n.bedDate === "2026-04-02");
  assert.ok(a0402.phaseIds.includes("ph-home-trip"));
  const a0406 = annotated.find((n) => n.bedDate === "2026-04-06");
  assert.deepEqual(a0406.phaseIds, []);
  // 原始测量仍在：8 个基线日期夜 + 1 个低佩戴夜
  assert.equal(svc.store.nights.size, 9);
});

test("跨用户隔离：A 的夜晚/基线不出现在 B 的分组与 Brief", () => {
  const svc = setupUser("u-a", "cal-a");
  svc.seedMasterData({ actors: [{ actorId: "u-b", role: "member", label: "B" }] });
  svc.store.devices.set("dev-u-b", { deviceId: "dev-u-b", kind: "sleep_band", model: "Model-X" });
  svc.store.devices.set("phone-u-b", { deviceId: "phone-u-b", kind: "mobile_gateway", model: "Phone" });
  svc.store.bindings.push({ bindingId: "b-u-b", deviceId: "dev-u-b", userId: "u-b", startAt: "2026-01-01T00:00:00Z", endAt: null });
  svc.store.bindings.push({ bindingId: "bp-u-b", deviceId: "phone-u-b", userId: "u-b", startAt: "2026-01-01T00:00:00Z", endAt: null });
  svc.store.calibers.set("cal-b", { caliberId: "cal-b", deviceId: "dev-u-b", userId: "u-b", deviceModel: "Model-X", firmwareVersion: "fw1", algoId: "algo", algoVersion: "1.0", introducedAt: "2026-01-01T00:00:00Z" });
  for (let i = 0; i < 7; i += 1) feedNight(svc, "u-a", { date: `2026-05-${String(1 + i).padStart(2, "0")}` });
  const bEnvelopes = buildNightMessages({
    tag: "u-b-1", userId: "u-b", deviceId: "dev-u-b", phoneDeviceId: "phone-u-b", reportedBy: "u-b",
    caliber: { caliberId: "cal-b", deviceModel: "Model-X" }, bedDate: "2026-05-01", bedtime: "23:00", durationMin: 440, score: 85, route: "phone",
  });
  svc.processEnvelopes(bEnvelopes);

  const groupsA = svc.baselines.groupsFor("u-a");
  assert.equal(groupsA.size, 1);
  assert.ok(groupsA.has("u-a::cal-a"));
  assert.ok(!groupsA.has("u-b::cal-b"));
  const briefB = svc.brief("u-b", "2026-05-10T00:00:00Z");
  assert.equal(briefB.ingestHealth.nightsStored, 1);
  assert.equal(briefB.caliberGroups.length, 1);
  assert.equal(briefB.caliberGroups[0].caliberId, "cal-b");
  const briefA = svc.brief("u-a", "2026-05-10T00:00:00Z");
  assert.equal(briefA.caliberGroups.length, 1);
  assert.equal(briefA.ingestHealth.nightsStored, 7);
});
