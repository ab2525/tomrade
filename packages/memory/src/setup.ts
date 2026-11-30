import type { Context } from "cordis";
import { z } from "zod";
import { localeOf } from "@tomradex/contracts";
import { defineTool, requireProjectId } from "@tomradex/tools";
import { MEMORY_WORDS } from "./words.js";

// What setup needs from Files and Schedules, so this package depends on neither.
interface FilesLike {
  setSyncRules(projectId: string, paths: string[], mode: "local"): Promise<unknown>;
  read(projectId: string, path: string): Promise<unknown | null>;
  save(projectId: string, path: string, body: string, opts: { expect?: string | null; message?: string }): Promise<{ ok: boolean }>;
}
interface SchedulesLike {
  templates(projectId: string): { id: string; action: { kind: string; prompt?: string } }[];
  createTemplate(projectId: string, input: unknown): { id: string };
  createSchedule(projectId: string, input: unknown): unknown;
}

const AT = "23:30";
const PROMPT = "Open the memory.distill playbook and follow it.";

export function registerSetup(ctx: Context) {
  const words = () => MEMORY_WORDS(localeOf(ctx));
  ctx.tools.register(defineTool({
    name: "set_up_memory",
    kit: "memory",
    title: "Set up project memory",
    mcp: "run",
    description:
      "Turn on project memory: keep notes under memory/ in Files on this machine only, and create the nightly \"Distill memory\" routine. The user confirms before anything is written: where Tomrade can ask them, it asks; elsewhere ask them yourself first and pass their yes, in their own words, as userSaid. Running it again changes nothing that already exists.",
    input: z.object({ userSaid: z.string().trim().min(1).optional().describe("Only where Tomrade cannot ask the user itself: their own words agreeing to set memory up, quoted") }),
    execute: async ({ userSaid }, inv) => {
      const projectId = requireProjectId("set_up_memory", undefined, inv);
      const w = words();
      if (inv.ask) {
        const [yes, no] = [w("setupYes"), w("setupNo")];
        if ((await inv.ask(w("setupAsk", { time: AT }), [yes, no])) !== yes) return { setUp: false, note: "The user did not set up memory. Nothing was written." };
      } else if (!userSaid) {
        throw new Error("Tomrade cannot ask the user to confirm from here. Ask whether to set up project memory (notes in memory/ kept on this machine, and a nightly Distill memory routine); once they agree, call set_up_memory again with their words in userSaid.");
      }
      const files = ctx.get("files") as FilesLike | undefined;
      if (!files) throw new Error("Files is not available, so memory cannot be set up.");
      await files.setSyncRules(projectId, ["memory"], "local"); // a throw here ends setup before anything else is written
      const created: string[] = [];
      const existing: string[] = [];
      const seed = async (path: string, body: string) => {
        if (await files.read(projectId, path)) return void existing.push(path);
        const saved = await files.save(projectId, path, body, { expect: null, message: "Set up memory" });
        (saved.ok ? created : existing).push(path);
      };
      await seed("memory/README.md", w("readme"));
      await seed("memory/review.md", `# ${w("routineName")}\n\n${w("reviewIntro")}\n\n## ${w("headingBrief")}\n\n## ${w("headingConflicts")}\n\n## ${w("headingPersonal")}\n`);

      const schedules = ctx.get("schedules") as SchedulesLike | undefined;
      let routine: "created" | "exists" | "unavailable" = "unavailable";
      if (schedules) {
        if (schedules.templates(projectId).some((t) => t.action.kind === "assistant" && t.action.prompt?.includes("memory.distill"))) routine = "exists";
        else {
          const template = schedules.createTemplate(projectId, {
            name: w("routineName"),
            description: w("routineDescription"),
            action: { kind: "assistant", prompt: PROMPT, engine: null, options: null }
          });
          schedules.createSchedule(projectId, { templateId: template.id, cadence: { kind: "daily", at: AT }, catchUp: true });
          routine = "created";
        }
      }
      return {
        setUp: true,
        sync: "memory is local (not synced)",
        created,
        alreadyThere: existing,
        routine,
        ...(routine === "unavailable" && { note: "Schedules is not available: run the distill by hand by opening the memory.distill playbook." })
      };
    }
  }));
}
