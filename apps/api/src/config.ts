import { z } from "zod";

const ConfigSchema = z.object({
  DATABASE_URL: z.string().url(),
  HOST: z.string().default("0.0.0.0"),
  PORT: z.coerce.number().int().positive().default(3000),
  WORKER_PORT: z.coerce.number().int().positive().default(9091),
  LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"]).default("info"),
  RATE_LIMIT_PER_MINUTE: z.coerce.number().int().positive().default(600),
  TRUST_PROXY: z.stringbool().default(false),
  /** Per API key, for imports and "fetch now": both start work for the worker. */
  WRITE_RATE_LIMIT_PER_MINUTE: z.coerce.number().int().positive().default(60),
  /** Feeds and webhooks on private or plain-http addresses. Only for the demo and tests: it allows calls into your own network. */
  ALLOW_PRIVATE_URLS: z.stringbool().default(false),
  FETCH_TIMEOUT_MS: z.coerce.number().int().min(1000).default(15_000),
  /** A feed or webhook reply above this is cut off. */
  FETCH_MAX_BYTES: z.coerce.number().int().min(10_000).default(5_000_000),
  /** Recent items checked when a vendor is added. */
  BACKFILL_DAYS: z.coerce.number().int().min(0).max(365).default(90),
  /** With an Anthropic API key, Claude judges whether an item reports an incident at the vendor. Without it, rules do. */
  ANTHROPIC_API_KEY: z.string().optional(),
  /** Changed in tests only. */
  ANTHROPIC_BASE_URL: z.url().optional(),
  MODEL: z.string().default("claude-opus-5-5"),
  LLM_TIMEOUT_MS: z.coerce.number().int().min(1000).default(60_000),
  /** Feeds fetched and items judged at the same time. */
  WORKER_CONCURRENCY: z.coerce.number().int().min(1).max(32).default(4),
  JOB_MAX_ATTEMPTS: z.coerce.number().int().min(1).max(10).default(3),
  POLL_INTERVAL_MS: z.coerce.number().int().min(50).default(1000),
  DB_POOL_MAX: z.coerce.number().int().min(1).max(100).default(10),
  /** Server-side cap per SQL statement; a runaway query fails instead of holding a connection. */
  DB_STATEMENT_TIMEOUT_MS: z.coerce.number().int().min(100).default(10_000),
  /** Hard deadline for graceful shutdown before the process exits non-zero. */
  SHUTDOWN_TIMEOUT_MS: z.coerce.number().int().min(1000).default(15_000),
  /** Comma-separated browser origins allowed by CORS; unset means no cross-origin access. */
  CORS_ORIGINS: z
    .string()
    .default("")
    .transform((s) =>
      s
        .split(",")
        .map((o) => o.trim())
        .filter(Boolean),
    )
    .pipe(z.array(z.url())),
  /** Error tracking is off unless a Sentry DSN is set. */
  SENTRY_DSN: z.url().optional(),
  APP_ENV: z.enum(["development", "staging", "production"]).default("development"),
  /** Release identifier for error tracking; CI sets it to the git SHA. */
  GIT_SHA: z.string().max(64).optional(),
});

export type Config = z.infer<typeof ConfigSchema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  // Compose passes unset optional variables as "", which must mean "not configured".
  const parsed = ConfigSchema.safeParse(Object.fromEntries(Object.entries(env).filter(([, v]) => v !== "")));
  if (!parsed.success) throw new Error(`Invalid configuration: ${z.prettifyError(parsed.error)}`);
  return parsed.data;
}
