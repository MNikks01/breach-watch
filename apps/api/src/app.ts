import type pg from "pg";
import type { Config } from "./config.js";
import { bearerAuth, createBaseApp, finish, perMinute } from "./lib/http.js";
import { idempotency } from "./lib/idempotency.js";
import { createMetrics, type Metrics } from "./lib/metrics.js";
import { AlertRepository } from "./modules/alerts/repository.js";
import { alertRoutes } from "./modules/alerts/routes.js";
import { ApiKeyRepository } from "./modules/auth/repository.js";
import { FeedRepository } from "./modules/feeds/repository.js";
import { feedRoutes } from "./modules/feeds/routes.js";
import { healthRoutes } from "./modules/health/routes.js";
import { SettingsRepository } from "./modules/settings/repository.js";
import { VendorRepository } from "./modules/vendors/repository.js";
import { vendorRoutes } from "./modules/vendors/routes.js";

export interface AppDeps {
  config: Config;
  pool: pg.Pool;
  metrics?: Metrics;
  /** True once shutdown has begun, so readiness fails while in-flight requests drain. */
  isShuttingDown?: () => boolean;
}

/** Composition root: wires modules together. HTTP lives in routes, logic in services, SQL in repositories. */
export function buildApp({ config, pool, metrics = createMetrics(), isShuttingDown = () => false }: AppDeps) {
  const app = createBaseApp({
    logLevel: config.LOG_LEVEL,
    trustProxy: config.TRUST_PROXY,
    corsOrigins: config.CORS_ORIGINS,
    httpDuration: metrics.httpDuration,
  });
  const keys = new ApiKeyRepository(pool);
  const authenticate = bearerAuth((k) => keys.findActiveId(k));
  // Per key, on the routes that make the worker fetch or match.
  const limit = perMinute(config.WRITE_RATE_LIMIT_PER_MINUTE, (_req, res) => `key:${res.locals.apiKeyId}`);
  const idempotent = idempotency(pool);
  const allowPrivate = config.ALLOW_PRIVATE_URLS;

  app.use(healthRoutes({ metrics, isShuttingDown, ping: () => pool.query("SELECT 1") }));
  app.use(perMinute(config.RATE_LIMIT_PER_MINUTE));
  app.use(vendorRoutes({ repo: new VendorRepository(pool), authenticate, limit, idempotent }));
  app.use(feedRoutes({ repo: new FeedRepository(pool), authenticate, limit, idempotent, allowPrivate }));
  app.use(alertRoutes({ repo: new AlertRepository(pool), settings: new SettingsRepository(pool), authenticate, allowPrivate }));
  return finish(app);
}
