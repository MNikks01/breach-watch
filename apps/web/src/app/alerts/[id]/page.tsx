import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { AlertSchema, apiGet, configured, Id } from "@/lib/api";
import { when } from "@/lib/format";
import { DecideForm } from "../../forms";
import { CriticalityBadge, NeedsKey, StatusBadge, VerdictBadge } from "../../ui";

export const metadata: Metadata = { title: "Alert" };

/** Only web links are shown as links: a feed could carry any URL. */
const safeLink = (link: string | null) => (link && /^https?:\/\//.test(link) ? link : null);

export default async function AlertPage({ params }: { params: Promise<{ id: string }> }) {
  if (!configured()) return <NeedsKey />;
  const id = Id.safeParse((await params).id);
  if (!id.success) notFound();
  const alert = await apiGet(`/v1/alerts/${id.data}`, AlertSchema);
  if (!alert) notFound();
  const link = safeLink(alert.item.link);
  const open = alert.status === "new" || alert.status === "acknowledged";
  return (
    <div className="max-w-3xl space-y-6">
      <Link href="/" className="text-sm underline">
        All alerts
      </Link>
      <div className="space-y-2">
        <div className="flex flex-wrap items-center gap-2">
          <StatusBadge status={alert.status} />
          <VerdictBadge verdict={alert.verdict} />
          <CriticalityBadge level={alert.vendor.criticality} />
        </div>
        <h1 className="text-2xl font-semibold break-words">{alert.item.title}</h1>
        <p className="text-sm text-zinc-600 dark:text-zinc-400">
          {alert.vendor.name}
          {alert.vendor.owner ? `, owned by ${alert.vendor.owner}` : ""}. Matched on its {alert.matchedOn} in {alert.item.feed}
          {alert.item.publishedAt ? `, published ${when(alert.item.publishedAt)}` : ""}.
        </p>
      </div>
      <section className="space-y-1">
        <h2 className="font-semibold">Why it was flagged</h2>
        <p>{alert.reason}</p>
        <p className="text-xs text-zinc-600 dark:text-zinc-400">
          {alert.judgedBy === "claude" ? "Judged by Claude." : "Judged by keyword rules."}
        </p>
      </section>
      <section className="space-y-1">
        <h2 className="font-semibold">The story</h2>
        <p className="text-sm break-words whitespace-pre-line">{alert.item.summary || "No summary in the feed."}</p>
        {link ? (
          <a href={link} rel="noopener noreferrer nofollow" target="_blank" className="text-sm underline">
            Read the source
          </a>
        ) : null}
      </section>
      {alert.note ? (
        <p className="text-sm">
          <span className="font-semibold">Note:</span> {alert.note}
        </p>
      ) : null}
      {open ? <DecideForm id={alert.id} canAcknowledge={alert.status === "new"} /> : null}
    </div>
  );
}
