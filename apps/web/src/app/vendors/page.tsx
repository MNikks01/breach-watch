import type { Metadata } from "next";
import Link from "next/link";
import { apiGet, configured, VendorListSchema } from "@/lib/api";
import { plural } from "@/lib/format";
import { quiet } from "@/lib/styles";
import { removeVendor } from "../actions";
import { VendorForm } from "../forms";
import { CriticalityBadge, Empty, NeedsKey, pageOf, Pages, Table, Td } from "../ui";

export const metadata: Metadata = { title: "Vendors" };
const PAGE = 50;

export default async function Vendors({ searchParams }: { searchParams: Promise<{ page?: string; q?: string }> }) {
  if (!configured()) return <NeedsKey />;
  const sp = await searchParams;
  const page = pageOf(sp.page);
  const q = (sp.q ?? "").trim().slice(0, 100);
  const search = q ? `&q=${encodeURIComponent(q)}` : "";
  const list = await apiGet(`/v1/vendors?limit=${PAGE}&offset=${(page - 1) * PAGE}${search}`, VendorListSchema);
  const { vendors, total } = list ?? { vendors: [], total: 0 };
  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-semibold">Vendors</h1>
      <p className="text-sm text-zinc-600 dark:text-zinc-400">
        Every story in your feeds is checked against these names and domains. Adding a vendor also checks the last 90 days.
      </p>
      <VendorForm />
      <form className="flex gap-2 text-sm">
        <input
          name="q"
          defaultValue={q}
          placeholder="Search name or domain"
          className="rounded-md border border-zinc-300 px-2 py-1 dark:border-zinc-700"
        />
        <button className={quiet}>Search</button>
        <span className="self-center text-zinc-600 dark:text-zinc-400">{plural(total, "vendor")}</span>
      </form>
      <Table
        head={["Vendor", "Domains", "Criticality", "Owner", "Open alerts", ""]}
        {...(vendors.length ? {} : { empty: <Empty cols={6}>No vendors yet.</Empty> })}
      >
        {vendors.map((v) => (
          <tr key={v.id}>
            <Td className="font-medium">{v.name}</Td>
            <Td className="text-xs break-all">{v.domains.join(", ") || "None: matched by name only"}</Td>
            <Td>
              <CriticalityBadge level={v.criticality} />
            </Td>
            <Td>{v.owner}</Td>
            <Td className="tabular-nums">
              {v.openAlerts ? (
                <Link href={`/?vendor=${v.id}`} className="underline">
                  {v.openAlerts}
                </Link>
              ) : (
                0
              )}
            </Td>
            <Td>
              <form action={removeVendor}>
                <input type="hidden" name="id" value={v.id} />
                <button className={quiet} aria-label={`Stop watching ${v.name}`}>
                  Remove
                </button>
              </form>
            </Td>
          </tr>
        ))}
      </Table>
      <Pages page={page} size={PAGE} total={total} href={(p) => `/vendors?page=${p}${search}`} />
    </div>
  );
}
