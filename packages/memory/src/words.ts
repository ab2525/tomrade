import { defineWords } from "@tomradex/domain";

export const MEMORY_WORDS = defineWords("memory", {
  en: {
    settingsTitle: "Memory",
    recallTitle: "Bring up memory notes when a conversation starts",
    recallHitsTitle: "Notes to bring up",
    distillBatchTitle: "Distill through the Batch API (half price; also after a conversation goes idle)",
    distillIdleTitle: "Minutes a conversation is idle before it is distilled",
    pluginTitle: "Memory",
    pluginDescription: "Distills what you settle with the assistant into notes in memory/, and brings them up when a conversation starts. Off until you set it up in a project.",
    setupAsk: "Set up memory for this project? Notes go to memory/ in Files, kept on this machine (not synced), and \"Distill memory\" runs every night at {{time}}.",
    setupYes: "Set up",
    setupNo: "Not now",
    routineName: "Distill memory",
    routineDescription: "Reads the day's assistant conversations and files lessons and facts under memory/.",
    headingBrief: "Brief candidates",
    headingConflicts: "Conflicts",
    headingPersonal: "Personal (not stored yet)",
    headingLog: "Distill log",
    logBatch: "- {{date}}: \"{{title}}\" distilled through the Batch API: {{notes}} note(s) written or updated.",
    logStandard: "- {{date}}: \"{{title}}\" distilled through a standard call (the batch failed or was off): {{notes}} note(s) written or updated.",
    readme: "# Memory\n\nNotes the assistant keeps about this project. They are written by the nightly \"Distill memory\" routine from your assistant conversations.\n\n- `lessons/` holds corrections and failures (#lesson), `facts/` holds stable project facts (#fact).\n- A note is a heading, 2-6 lines, its tag, and a last line: Source: \"<conversation title>\", <date>.\n- `review.md` collects what needs your decision: brief candidates, conflicts with an existing note, and personal lessons.\n\nThis folder is local-only: it stays on this machine and is not synced.\n",
    reviewIntro: "Items the distill routine left for you to decide."
  },
  zh: {
    settingsTitle: "记忆",
    recallTitle: "对话开始时带出相关的记忆笔记",
    recallHitsTitle: "带出的笔记数",
    distillBatchTitle: "通过批处理 API 整理（半价；对话闲置后也会整理）",
    distillIdleTitle: "对话闲置多少分钟后整理",
    pluginTitle: "记忆",
    pluginDescription: "把你和助手确定下来的内容整理成 memory/ 里的笔记，并在对话开始时带出相关笔记。需在项目中开启后才会运行。",
    setupAsk: "为这个项目开启记忆？笔记会放在 Files 的 memory/ 中，仅保存在本机（不同步），并在每晚 {{time}} 运行“整理记忆”。",
    setupYes: "开启",
    setupNo: "暂不",
    routineName: "整理记忆",
    routineDescription: "阅读当天的助手对话，把经验和事实整理到 memory/ 中。",
    headingBrief: "简报候选",
    headingConflicts: "冲突",
    headingPersonal: "个人（暂不保存）",
    headingLog: "整理记录",
    logBatch: "- {{date}}：“{{title}}”已通过批处理 API 整理，写入或更新 {{notes}} 条笔记。",
    logStandard: "- {{date}}：“{{title}}”已通过普通调用整理（批处理失败或未开启），写入或更新 {{notes}} 条笔记。",
    readme: "# 记忆\n\n助手记下的关于这个项目的笔记，由每晚的“整理记忆”例行任务根据你的助手对话写成。\n\n- `lessons/` 存放纠正和失败（#lesson），`facts/` 存放稳定的项目事实（#fact）。\n- 一条笔记包括标题、2-6 行内容、标签，以及最后一行：Source: \"<对话标题>\", <日期>。\n- `review.md` 收集需要你决定的内容：简报候选、与已有笔记冲突的内容，以及个人经验。\n\n这个文件夹仅保存在本机，不会同步。\n",
    reviewIntro: "整理例行任务留给你决定的内容。"
  }
});
