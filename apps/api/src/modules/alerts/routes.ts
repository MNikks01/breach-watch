import express, { Router, type RequestHandler } from "express";
import { z } from "zod";
import { IdParams, line } from "../../lib/params.js";
import { assertSafeUrl, HttpError } from "../../lib/safe-http.js";
import type { SettingsRepository } from "../settings/repository.js";
import { STATUSES, type AlertRepository, type Decision } from "./repository.js";

const ListQuery = z.object({
  status: z.enum(STATUSES).default("new"),
  vendorId: z.coerce.number().int().positive().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  before: z.coerce.number().int().positive().optional(),
});
const Note = z.object({ note: line(500).optional() });
const Webhook = z.object({ webhookUrl: z.url().max(2000).nullable() });

export function alertRoutes(deps: {
  repo: AlertRepository;
  settings: SettingsRepository;
  authenticate: RequestHandler;
  allowPrivate: boolean;
}): Router {
  const { repo, settings, authenticate } = deps;
  const router = Router();
  const json = express.json({ limit: "10kb" });

  router.get("/v1/summary", authenticate, async (_req, res) => void res.json({ alerts: await repo.counts(res.locals.apiKeyId!) }));
  router.get("/v1/alerts", authenticate, async (req, res) => {
    const q = ListQuery.parse(req.query);
    const alerts = await repo.list(res.locals.apiKeyId!, q);
    res.json({ alerts, next: alerts.length === q.limit ? alerts.at(-1)!.id : null });
  });
  router.get("/v1/alerts/:id", authenticate, async (req, res) => {
    const alert = await repo.get(res.locals.apiKeyId!, IdParams.parse(req.params).id);
    if (!alert) return void res.status(404).json({ error: "Alert not found" });
    res.json(alert);
  });
  for (const [path, to] of [
    ["acknowledge", "acknowledged"],
    ["dismiss", "dismissed"],
  ] as const satisfies [string, Decision][])
    router.post(`/v1/alerts/:id/${path}`, authenticate, json, async (req, res) => {
      const { note } = Note.parse(req.body ?? {});
      const result = await repo.decide(res.locals.apiKeyId!, IdParams.parse(req.params).id, to, note ?? null);
      if (result === "missing") return void res.status(404).json({ error: "Alert not found" });
      if (result === "closed") return void res.status(409).json({ error: `The alert cannot be ${to} now` });
      res.json(result);
    });

  router.get("/v1/settings", authenticate, async (_req, res) => void res.json(await settings.get(res.locals.apiKeyId!)));
  router.put("/v1/settings", authenticate, json, async (req, res) => {
    const { webhookUrl } = Webhook.parse(req.body);
    if (webhookUrl !== null)
      try {
        await assertSafeUrl(webhookUrl, deps.allowPrivate);
      } catch (err) {
        if (err instanceof HttpError) return void res.status(400).json({ error: `The webhook URL ${err.message}` });
        throw err;
      }
    // The signing secret is shown once, here.
    res.json(await settings.setWebhook(res.locals.apiKeyId!, webhookUrl));
  });
  return router;
}
