"use client";

import { useRouter } from "next/navigation";
import { useActionState, useEffect, useRef, type ReactNode } from "react";
import { addFaq, addShift, replyToWorker, saveAgency, type FormState } from "./actions";

export const input = "rounded-md border border-zinc-300 bg-transparent px-2 py-1 text-sm dark:border-zinc-700";
export const button =
  "rounded-md bg-zinc-900 px-3 py-1.5 text-sm font-medium text-white disabled:opacity-50 dark:bg-zinc-100 dark:text-zinc-900";
const box = "space-y-3 rounded-lg border border-zinc-200 p-4 dark:border-zinc-800";
const initial: FormState = { error: null, done: 0 };
const FormError = ({ text }: { text: string | null }) => (text ? <p className="text-sm text-red-600">{text}</p> : null);
export const Field = ({ name, children }: { name: string; children: ReactNode }) => (
  <label className="flex flex-col gap-1 text-sm">
    {name}
    {children}
  </label>
);

/** Reloads the server-rendered page on an interval, so the dashboard stays current. */
export function AutoRefresh({ seconds }: { seconds: number }) {
  const router = useRouter();
  useEffect(() => {
    const t = setInterval(() => router.refresh(), seconds * 1000);
    return () => clearInterval(t);
  }, [router, seconds]);
  return null;
}

/** Resets a form after a successful save. */
function useReset(done: number) {
  const ref = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (done) ref.current?.reset();
  }, [done]);
  return ref;
}

export function ReplyForm({ id }: { id: number }) {
  const [state, action, pending] = useActionState(replyToWorker, initial);
  const ref = useReset(state.done);
  return (
    <form ref={ref} action={action} className={box}>
      <input type="hidden" name="id" value={id} />
      <Field name="Message on WhatsApp">
        <textarea name="text" required rows={3} maxLength={1000} className={`${input} w-full`} />
      </Field>
      <div className="flex items-end gap-3">
        <Field name="Your name">
          <input name="by" required maxLength={100} className={`${input} w-48`} />
        </Field>
        <button disabled={pending} className={button}>
          {pending ? "Sending…" : "Send"}
        </button>
      </div>
      <FormError text={state.error} />
    </form>
  );
}

export function AgencyForm({ name, waPhoneNumberId }: { name: string | null; waPhoneNumberId: string | null }) {
  const [state, action, pending] = useActionState(saveAgency, initial);
  return (
    <form action={action} className={box}>
      <h2 className="text-lg font-semibold">Agency</h2>
      <div className="flex flex-wrap items-end gap-3">
        <Field name="Name">
          <input name="name" required maxLength={100} defaultValue={name ?? ""} className={`${input} w-64`} />
        </Field>
        <Field name="WhatsApp phone number ID (from Meta)">
          <input name="waPhoneNumberId" pattern="\d{5,30}" defaultValue={waPhoneNumberId ?? ""} className={`${input} w-56`} />
        </Field>
        <button disabled={pending} className={button}>
          {pending ? "Saving…" : "Save"}
        </button>
        {state.done > 0 && !state.error ? <span className="text-sm text-emerald-700">Saved</span> : null}
      </div>
      <FormError text={state.error} />
    </form>
  );
}

export function FaqForm() {
  const [state, action, pending] = useActionState(addFaq, initial);
  const ref = useReset(state.done);
  return (
    <form ref={ref} action={action} className={box}>
      <h2 className="text-lg font-semibold">Add a question workers ask</h2>
      <Field name="Question">
        <input name="question" required minLength={3} maxLength={500} className={`${input} w-full`} />
      </Field>
      <div className="grid gap-3 md:grid-cols-2">
        <Field name="Answer in English">
          <textarea name="answerEn" required rows={2} maxLength={1000} className={input} />
        </Field>
        <Field name="Answer in Hindi">
          <textarea name="answerHi" required rows={2} maxLength={1000} className={input} />
        </Field>
      </div>
      <Field name="Keywords, comma separated (matched when Claude is off)">
        <input name="keywords" maxLength={800} placeholder="salary, सैलरी, payment" className={`${input} w-full`} />
      </Field>
      <button disabled={pending} className={button}>
        {pending ? "Adding…" : "Add question"}
      </button>
      <FormError text={state.error} />
    </form>
  );
}

export function ShiftForm() {
  const [state, action, pending] = useActionState(addShift, initial);
  const ref = useReset(state.done);
  return (
    <form ref={ref} action={action} className={box}>
      <h2 className="text-lg font-semibold">Add a shift</h2>
      <div className="flex flex-wrap items-end gap-3">
        <Field name="Site">
          <input name="site" required maxLength={100} className={`${input} w-56`} />
        </Field>
        <Field name="Starts (IST)">
          <input name="startsAt" type="datetime-local" required className={input} />
        </Field>
        <Field name="Ends (IST)">
          <input name="endsAt" type="datetime-local" required className={input} />
        </Field>
        <Field name="Workers needed">
          <input name="slots" type="number" required min={1} max={10000} className={`${input} w-24`} />
        </Field>
        <button disabled={pending} className={button}>
          {pending ? "Adding…" : "Add shift"}
        </button>
      </div>
      <FormError text={state.error} />
    </form>
  );
}
