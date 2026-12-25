import Link from "next/link";
import type { ReactNode } from "react";
import type { Status } from "@/lib/api";

/** Shared table pieces, so every page's tables look the same. */
export function Table({ head, children, empty }: { head: ReactNode[]; children: ReactNode; empty?: ReactNode }) {
  return (
    <div className="overflow-x-auto rounded-lg border border-zinc-200 dark:border-zinc-800">
      <table className="w-full text-left text-sm">
        <thead className="bg-zinc-50 text-zinc-600 dark:bg-zinc-900 dark:text-zinc-400">
          <tr>
            {head.map((h, i) => (
              <th key={i} className="px-4 py-3 font-medium">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-zinc-200 dark:divide-zinc-800">{empty ?? children}</tbody>
      </table>
    </div>
  );
}

export const Td = ({ children, className = "" }: { children: ReactNode; className?: string }) => (
  <td className={`px-4 py-3 align-top ${className}`}>{children}</td>
);

export function Empty({ cols, children }: { cols: number; children: ReactNode }) {
  return (
    <tr>
      <td colSpan={cols} className="px-4 py-8 text-center text-zinc-600 dark:text-zinc-400">
        {children}
      </td>
    </tr>
  );
}

const tones = {
  good: "bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300",
  bad: "bg-red-100 text-red-800 dark:bg-red-950 dark:text-red-300",
  neutral: "bg-zinc-100 text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300",
  warn: "bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-300",
};
export const Badge = ({ tone, children }: { tone: keyof typeof tones; children: ReactNode }) => (
  <span className={`inline-block rounded px-2 py-0.5 text-xs font-medium ${tones[tone]}`}>{children}</span>
);

const STATUS: Record<Status, { tone: keyof typeof tones; text: string }> = {
  judging: { tone: "neutral", text: "Judging" },
  new: { tone: "bad", text: "Open" },
  acknowledged: { tone: "warn", text: "Acknowledged" },
  dismissed: { tone: "neutral", text: "Dismissed" },
  mention: { tone: "neutral", text: "Mention" },
};
export const StatusBadge = ({ status }: { status: Status }) => <Badge tone={STATUS[status].tone}>{STATUS[status].text}</Badge>;
const VERDICT = { incident: ["bad", "Incident"], possible: ["warn", "Possible"], mention: ["neutral", "Mention"] } as const;
export const VerdictBadge = ({ verdict }: { verdict: keyof typeof VERDICT | null }) =>
  verdict ? <Badge tone={VERDICT[verdict][0]}>{VERDICT[verdict][1]}</Badge> : null;
const CRITICALITY = { critical: "bad", high: "warn", normal: "neutral" } as const;
export const CriticalityBadge = ({ level }: { level: keyof typeof CRITICALITY }) => <Badge tone={CRITICALITY[level]}>{level}</Badge>;

export const Pages = ({ page, size, total, href }: { page: number; size: number; total: number; href: (page: number) => string }) => (
  <nav aria-label="Pages" className="flex gap-4 text-sm">
    {page > 1 ? <Link href={href(page - 1)}>Previous</Link> : null}
    {page * size < total ? <Link href={href(page + 1)}>Next</Link> : null}
  </nav>
);
export const pageOf = (value: string | undefined) => Math.max(1, Math.min(1000, Number.parseInt(value ?? "1", 10) || 1));

export const NeedsKey = () => (
  <p className="text-zinc-600">Set WEB_API_KEY to your team&apos;s API key (node dist/keys.js web) and restart the web app.</p>
);
