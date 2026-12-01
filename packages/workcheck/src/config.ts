import { z } from "zod";

const HHMM = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);

export const WorkcheckConfig = z.object({
  enabled: z.boolean().default(false),
  every: z.number().int().min(1).max(24).default(1),
  quiet: z.object({ from: HHMM, to: HHMM }).nullable().default({ from: "22:00", to: "07:00" }),
  propose: z.boolean().default(true),
  maxProposals: z.number().int().min(0).max(3).default(2),
  statuses: z.array(z.enum(["backlog", "todo"])).min(1).default(["todo"]),
  minPriority: z.number().int().min(0).max(4).default(0),
  // any of; empty means no filter
  labels: z.array(z.string().trim().min(1).max(40)).max(10).default([]),
  staleDays: z.number().int().min(1).max(30).default(3),
  delivery: z.enum(["batch", "standard"]).default("batch")
});
export type WorkcheckConfig = z.output<typeof WorkcheckConfig>;

export const WorkcheckPluginConfig = z.preprocess(
  (value) => value ?? {},
  z.object({
    /** How often due workchecks are looked for. */
    tickMs: z.number().int().min(50).default(30_000)
  })
);
export type WorkcheckPluginConfig = z.output<typeof WorkcheckPluginConfig>;
