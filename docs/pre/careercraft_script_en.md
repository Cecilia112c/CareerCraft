# CareerCraft — English Script (under 5 minutes, ~480 words)

> Slides 10 = live demo, 11 = results, 12 = closing. Wording follows the on-screen English (press EN).

**Slides 1–2 · Motivation**
Hi, we're presenting CareerCraft, a multi-agent system for the job search. LLMs write resumes fast, but to fit a job they invent skills and fabricate results. Job search, editing and interviews sit in separate tools. CareerCraft connects them: every line backed by evidence, every interview improving the next resume.

**Slide 3 · Tech Stack**
Full-stack TypeScript, one language across five layers. Frontend: Vue 3, Vite, Pinia, Element Plus. Backend: Node 22, Fastify 5. A workflow engine owns approval gates, versions, lineage and crash recovery. Shared Harness: zod contracts, memory, tools. SQLite with FTS5 trigram search, DeepSeek as the model.

**Slide 4 · User Journey**
A user uploads a resume, picks a job, and the Resume Agent writes a tailored one. If a requirement lacks evidence, generation pauses for material; RAG finds new evidence and continues. Then a mock interview, and feedback flows into the next version.

**Slide 5 · Two Agents**
The core is two agents: a generator and an evaluator. Resume Agent matches, retrieves, rewrites; Interview Agent asks, follows up, scores five dimensions. One model grading its own writing defends itself — two independent agents stay objective. They exchange artifacts, ResumeDraft and ResumeFeedback, with versions and lineage.

**Slide 6 · Shared Harness**
Both agents share one Harness; each call runs six steps. Load memory by namespace, build context with budget trimming, then the model answers or calls a tool. Tool calls pass allowlist, authorization, schema and quota, then run idempotently: reads hit cache, writes record a receipt. Output validates schema, citations and scope, then commits with lineage. Crash recovery: durable tasks and heartbeats, replaying idempotently.

**Slide 7 · RAG**
A gap pauses generation at the Gate; the user uploads a cache design document. Chunked and indexed with FTS5 trigram search. Requirement and project keywords rank by hits, then filter to confirmed facts of this project, wrapped as untrusted data. The agent writes citing sentences, searching again if evidence is short.

**Slides 8–9 · Context**
Resume Agent sees rules, memory, JobBrief, L1 facts, RAG evidence, ResumeFeedback, then the instruction. The ledger keeps three scores per dimension, compressed per project, so more rounds fit. Interview Agent is blind: job title and selected resume only. Overflowing context yields: shorten, summarize, drop.

**Slide 10 · Live Demo**
Demo: upload a resume, pick a job; generation flags a requirement with no evidence. Upload a supplement, and sentences continue with citations. In Resume Studio, ask AI to tighten a sentence, accept or reject, export PDF. Run a mock interview, then regenerate with feedback.

**Slide 11 · Results**
Resume quality: 4.63 multi-agent versus 3.95 single. Retrieval context cuts input tokens 88% after 40 turns, corrections still 4/4. Against self-critique, 76% fewer tokens at equal quality. 20/20 end-to-end tasks, 108 tests pass.

**Slide 12 · Closing**
A generator, an evaluator, a growing feedback ledger: resumes improve with every interview. Thank you!
