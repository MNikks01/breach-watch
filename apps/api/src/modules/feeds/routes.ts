import express, { Router, type RequestHandler } from "express";
import { z } from "zod";
import { IdParams, line } from "../../lib/params.js";
import { assertSafeUrl, HttpError } from "../../lib/safe-http.js";
import type { FeedRepository } from "./repository.js";

const FeedBody = z.object({
  kind: z.enum(["rss", "hibp"]),
  name: line(120),
  url: z.url().max(2000),
  intervalMinutes: z.number().int().min(5).max(1440).default(30),
});

export function feedRoutes(deps: {
  repo: FeedRepository;
  authenticate: RequestHandler;
  limit: RequestHandler;
  idempotent: RequestHandler;
  allowPrivate: boolean;
}): Router {
  const { repo, authenticate, limit, idempotent } = deps;
  const router = Router();
  const missing = { error: "Feed not found" };

  router.get("/v1/feeds", authenticate, async (_req, res) => void res.json({ feeds: await repo.list(res.locals.apiKeyId!) }));
  router.post("/v1/feeds", authenticate, limit, express.json({ limit: "10kb" }), idempotent, async (req, res) => {
    const body = FeedBody.parse(req.body);
    try {
      // Checked here and again at every connect, since the host can change where it points.
      await assertSafeUrl(body.url, deps.allowPrivate);
    } catch (err) {
      if (err instanceof HttpError) return void res.status(400).json({ error: `The feed URL ${err.message}` });
      throw err;
    }
    const feed = await repo.create(res.locals.apiKeyId!, body);
    if (feed === "taken") return void res.status(409).json({ error: "This feed is already on the list" });
    res.status(201).json(feed);
  });
  router.post("/v1/feeds/:id/fetch", authenticate, limit, async (req, res) => {
    if (!(await repo.fetchNow(res.locals.apiKeyId!, IdParams.parse(req.params).id))) return void res.status(404).json(missing);
    res.status(202).json({ status: "queued" });
  });
  router.delete("/v1/feeds/:id", authenticate, async (req, res) => {
    if (!(await repo.remove(res.locals.apiKeyId!, IdParams.parse(req.params).id))) return void res.status(404).json(missing);
    res.status(204).end();
  });
  return router;
}
