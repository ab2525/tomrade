import { z } from "zod";
import type { SettingsSection } from "@tomradex/settings";
import { MEMORY_WORDS } from "./words.js";

export interface MemorySettings {
  recall: boolean;
  recallHits: number;
}

const en = MEMORY_WORDS("en");
const zh = MEMORY_WORDS("zh");

export const MEMORY_SECTION: SettingsSection<MemorySettings> = {
  id: "memory",
  title: en("settingsTitle"),
  schema: z.object({
    recall: z.boolean().default(true).meta({ title: en("recallTitle") }),
    recallHits: z.number().int().min(1).max(5).default(3).meta({ title: en("recallHitsTitle") })
  }),
  defaults: { recall: true, recallHits: 3 },
  order: 15,
  agent: "read",
  words: {
    zh: { title: zh("settingsTitle"), fields: { recall: { title: zh("recallTitle") }, recallHits: { title: zh("recallHitsTitle") } } }
  }
};
