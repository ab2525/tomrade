export const DISTILL_PLAYBOOK = {
  id: "memory.distill",
  title: "Distill memory",
  when: "A routine or the user asks to distill recent assistant conversations into project memory",
  tools: ["distill_memory_batch", "list_conversations", "read_conversation", "mark_conversation_distilled", "search_notes", "read_file", "write_file", "propose_rule"],
  body: `Turn new assistant conversations into notes under memory/. Work through these steps in order.

0. Call distill_memory_batch once. When it answers batched: true, those conversations are on their way through the Batch API: finish with a summary of what it returned and stop. When it answers batched: false, go on with step 1.
1. Call list_conversations({ undistilled: true }).
2. For each conversation, call read_conversation from its distilledThrough (afterSeq), paging with the afterSeq it returns until the end.
3. Extract corrections and failures first, each as memory/lessons/<slug>.md tagged #lesson, then stable project facts, each as memory/facts/<slug>.md tagged #fact. A note is a heading, 2-6 lines, the tag, and a last line: Source: "<conversation title>", <date>.
4. Before writing a note, search_notes with path:memory. If a note already covers it, update that note instead of duplicating it.
5. When a candidate contradicts an existing note, never overwrite the note: append both versions to memory/review.md under Conflicts.
6. Facts worth the project brief go to memory/review.md under Brief candidates. Never call update_project_brief.
7. Lessons about the person rather than the project go to memory/review.md under Personal (not stored yet).
8. Never store transcripts, long quotes, secrets, credentials or personal contact details.
9. After a conversation's notes are saved, call mark_conversation_distilled with the lastSeq read for it.
10. Only at the end, call propose_rule once per rule-shaped candidate.
11. Finish with a summary: notes written or updated, review items added, conversations covered.`
};
