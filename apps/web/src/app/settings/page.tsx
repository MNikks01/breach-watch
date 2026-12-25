import type { Metadata } from "next";
import { apiGet, configured, SettingsSchema } from "@/lib/api";
import { WebhookForm } from "../forms";
import { NeedsKey } from "../ui";

export const metadata: Metadata = { title: "Settings" };

export default async function Settings() {
  if (!configured()) return <NeedsKey />;
  const settings = await apiGet("/v1/settings", SettingsSchema);
  return (
    <div className="max-w-3xl space-y-4">
      <h1 className="text-2xl font-semibold">Settings</h1>
      <h2 className="font-semibold">Alerts by webhook</h2>
      <p className="text-sm text-zinc-600 dark:text-zinc-400">
        Every incident or possible incident is posted here as JSON. Check the <code>x-breach-watch-signature</code> header (
        <code>t=…,v1=…</code>, an HMAC-SHA256 of <code>t.body</code>) and drop repeats by <code>x-breach-watch-delivery</code>.
      </p>
      <WebhookForm url={settings?.webhookUrl ?? null} />
    </div>
  );
}
