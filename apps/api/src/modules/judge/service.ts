import type { Logger } from "pino";
import type { Metrics } from "../../lib/metrics.js";
import { backoffMs } from "../../lib/retry.js";
import type { AlertRepository, JudgeJob } from "../alerts/repository.js";
import { LlmError, type Llm } from "./claude.js";
import { judgeByRules } from "./rules.js";

export interface JudgeDeps {
  repo: AlertRepository;
  llm: Llm;
  metrics: Metrics;
  log: Logger;
  maxAttempts: number;
  signal?: AbortSignal;
}

/**
 * Judges one match: Claude when a key is set, the rules otherwise. A model call that keeps failing, or fails for good,
 * falls back to the rules, so an incident is never lost to an outage.
 */
export async function runJudge(job: JudgeJob, d: JudgeDeps): Promise<void> {
  if (d.llm.enabled) {
    try {
      const j = await d.llm.judge(job.story, job.vendor, d.signal);
      d.metrics.llmCalls.inc({ status: "ok" });
      if (await d.repo.judged(job, j, "claude")) d.metrics.judged.inc({ verdict: j.verdict, by: "claude" });
      return;
    } catch (err) {
      if (!(err instanceof LlmError)) throw err;
      d.metrics.llmCalls.inc({ status: "failed" });
      if (d.signal?.aborted) return; // shutting down: the lease runs out and another worker picks it up
      if (err.retryable && job.attempts < d.maxAttempts) {
        d.log.warn({ matchId: job.id, err: err.message }, "model call failed; will retry");
        return d.repo.retryJudging(job, backoffMs(job.attempts));
      }
      d.log.warn({ matchId: job.id, err: err.message }, "model call failed; judging by rules");
    }
  }
  const j = judgeByRules(job.story, job.vendor, job.matchedOn);
  if (await d.repo.judged(job, j, "rules")) d.metrics.judged.inc({ verdict: j.verdict, by: "rules" });
}
