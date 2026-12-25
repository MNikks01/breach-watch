import Link from "next/link";
import { AlertListSchema, apiGet, configured, STATUSES, SummarySchema, type Status } from "@/lib/api";
import { when } from "@/lib/format";
import { AutoRefresh } from "./forms";
import { CriticalityBadge, Empty, NeedsKey, StatusBadge, Table, Td, VerdictBadge } from "./ui";

const PAGE = 25;
const TABS = [
  ["new", "Open"],
  ["acknowledged", "Acknowledged"],
  ["dismissed", "Dismissed"],
  ["mention", "Mentions"],
] as const;

export default async function Alerts({ searchParams }: { searchParams: Promise<{ status?: string; before?: string; vendor?: string }> }) {
  if (!configured()) return <NeedsKey />;
  const q = await searchParams;
  const status = STATUSES.find((s) => s === q.status) ?? "new";
  const before = /^\d{1,15}$/.test(q.before ?? "") ? `&before=${q.before}` : "";
  const vendor = /^\d{1,15}$/.test(q.vendor ?? "") ? `&vendorId=${q.vendor}` : "";
  const [list, summary] = await Promise.all([
    apiGet(`/v1/alerts?status=${status}&limit=${PAGE}${before}${vendor}`, AlertListSchema),
    apiGet("/v1/summary", SummarySchema),
  ]);
  const alerts = list?.alerts ?? [];
  const counts: Partial<Record<Status, number>> = summary?.alerts ?? {};
  return (
    <div className="space-y-6">
      <AutoRefresh seconds={10} />
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h1 className="text-2xl font-semibold">Vendor alerts</h1>
        {counts.judging ? <p className="text-sm text-zinc-600 dark:text-zinc-400">{counts.judging} stories being judged…</p> : null}
      </div>
      <nav aria-label="Filter" className="flex flex-wrap gap-4 text-sm">
        {TABS.map(([value, text]) => (
          <Link
            key={value}
            href={`/?status=${value}${vendor ? `&vendor=${q.vendor}` : ""}`}
            aria-current={value === status ? "page" : undefined}
            className={value === status ? "font-semibold" : "text-zinc-600 hover:underline dark:text-zinc-400"}
          >
            {text} ({counts[value] ?? 0})
          </Link>
        ))}
      </nav>
      <Table
        head={["Vendor", "What happened", "Verdict", "Seen", "Status"]}
        {...(alerts.length
          ? {}
          : { empty: <Empty cols={5}>{status === "new" ? "No open alerts. Your vendors are quiet." : "Nothing here."}</Empty> })}
      >
        {alerts.map((a) => (
          <tr key={a.id}>
            <Td className="whitespace-nowrap">
              <span className="font-medium">{a.vendor.name}</span>
              <span className="mt-1 block">
                <CriticalityBadge level={a.vendor.criticality} />
              </span>
            </Td>
            <Td className="min-w-64 break-words">
              <Link href={`/alerts/${a.id}`} className="font-medium underline-offset-2 hover:underline">
                {a.item.title}
              </Link>
              <span className="block text-xs text-zinc-600 dark:text-zinc-400">{a.reason}</span>
            </Td>
            <Td>
              <VerdictBadge verdict={a.verdict} />
              <span className="mt-1 block text-xs text-zinc-600 dark:text-zinc-400">
                {a.judgedBy === "claude" ? "by Claude" : "by rules"}
              </span>
            </Td>
            <Td className="whitespace-nowrap text-xs">{when(a.createdAt)}</Td>
            <Td>
              <StatusBadge status={a.status} />
            </Td>
          </tr>
        ))}
      </Table>
      {list?.next ? (
        <Link href={`/?status=${status}&before=${list.next}${vendor ? `&vendor=${q.vendor}` : ""}`} className="text-sm underline">
          Older alerts
        </Link>
      ) : null}
    </div>
  );
}
