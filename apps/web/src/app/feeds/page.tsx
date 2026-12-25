import type { Metadata } from "next";
import { apiGet, configured, FeedListSchema } from "@/lib/api";
import { plural, when } from "@/lib/format";
import { quiet } from "@/lib/styles";
import { fetchFeed, removeFeed } from "../actions";
import { FeedForm } from "../forms";
import { Badge, Empty, NeedsKey, Table, Td } from "../ui";

export const metadata: Metadata = { title: "Feeds" };

export default async function Feeds() {
  if (!configured()) return <NeedsKey />;
  const feeds = (await apiGet("/v1/feeds", FeedListSchema))?.feeds ?? [];
  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-semibold">Feeds</h1>
      <p className="text-sm text-zinc-600 dark:text-zinc-400">
        Breach lists and security news, fetched on a schedule. Have I Been Pwned&apos;s list is at
        https://haveibeenpwned.com/api/v3/breaches.
      </p>
      <FeedForm />
      <Table
        head={["Feed", "Every", "Last fetched", "Stories", ""]}
        {...(feeds.length ? {} : { empty: <Empty cols={5}>No feeds yet.</Empty> })}
      >
        {feeds.map((f) => (
          <tr key={f.id}>
            <Td className="min-w-56 break-all">
              <span className="font-medium">{f.name}</span> <Badge tone="neutral">{f.kind === "hibp" ? "breach list" : "news"}</Badge>
              <span className="block text-xs text-zinc-600 dark:text-zinc-400">{f.url}</span>
            </Td>
            <Td className="whitespace-nowrap">{f.intervalMinutes} min</Td>
            <Td className="text-xs">
              {f.lastOkAt ? when(f.lastOkAt) : "Not yet"}
              {f.lastError ? <span className="block text-red-700 dark:text-red-400">Last try failed: {f.lastError}</span> : null}
            </Td>
            <Td className="tabular-nums">{plural(f.itemsSeen, "story", "stories")}</Td>
            <Td className="whitespace-nowrap">
              <form action={fetchFeed} className="inline">
                <input type="hidden" name="id" value={f.id} />
                <button className={quiet}>Fetch now</button>
              </form>{" "}
              <form action={removeFeed} className="inline">
                <input type="hidden" name="id" value={f.id} />
                <button className={quiet} aria-label={`Remove ${f.name}`}>
                  Remove
                </button>
              </form>
            </Td>
          </tr>
        ))}
      </Table>
    </div>
  );
}
