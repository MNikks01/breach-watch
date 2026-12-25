"use server";

import { revalidatePath } from "next/cache";
import { apiDelete, apiPost, apiPut, Id, ImportedSchema, WebhookSavedSchema } from "@/lib/api";
import { plural, vendorLines } from "@/lib/format";

export type FormState = { error: string | null; done?: string; secret?: string };

const field = (form: FormData, name: string) => {
  const v = form.get(name);
  return typeof v === "string" ? v.trim() : "";
};
const fail = (error: string): FormState => ({ error });
const refresh = () => revalidatePath("/", "layout");

export async function addVendors(_prev: FormState, form: FormData): Promise<FormState> {
  const vendors = vendorLines(field(form, "vendors"));
  if (!vendors.length) return fail("Write one vendor per line");
  const res = await apiPost("/v1/vendors/import", { vendors });
  if (!res.ok) return fail(res.error);
  refresh();
  const { added, skipped } = ImportedSchema.parse(res.data);
  return { error: null, done: `${plural(added, "vendor")} added${skipped ? `, ${skipped} already on the list` : ""}` };
}

export async function removeVendor(form: FormData): Promise<void> {
  await apiDelete(`/v1/vendors/${Id.parse(form.get("id"))}`);
  refresh();
}

export async function addFeed(_prev: FormState, form: FormData): Promise<FormState> {
  const res = await apiPost("/v1/feeds", {
    kind: field(form, "kind"),
    name: field(form, "name"),
    url: field(form, "url"),
    intervalMinutes: Number(field(form, "intervalMinutes") || 30),
  });
  if (!res.ok) return fail(res.error);
  refresh();
  return { error: null, done: "Feed added" };
}

export async function fetchFeed(form: FormData): Promise<void> {
  await apiPost(`/v1/feeds/${Id.parse(form.get("id"))}/fetch`, {});
  refresh();
}

export async function removeFeed(form: FormData): Promise<void> {
  await apiDelete(`/v1/feeds/${Id.parse(form.get("id"))}`);
  refresh();
}

export async function decideAlert(_prev: FormState, form: FormData): Promise<FormState> {
  const action = field(form, "action") === "dismiss" ? "dismiss" : "acknowledge";
  const note = field(form, "note");
  const res = await apiPost(`/v1/alerts/${Id.parse(form.get("id"))}/${action}`, note ? { note } : {});
  if (!res.ok) return fail(res.error);
  refresh();
  return { error: null, done: action === "dismiss" ? "Dismissed" : "Acknowledged" };
}

export async function saveWebhook(_prev: FormState, form: FormData): Promise<FormState> {
  const url = field(form, "webhookUrl");
  const res = await apiPut("/v1/settings", { webhookUrl: url || null });
  if (!res.ok) return fail(res.error);
  refresh();
  const { secret } = WebhookSavedSchema.parse(res.data);
  return secret ? { error: null, done: "Saved", secret } : { error: null, done: "Webhook removed" };
}
