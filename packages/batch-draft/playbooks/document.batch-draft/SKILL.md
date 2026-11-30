---
name: document.batch-draft
title: Draft a document through the Batch API
description: "Clerical documents (release notes, changelogs, summaries): gather context, write a compact brief, let Tomrade write the final document at half price"
workTypes: [general]
requires: [files.write]
outputs: [document]
---

1. Gather what the document needs: read the ticket, its materials and the sources it points to.
2. Write a brief under 20,000 characters: the facts, each with its source; the document's structure; its tone and language; and the acceptance criteria. Save it with `write_file`, passing the ticket id, and keep the fileId and versionId it returns.
3. Call `queue_batch_draft` with the ticket, that brief, short instructions naming the document to write, and the output path inside the ticket's folder. A proofread against the brief follows by default, in a second batch, before Tomrade delivers.
4. When it is queued, end the session with one line saying the draft is on its way. Do not call `submit_delivery`: Tomrade delivers the draft when it lands.
5. When it refuses, write the document yourself as in `document.write`.
