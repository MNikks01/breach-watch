"use client";

import { useRouter } from "next/navigation";
import { useActionState, useEffect, useState, type ReactNode } from "react";
import { box, button, input, quiet } from "@/lib/styles";
import { addFeed, addVendors, decideAlert, saveWebhook, type FormState } from "./actions";

const initial: FormState = { error: null };
const wide = `${input} w-full`;
const Field = ({ name, children }: { name: string; children: ReactNode }) => (
  <label className="flex min-w-0 flex-col gap-1 text-sm">
    {name}
    {children}
  </label>
);
const Submit = ({
  pending,
  state,
  look = button,
  children,
}: {
  pending: boolean;
  state: FormState;
  look?: string;
  children: ReactNode;
}) => (
  <div className="flex flex-wrap items-center gap-3">
    <button disabled={pending} className={look}>
      {pending ? "Working…" : children}
    </button>
    <p role="status" className="min-w-0 text-sm break-words">
      {state.done ? <span className="text-emerald-700 dark:text-emerald-400">{state.done}. </span> : null}
      {state.error ? <span className="text-red-700 dark:text-red-400">{state.error}</span> : null}
    </p>
  </div>
);
// React resets a form once its action returns, so what was typed is kept here in case the action was refused.
const useText = (first = "") => {
  const [value, set] = useState(first);
  return { value, onChange: (e: { target: { value: string } }) => set(e.target.value) };
};

/** Reloads the server-rendered page on an interval, so new alerts show up by themselves. */
export function AutoRefresh({ seconds }: { seconds: number }) {
  const router = useRouter();
  useEffect(() => {
    const t = setInterval(() => router.refresh(), seconds * 1000);
    return () => clearInterval(t);
  }, [router, seconds]);
  return null;
}

export function VendorForm() {
  const [state, action, pending] = useActionState(addVendors, initial);
  const text = useText();
  return (
    <form action={action} className={box}>
      <Field name="Vendors, one per line: name, domains, criticality, owner">
        <textarea
          name="vendors"
          rows={4}
          required
          className={`${wide} font-mono`}
          placeholder={"Acme Payroll, acmepay.com, critical, Priya\nGlobex, globex.io globex.com, high"}
          {...text}
        />
      </Field>
      <Submit pending={pending} state={state}>
        Add vendors
      </Submit>
    </form>
  );
}

export function FeedForm() {
  const [state, action, pending] = useActionState(addFeed, initial);
  const [name, url] = [useText(), useText()];
  return (
    <form action={action} className={`${box} grid gap-3 sm:grid-cols-[8rem_1fr_2fr_6rem]`}>
      <Field name="Kind">
        <select name="kind" className={input} defaultValue="rss">
          <option value="rss">RSS or Atom</option>
          <option value="hibp">Have I Been Pwned</option>
        </select>
      </Field>
      <Field name="Name">
        <input name="name" required maxLength={120} className={wide} {...name} />
      </Field>
      <Field name="URL">
        <input name="url" type="url" required className={wide} placeholder="https://" {...url} />
      </Field>
      <Field name="Every (min)">
        <input name="intervalMinutes" type="number" min={5} max={1440} defaultValue={30} className={wide} />
      </Field>
      <div className="sm:col-span-4">
        <Submit pending={pending} state={state}>
          Add feed
        </Submit>
      </div>
    </form>
  );
}

export function DecideForm({ id, canAcknowledge }: { id: number; canAcknowledge: boolean }) {
  const [state, action, pending] = useActionState(decideAlert, initial);
  const note = useText();
  return (
    <form action={action} className={box}>
      <input type="hidden" name="id" value={id} />
      <Field name="Note (optional)">
        <input name="note" maxLength={500} className={wide} placeholder="Called their security team" {...note} />
      </Field>
      <div className="flex flex-wrap items-center gap-3">
        {canAcknowledge ? (
          <button name="action" value="acknowledge" disabled={pending} className={button}>
            Acknowledge
          </button>
        ) : null}
        <button name="action" value="dismiss" disabled={pending} className={quiet}>
          Dismiss
        </button>
        <p role="status" className="text-sm">
          {state.done ? <span className="text-emerald-700 dark:text-emerald-400">{state.done}.</span> : null}
          {state.error ? <span className="text-red-700 dark:text-red-400">{state.error}</span> : null}
        </p>
      </div>
    </form>
  );
}

export function WebhookForm({ url }: { url: string | null }) {
  const [state, action, pending] = useActionState(saveWebhook, initial);
  const text = useText(url ?? "");
  return (
    <form action={action} className={box}>
      <Field name="Webhook URL (HTTPS). Leave empty to stop sending.">
        <input name="webhookUrl" type="url" className={wide} placeholder="https://hooks.example.com/vendor-alerts" {...text} />
      </Field>
      <Submit pending={pending} state={state}>
        Save
      </Submit>
      {state.secret ? (
        <p className="text-sm">
          Signing secret, shown once: <code className="break-all">{state.secret}</code>
        </p>
      ) : null}
    </form>
  );
}
