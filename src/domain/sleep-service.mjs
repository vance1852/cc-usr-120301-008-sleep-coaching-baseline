// SleepService：装配本地存储、消息入口、语义摄取与领域办理服务。
// CLI 演示、HTTP API、测试都通过这一个门面使用。

import { Store } from "../store/store.mjs";
import { MessageInbox, JsonlSink } from "../ingest/inbox.mjs";
import { IngestService } from "../ingest/ingest-service.mjs";
import { PhaseService } from "../domain/phases.mjs";
import { BaselineService } from "../domain/baselines.mjs";
import { PlanService } from "../domain/plans.mjs";
import { ReviewService } from "../domain/review.mjs";
import { renderBrief } from "../domain/report-text.mjs";
import { feedbackListForSpotlights } from "../domain/feedback.mjs";

export class SleepService {
  constructor(options = {}) {
    this.store = new Store();
    this.phases = new PhaseService(this.store);
    this.baselines = new BaselineService(this.store);
    this.plans = new PlanService(this.store, this.baselines);
    this.reviews = new ReviewService(this.store, this.baselines, this.plans);
    this.sink = options.jsonlPath ? new JsonlSink(options.jsonlPath) : null;
    this.ingest = new IngestService(this.store, { phases: this.phases });
    this.inbox = new MessageInbox(this.store, {
      sink: this.sink,
      onAccepted: (env) => this.ingest.handle(env),
    });
  }

  seedMasterData(data) {
    this.ingest.seedMasterData(data);
    return this;
  }

  /** 投递一个信封：先去重/校验，再语义处理。返回 inbox 结果。 */
  processEnvelope(envelope) {
    return this.inbox.submit(envelope);
  }

  processEnvelopes(envelopes) {
    return envelopes.map((env) => this.processEnvelope(env));
  }

  /** 生成某用户的解释 Brief（会先重算基线进度）。 */
  brief(userId, at) {
    return this.reviews.buildBrief(userId, at);
  }

  renderReport(userId, at, spotlights = []) {
    const brief = this.brief(userId, at);
    const feedbacks = feedbackListForSpotlights(spotlights, { store: this.store, baselines: this.baselines });
    return renderBrief(brief, { spotlights: feedbacks });
  }

  /** 运行一次正式复盘并返回不可变 review。 */
  runReview(userId, at, title) {
    return this.reviews.runReview(userId, at, { title });
  }

  snapshot() {
    return this.store.exportSnapshot();
  }
}
