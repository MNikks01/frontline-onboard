import { z } from "zod";
import { STATUSES, STEPS } from "./domain.js";

const name = z.string().trim().min(1).max(100);

export const AgencyIn = z.object({
  name,
  waPhoneNumberId: z
    .string()
    .regex(/^\d{5,30}$/)
    .nullable()
    .default(null),
});

export const FaqIn = z.object({
  question: z.string().trim().min(3).max(500),
  answerEn: z.string().trim().min(1).max(1000),
  answerHi: z.string().trim().min(1).max(1000),
  keywords: z.array(z.string().trim().toLowerCase().min(2).max(40)).max(20).default([]),
});

export const ShiftIn = z
  .object({
    site: name,
    startsAt: z.iso.datetime({ offset: true }),
    endsAt: z.iso.datetime({ offset: true }),
    slots: z.number().int().min(1).max(10_000),
  })
  .refine((s) => Date.parse(s.endsAt) > Date.parse(s.startsAt), { message: "endsAt must be after startsAt", path: ["endsAt"] });

export const ShiftQuery = z.object({ upcoming: z.stringbool().default(true) });

export const CandidateQuery = z.object({ status: z.enum(STATUSES).optional(), step: z.enum(STEPS).optional() });
export const ReplyIn = z.object({ text: z.string().trim().min(1).max(1000), by: name });
export const ResolveIn = z.object({ by: name });
export const DecisionIn = z
  .object({ approve: z.boolean(), note: z.string().trim().min(1).max(500).optional(), by: name })
  .refine((d) => d.approve || d.note, { message: "Give the worker a reason when rejecting", path: ["note"] });
