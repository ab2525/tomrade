import { defineWords } from "@tomradex/domain";

export const BATCH_DRAFT_WORDS = defineWords("batch-draft", {
  en: {
    deliveredReport: "Written from the brief {{brief}} through the Batch API (half price). Review it as any delivery.",
    failedTitle: "Batch draft for {{key}} failed",
    proofreadReport: "Written from the brief {{brief}} and proofread against it, both through the Batch API (half price). Changes and unverified claims:\n{{notes}}",
    proofreadSkipped: "The proofread did not complete; this is the unproofread draft.",
    queuedNote: "Queued through the Batch API. End your session now; Tomrade delivers the draft when it lands, usually within an hour."
  },
  zh: {
    deliveredReport: "根据简报 {{brief}} 通过批处理 API（半价）写成。请像其他交付一样审阅。",
    failedTitle: "{{key}} 的批处理草稿失败",
    proofreadReport: "根据简报 {{brief}} 写成，并据此校对，两步都通过批处理 API（半价）。修改与未能核实的内容：\n{{notes}}",
    proofreadSkipped: "校对未完成；这是未经校对的草稿。",
    queuedNote: "已通过批处理 API 排队。现在结束会话；结果返回后 Tomrade 会交付草稿，通常在一小时内。"
  }
});
