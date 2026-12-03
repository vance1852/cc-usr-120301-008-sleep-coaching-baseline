// 本地 HTTP 服务（node:http，无第三方依赖）。
// 把 SleepService 的办理能力暴露为 JSON API；CLI `serve --seed` 会载入完整合成场景。

import http from "node:http";
import { DomainError } from "../domain/constants.mjs";
import { renderBrief } from "../domain/report-text.mjs";

export function createServer(svc) {
  return http.createServer(async (req, res) => {
    const url = new URL(req.url, "http://localhost");
    const pathname = url.pathname.replace(/\/+$/, "") || "/";
    const sendJson = (status, body) => {
      res.writeHead(status, { "content-type": "application/json; charset=utf-8" });
      res.end(JSON.stringify(body, null, 2));
    };
    const sendText = (status, text, type = "text/plain; charset=utf-8") => {
      res.writeHead(status, { "content-type": type });
      res.end(text);
    };
    const readBody = () => new Promise((resolve, reject) => {
      let data = "";
      let size = 0;
      req.on("data", (chunk) => {
        size += chunk.length;
        if (size > 8 * 1024 * 1024) {
          reject(new DomainError("BODY_TOO_LARGE", "请求体超过 8MB"));
          req.destroy();
          return;
        }
        data += chunk;
      });
      req.on("end", () => {
        if (!data) return resolve({});
        try { resolve(JSON.parse(data)); } catch (e) { reject(new DomainError("BAD_JSON", "请求体不是合法 JSON：" + e.message)); }
      });
      req.on("error", reject);
    });

    try {
      if (req.method === "GET" && pathname === "/api/health") {
        return sendJson(200, { ok: true, service: "cc-sleep-coaching-baseline", time: new Date().toISOString() });
      }

      if (req.method === "GET" && pathname === "/api/state") {
        const s = svc.store;
        return sendJson(200, {
          actors: s.actors.size,
          devices: s.devices.size,
          bindings: s.bindings.length,
          calibers: s.calibers.size,
          envelopes: s.envelopes.length,
          messageConflicts: s.messageConflicts.length,
          nights: s.nights.size,
          phases: s.phases.size,
          exceptions: s.exceptions.size,
          baselines: s.baselines.size,
          plans: s.plans.size,
          reviews: s.reviews.length,
          events: s.events.length,
        });
      }

      if (req.method === "GET" && pathname === "/api/messages/ledger") {
        return sendJson(200, {
          stats: svc.inbox.stats,
          envelopes: svc.store.envelopes.map((e) => ({ envelopeId: e.envelopeId, messageId: e.messageId, operation: e.operation, deviceId: e.deviceId, observedAt: e.observedAt, receivedAt: e.receivedAt })),
          conflicts: svc.store.messageConflicts.map((c) => ({ messageId: c.messageId, envelopeId: c.envelopeId, existingEnvelopeId: c.existingEnvelopeId })),
        });
      }

      let m;
      if (req.method === "GET" && (m = pathname.match(/^\/api\/users\/([^/]+)\/brief$/))) {
        const at = url.searchParams.get("at") ?? new Date().toISOString();
        return sendJson(200, svc.brief(decodeURIComponent(m[1]), at));
      }
      if (req.method === "GET" && (m = pathname.match(/^\/api\/users\/([^/]+)\/report$/))) {
        const at = url.searchParams.get("at") ?? new Date().toISOString();
        const brief = svc.brief(decodeURIComponent(m[1]), at);
        return sendText(200, renderBrief(brief), "text/markdown; charset=utf-8");
      }
      if (req.method === "GET" && (m = pathname.match(/^\/api\/users\/([^/]+)\/nights$/))) {
        const userId = decodeURIComponent(m[1]);
        const { annotateAll } = await import("../domain/comparability.mjs");
        const nights = annotateAll(svc.store.nightsOfUser(userId), svc.store.phasesOfUser(userId), svc.store.exceptionsOfUser(userId));
        return sendJson(200, nights.map((n) => ({
          nightId: n.nightId, bedDate: n.bedDate, bedtime: n.bedtime, wake: n.wake, durationMin: n.durationMin,
          score: n.score, caliberId: n.caliberId, tzId: n.tzId, sessionKind: n.sessionKind,
          wear: n.wear, phaseIds: n.phaseIds, exceptionIds: n.exceptionIds, backfilled: n.backfilled,
        })));
      }

      if (req.method === "POST" && pathname === "/api/messages") {
        const body = await readBody();
        const envelopes = Array.isArray(body.messages) ? body.messages : body.envelope ? [body.envelope] : [body];
        const results = svc.processEnvelopes(envelopes);
        return sendJson(200, { results, stats: svc.inbox.stats });
      }

      if (req.method === "POST" && pathname === "/api/phases") {
        const b = await readBody();
        const { phase, created } = svc.phases.mark({ ...b, at: b.at ?? new Date().toISOString() });
        return sendJson(201, { phase, created });
      }

      if (req.method === "POST" && (m = pathname.match(/^\/api\/baselines\/([^/]+)\/confirm$/))) {
        const b = await readBody();
        const actor = svc.store.actors.get(b.actorId) ?? { actorId: b.actorId, role: "health_coach" };
        return sendJson(200, svc.baselines.confirm(decodeURIComponent(m[1]), actor, b.at ?? new Date().toISOString()));
      }
      if (req.method === "POST" && (m = pathname.match(/^\/api\/baselines\/([^/]+)\/acknowledge$/))) {
        const b = await readBody();
        const actor = svc.store.actors.get(b.actorId) ?? { actorId: b.actorId, role: "member" };
        return sendJson(200, svc.baselines.acknowledge(decodeURIComponent(m[1]), actor, b.at ?? new Date().toISOString()));
      }
      if (req.method === "POST" && pathname === "/api/baselines/recompute") {
        const b = await readBody();
        return sendJson(200, svc.baselines.recomputeCandidate(b.userId, b.caliberId, b.at ?? new Date().toISOString()));
      }

      if (req.method === "POST" && pathname === "/api/plans") {
        const b = await readBody();
        return sendJson(201, svc.plans.proposePlan({ ...b, at: b.at ?? new Date().toISOString() }));
      }
      if (req.method === "POST" && (m = pathname.match(/^\/api\/plans\/([^/]+)\/confirm$/))) {
        const b = await readBody();
        const actor = svc.store.actors.get(b.actorId) ?? { actorId: b.actorId, role: "member" };
        return sendJson(200, svc.plans.confirmPlan(decodeURIComponent(m[1]), actor, b.at ?? new Date().toISOString()));
      }
      if (req.method === "POST" && (m = pathname.match(/^\/api\/plans\/([^/]+)\/pause$/))) {
        const b = await readBody();
        const actor = svc.store.actors.get(b.actorId) ?? { actorId: b.actorId, role: "health_coach" };
        return sendJson(200, svc.plans.pause(decodeURIComponent(m[1]), actor, b.reason ?? null, b.at ?? new Date().toISOString()));
      }
      if (req.method === "POST" && (m = pathname.match(/^\/api\/plans\/([^/]+)\/resume$/))) {
        const b = await readBody();
        const actor = svc.store.actors.get(b.actorId) ?? { actorId: b.actorId, role: "health_coach" };
        return sendJson(200, svc.plans.resume(decodeURIComponent(m[1]), actor, b.at ?? new Date().toISOString()));
      }
      if (req.method === "POST" && pathname === "/api/exceptions") {
        const b = await readBody();
        return sendJson(201, svc.plans.markException({ ...b, at: b.at ?? new Date().toISOString() }));
      }
      if (req.method === "POST" && pathname === "/api/amendments") {
        const b = await readBody();
        return sendJson(201, svc.plans.requestAmendment({ ...b, at: b.at ?? new Date().toISOString() }));
      }
      if (req.method === "POST" && (m = pathname.match(/^\/api\/amendments\/([^/]+)\/propose$/))) {
        const b = await readBody();
        const actor = svc.store.actors.get(b.actorId) ?? { actorId: b.actorId, role: "health_coach" };
        return sendJson(201, svc.plans.proposeAmendment(decodeURIComponent(m[1]), actor, b.at ?? new Date().toISOString()));
      }
      if (req.method === "POST" && pathname === "/api/reviews") {
        const b = await readBody();
        const review = svc.runReview(b.userId, b.at ?? new Date().toISOString(), b.title ?? "API 复盘");
        return sendJson(201, { reviewId: review.reviewId, brief: review.brief });
      }

      if (req.method === "GET" && pathname === "/") {
        return sendText(200, [
          "睡眠穿戴与个人基线/干预服务（本地合成，零依赖）",
          "端点：GET /api/health · /api/state · /api/messages/ledger",
          "GET  /api/users/:id/brief?at=ISO · /api/users/:id/report · /api/users/:id/nights",
          "POST /api/messages · /api/phases · /api/baselines/recompute",
          "POST /api/baselines/:id/confirm|acknowledge",
          "POST /api/plans · /api/plans/:id/confirm|pause|resume",
          "POST /api/exceptions · /api/amendments · /api/amendments/:id/propose · /api/reviews",
          `示例：curl http://localhost:${svc.port ?? 8787}/api/users/u-lin/brief`,
        ].join("\n"));
      }

      return sendJson(404, { error: { code: "NOT_FOUND", message: `无此路由：${req.method} ${pathname}` } });
    } catch (err) {
      if (err instanceof DomainError) {
        return sendJson(400, { error: { code: err.code, message: err.message, details: err.details } });
      }
      console.error("[server error]", err);
      return sendJson(500, { error: { code: "INTERNAL", message: err.message } });
    }
  });
}
