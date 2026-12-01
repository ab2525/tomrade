import { z } from "zod";
import type { SettingsSection } from "@tomradex/settings";
import { MEMORY_WORDS } from "./words.js";

export interface MemorySettings {
  recall: boolean;
  recallHits: number;
  distillBatch: boolean;
  distillIdleMinutes: number;
}

const en = MEMORY_WORDS("en");
const zh = MEMORY_WORDS("zh");

export const MEMORY_SECTION: SettingsSection<MemorySettings> = {
  id: "memory",
  title: en("settingsTitle"),
  schema: z.object({
    recall: z.boolean().default(true).meta({ title: en("recallTitle") }),
    recallHits: z.number().int().min(1).max(5).default(3).meta({ title: en("recallHitsTitle") }),
    distillBatch: z.boolean().default(false).meta({ title: en("distillBatchTitle") }),
    distillIdleMinutes: z.number().int().min(1).max(1440).default(10).meta({ title: en("distillIdleTitle") })
  }),
  defaults: { recall: true, recallHits: 3, distillBatch: false, distillIdleMinutes: 10 },
  order: 15,
  agent: "read",
  words: {
    zh: { title: zh("settingsTitle"), fields: { recall: { title: zh("recallTitle") }, recallHits: { title: zh("recallHitsTitle") }, distillBatch: { title: zh("distillBatchTitle") }, distillIdleMinutes: { title: zh("distillIdleTitle") } } }
  }
};

export const memorySettings = (all: Record<string, unknown>): MemorySettings => ({ ...MEMORY_SECTION.defaults, ...(all["memory"] as Partial<MemorySettings> | undefined) });
