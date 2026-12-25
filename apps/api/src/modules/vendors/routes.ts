import express, { Router, type RequestHandler } from "express";
import { z } from "zod";
import { IdParams, line, PageQuery } from "../../lib/params.js";
import { CRITICALITIES, type VendorRepository } from "./repository.js";

const Domain = z
  .string()
  .trim()
  .toLowerCase()
  .transform((d) =>
    d
      .replace(/^https?:\/\//, "")
      .replace(/^www\./, "")
      .replace(/\/.*$/, ""),
  )
  .pipe(z.string().regex(/^(?=.{3,253}$)([a-z0-9-]+\.)+[a-z]{2,63}$/, "is not a domain such as example.com"));
export const VendorBody = z.object({
  name: line(120),
  domains: z
    .array(Domain)
    .max(20)
    .default([])
    .transform((d) => [...new Set(d)]),
  aliases: z.array(line(120)).max(20).default([]),
  criticality: z.enum(CRITICALITIES).default("normal"),
  owner: z.union([line(120), z.literal("")]).default(""),
});
const Import = z.object({ vendors: z.array(VendorBody).min(1).max(1000) });
const ListQuery = PageQuery.extend({ q: line(100).optional() });

export function vendorRoutes(deps: {
  repo: VendorRepository;
  authenticate: RequestHandler;
  limit: RequestHandler;
  idempotent: RequestHandler;
}): Router {
  const { repo, authenticate, limit, idempotent } = deps;
  const router = Router();
  const json = express.json({ limit: "10kb" });
  const missing = { error: "Vendor not found" };

  router.get("/v1/vendors", authenticate, async (req, res) => {
    const q = ListQuery.parse(req.query);
    res.json({ ...(await repo.list(res.locals.apiKeyId!, q)), limit: q.limit, offset: q.offset });
  });
  router.post("/v1/vendors", authenticate, json, idempotent, async (req, res) => {
    const [vendor] = await repo.add(res.locals.apiKeyId!, [VendorBody.parse(req.body)]);
    if (!vendor) return void res.status(409).json({ error: "A vendor with this name is already on the list" });
    res.status(201).json(vendor);
  });
  // A whole vendor list at once, for example exported from a spreadsheet. Names already on the list are skipped.
  router.post("/v1/vendors/import", authenticate, limit, express.json({ limit: "512kb" }), idempotent, async (req, res) => {
    const { vendors } = Import.parse(req.body);
    const added = await repo.add(res.locals.apiKeyId!, vendors);
    res.status(201).json({ added: added.length, skipped: vendors.length - added.length });
  });
  router.get("/v1/vendors/:id", authenticate, async (req, res) => {
    const vendor = await repo.get(res.locals.apiKeyId!, IdParams.parse(req.params).id);
    if (!vendor) return void res.status(404).json(missing);
    res.json(vendor);
  });
  router.put("/v1/vendors/:id", authenticate, json, async (req, res) => {
    const result = await repo.update(res.locals.apiKeyId!, IdParams.parse(req.params).id, VendorBody.parse(req.body));
    if (result === "missing") return void res.status(404).json(missing);
    if (result === "taken") return void res.status(409).json({ error: "A vendor with this name is already on the list" });
    res.json(result);
  });
  router.delete("/v1/vendors/:id", authenticate, async (req, res) => {
    if (!(await repo.remove(res.locals.apiKeyId!, IdParams.parse(req.params).id))) return void res.status(404).json(missing);
    res.status(204).end();
  });
  return router;
}
