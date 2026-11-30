import { defineWords } from "@tomradex/domain";

export const MEMORY_WORDS = defineWords("memory", {
  en: {
    pluginTitle: "Memory",
    pluginDescription: "Distills what you settle with the assistant into notes in memory/, and brings them up when a conversation starts. Off until you set it up in a project."
  },
  zh: {
    pluginTitle: "记忆",
    pluginDescription: "把你和助手确定下来的内容整理成 memory/ 里的笔记，并在对话开始时带出相关笔记。需在项目中开启后才会运行。"
  }
});
