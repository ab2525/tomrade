import { defineWords } from "@tomradex/domain";

export const WORKCHECK_WORDS = defineWords("workcheck", {
  en: {
    title: "Workcheck · {{project}} · as of {{time}} ({{count}})",
    countOne: "1 thing",
    countMany: "{{n}} things",
    sectionDone: "Done",
    sectionNeedsYou: "Needs you",
    sectionFailed: "Failed",
    sectionUnblocked: "Unblocked",
    sectionStale: "Gone stale",
    sectionOther: "Also",
    sectionPropose: "I'd like to pick up"
  },
  zh: {
    title: "工作巡检 · {{project}} · 截至 {{time}}（{{count}}）",
    countOne: "1 项",
    countMany: "{{n}} 项",
    sectionDone: "已完成",
    sectionNeedsYou: "需要你处理",
    sectionFailed: "失败",
    sectionUnblocked: "已解除阻塞",
    sectionStale: "已停滞",
    sectionOther: "其他",
    sectionPropose: "我想接下来做"
  }
});
