"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { apiDelete, apiPost, apiPut, Id } from "@/lib/api";

export type FormState = { error: string | null; done: number };

const field = (form: FormData, name: string) => {
  const v = form.get(name);
  return typeof v === "string" ? v.trim() : "";
};
/** Sends the person back to the page with the API's message, for forms that have no form state. */
const back = (path: string, error: string): never => redirect(`${path}?error=${encodeURIComponent(error.slice(0, 300))}`);

/** Writes to the worker on WhatsApp as a person from the agency. */
export async function replyToWorker(prev: FormState, form: FormData): Promise<FormState> {
  const id = Id.parse(form.get("id"));
  const res = await apiPost(`/v1/candidates/${id}/reply`, { text: field(form, "text"), by: field(form, "by") });
  if (!res.ok) return { ...prev, error: res.error };
  revalidatePath(`/workers/${id}`);
  return { error: null, done: prev.done + 1 };
}

/** Hands the conversation back to the agent, which re-asks the step the worker is on. */
export async function resolveEscalation(form: FormData): Promise<void> {
  const id = Id.parse(form.get("id"));
  const path = `/workers/${id}`;
  const res = await apiPost(`/v1/candidates/${id}/resolve`, { by: field(form, "by") });
  if (!res.ok) back(path, res.error);
  revalidatePath("/");
  redirect(path);
}

export async function decide(form: FormData): Promise<void> {
  const id = Id.parse(form.get("id"));
  const path = `/workers/${id}`;
  const res = await apiPost(`/v1/candidates/${id}/decision`, {
    approve: field(form, "approve") === "true",
    note: field(form, "note") || undefined,
    by: field(form, "by"),
  });
  if (!res.ok) back(path, res.error);
  revalidatePath("/");
  redirect(path);
}

export async function saveAgency(prev: FormState, form: FormData): Promise<FormState> {
  const res = await apiPut("/v1/agency", { name: field(form, "name"), waPhoneNumberId: field(form, "waPhoneNumberId") || null });
  if (!res.ok) return { ...prev, error: res.error };
  revalidatePath("/setup");
  return { error: null, done: prev.done + 1 };
}

export async function addFaq(prev: FormState, form: FormData): Promise<FormState> {
  const res = await apiPost("/v1/faqs", {
    question: field(form, "question"),
    answerEn: field(form, "answerEn"),
    answerHi: field(form, "answerHi"),
    keywords: field(form, "keywords")
      .split(",")
      .map((k) => k.trim())
      .filter(Boolean),
  });
  if (!res.ok) return { ...prev, error: res.error };
  revalidatePath("/setup");
  return { error: null, done: prev.done + 1 };
}

export async function deleteFaq(form: FormData): Promise<void> {
  const res = await apiDelete(`/v1/faqs/${Id.parse(form.get("id"))}`);
  if (!res.ok) back("/setup", res.error);
  revalidatePath("/setup");
  redirect("/setup");
}

/** The form's times are the agency's local time (IST); the API takes ISO times with an offset. */
const ist = (local: string) => (local ? `${local}:00+05:30` : "");

export async function addShift(prev: FormState, form: FormData): Promise<FormState> {
  const res = await apiPost("/v1/shifts", {
    site: field(form, "site"),
    startsAt: ist(field(form, "startsAt")),
    endsAt: ist(field(form, "endsAt")),
    slots: Number(field(form, "slots")),
  });
  if (!res.ok) return { ...prev, error: res.error };
  revalidatePath("/setup");
  return { error: null, done: prev.done + 1 };
}
