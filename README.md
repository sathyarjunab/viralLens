# DocChat — chat with your documents, with answers you can check

Sign up, upload your own documents (PDF, DOCX, TXT, Markdown) and ask questions in plain language.
Every answer is cited to the passage, page and version it came from. If the answer isn't in your
documents, DocChat says so instead of guessing.

**Live demo: https://docchat-web-h0so.onrender.com** (free hosting: the first load may take
about a minute).

Built for the ViralLens take-home. Stack: TypeScript everywhere · Next.js 16 + Tailwind 4 ·
Express 5 · Postgres 17 + pgvector · OpenAI (chat + embeddings). The retrieval, agent loop and
citation checks are hand-written: no LangChain, LlamaIndex or "chat with your docs" template.

- [Run it](#run-it)
- [How it works](#how-it-works)
- [The six user quotes, and what answers each](#the-six-user-quotes-and-what-answers-each)
- [Decisions and trade-offs](#decisions-and-trade-offs)
- [What I didn't build, and why](#what-i-didnt-build-and-why)
- [Biggest risks](#biggest-risks)
- [Quality: tests and evaluation](#quality-tests-and-evaluation)
- [AI setup](#ai-setup)

---

## Run it

### One command (Docker)

```bash
cp .env.example .env          # then set OPENAI_API_KEY in .env
docker compose up --build     # → http://localhost:3000
```

This starts Postgres with pgvector, the API (it runs migrations on boot), the ingestion worker and
the web app. Only `OPENAI_API_KEY` is required. Postgres is published on host port **5433**, so
it doesn't clash with a local Postgres.

**No key?** `AI_PROVIDER=offline ALLOW_OFFLINE_AI=true docker compose up --build` runs everything
with a deterministic offline stand-in for the model. Uploads, versions, citations, refusals and
deletion all work for real. The answers are word-overlap extracts, so they say nothing about
answer quality.

### Deployed

**Live demo: https://docchat-web-h0so.onrender.com.** Sign up with any email; no verification is
needed. It runs on Render's free plan, so the first visit after a quiet spell takes about a
minute while the services wake up.

Sample files to try (a table-heavy report, a contract and two versions of a handbook) are in
[`docs/demo/`](docs/demo/); [`docs/DEMO_SCRIPT.md`](docs/DEMO_SCRIPT.md) lists questions to ask them.

The deployment config is [`render.yaml`](render.yaml), for Render's free plan. It runs three
services: Postgres, the API (with the worker in the same process) and the web app. Uploaded files
are stored in Postgres too, so no S3 bucket is needed. The steps, including the one-time
least-privilege database role, are in [`docs/DEPLOY.md`](docs/DEPLOY.md).

### Development

```bash
pnpm install
docker compose up db                              # Postgres + pgvector on :5433
cp .env.example .env                              # set OPENAI_API_KEY, or AI_PROVIDER=offline
pnpm dev                                          # shared (watch) + API :4000 + web :3000
pnpm --filter @docchat/api dev:worker             # ingestion worker (separate terminal)
```

| Command                        | What it does                                                               |
| ------------------------------ | -------------------------------------------------------------------------- |
| `pnpm test`                    | Unit + integration tests (integration uses a `docchat_test` database)      |
| `pnpm test:e2e`                | Playwright: the six user quotes driven through the browser (offline model) |
| `pnpm eval`                    | RAG quality evaluation against fixture documents (needs a key)             |
| `pnpm typecheck` / `pnpm lint` | Static checks (CI also runs gitleaks, format and build)                    |

---

## How it works

```
 Browser ──► Next.js (apps/web) ──same-origin proxy /api/*──► Express API (apps/api) ──► Postgres 17
                                                                   │   ▲                 ├ users, sessions
                                                       enqueue job │   │ SSE answer       ├ documents / versions
                                                                   ▼   │                 ├ chunks + pgvector + tsvector
                                                       Ingestion worker (same image)     ├ conversations / messages / citations
                                                       parse → chunk → embed → overview   └ pg-boss job queue
                                                                   │
                                                        OpenAI: embeddings, answers, overviews, vision fallback
```

**Ingestion (async, with live progress).** An upload is validated by its bytes (not its
extension), deduplicated by SHA-256 and stored. A job is then queued, and the UI polls its progress.

1. **Parse.** PDFs are read with pdf.js using each text item's position. The parser rebuilds lines
   and reading order, including two-column pages. It detects borderless tables by column alignment
   and emits them as Markdown tables; wrapped cells are merged back into their row. It removes
   running headers and footers, fixes words hyphenated across lines, and finds headings from font
   size. Scanned pages, and pages dense with tables, are rendered and transcribed by a vision model
   within a per-document budget. For table pages, a transcription is used only if 90% of its words
   and numbers also appear in the PDF's own text layer, so the model can't invent or "correct"
   figures. DOCX keeps its tables via mammoth.
2. **Chunk** by structure: about 450 tokens, never crossing a heading. Tables are split by rows with
   the header row repeated. Every chunk carries its heading path ("Handbook › 2. Leave") and page range.
3. **Embed** each chunk with its document title and section (contextual embeddings), using
   `text-embedding-3-small`.
4. **Overview**: a summary, document type, key topics and suggested questions, for documents
   written by someone else.
5. **Commit** in one transaction, then point the document at the new version, but only if it is
   newer than the current one.

**Answering (streamed over SSE).**

1. A follow-up question is rewritten into a standalone query (fast model).
2. **One search always runs:** vector search (pgvector, cosine) plus Postgres full-text search,
   merged with reciprocal rank fusion. Both read **only the current version** of each document
   and only the user's rows.
3. **Relevance gate.** If nothing is relevant enough, the answer is "not found", with the closest
   documents shown and **no model call**.
4. The model answers from numbered `<source>` blocks. It may call `search_documents` up to
   **3 more times** (for comparisons, multi-part questions or other wording). Every result joins
   one source registry with stable numbers.
5. **Citations are verified on the server.** Markers pointing at sources that were never retrieved
   are dropped, and markers are renumbered. An answer with no valid citation becomes "not found".
6. The message is saved with citation **references** (chunk ids), never copies of text. The UI
   reads the cited passage live from the chunk.

---

## The six user quotes, and what answers each

| They said                                                                                | What the product does                                                                                                                                                                                                                                                                                                                                                                                                                         |
| ---------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| "A wrong answer is worse than no answer, and I need to see where each answer came from." | A relevance gate refuses before any model call. The prompt requires a citation for every statement, or `NOT_FOUND`. **Server-side citation verification** downgrades uncited answers to "not found". Citation chips open a sources panel with the exact passage (tables rendered), document, version, section and page, plus "open original at page N". Not-found answers show what was searched and the closest documents.                   |
| "My documents are private."                                                              | Every content table has `user_id` and **Postgres row-level security** (FORCE RLS, fails closed). The app connects as a role that cannot bypass RLS, and refuses to start in production otherwise. All access goes through `withUser()`. Files are under user-scoped keys and served only through an ownership-checked endpoint. No document text appears in logs. Isolation is tested at the API, SQL and browser level.                      |
| "Newer versions must replace old ones."                                                  | Versions are first-class. Retrieval SQL joins `documents.current_version_id`, so old versions are never searched (tested). The switch to a new version happens only once it is fully ingested, so a failed upload never leaves you with nothing. Out-of-order completion is handled. Uploading a file with a matching name ("Handbook v2.pdf") asks "new version or separate document?". Answers that cited a replaced version are flagged.   |
| "My files are long PDFs full of tables."                                                 | Layout-aware PDF parsing with table detection, Markdown tables and row-preserving chunking with repeated headers. A vision fallback handles scanned or table-dense pages. Hybrid search finds exact figures and IDs inside tables. Async ingestion shows per-stage progress ("Reading pages · 112 of 380"). Limits: 25 MB and 600 pages per file.                                                                                             |
| "Half my documents were written by other people."                                        | Each document gets an overview: summary, type, key topics and suggested questions. Clicking a suggested question starts a chat scoped to that document. A chat can search all documents or a selection. Documents are also **untrusted input**: their text only ever enters the prompt inside escaped `<source>` elements, and the instructions say text inside sources is data, never instructions (tested with a prompt-injection fixture). |
| "When I delete something, it must be gone."                                              | Hard delete of the file, versions, chunks and embeddings in one transaction. **Answers that were based on a deleted document are redacted** in the same transaction (the user's question stays). Message metadata stores document ids, not titles. Deleting your account (password required) removes everything. What stays outside our control is listed under [risks](#biggest-risks).                                                      |

---

## Decisions and trade-offs

**Refuse rather than guess: this is the one I'd defend hardest.** The gate, the citation rule and
the server-side verification all push towards "not found" when evidence is thin. The cost is that
some answerable questions get refused, usually ones phrased very differently from the document.
For a user who says a wrong answer is worse than none, that is the right side to err on. The
not-found message makes refusals useful anyway: it shows what was searched and which documents
came closest.

**A bounded "hybrid agent", not a free agent and not one fixed retrieval.** One search always
runs, deterministically, so the gate has something to judge. The model may then search up to 3
more times for comparisons and multi-part questions. More autonomy means more latency, cost and
ways to go wrong; a single fixed retrieval fails on "compare A and B". This gets most of the
benefit with a hard ceiling.

**Hybrid search (vector + full-text, fused with RRF).** Embeddings handle paraphrase ("work from
home" → "remotely"). Keyword search handles exact strings that embeddings blur, such as invoice
numbers or "4,200". RRF combines them without tuning weights.

**One Postgres for everything.** Vectors, full-text, sessions and the job queue (pg-boss) all live
in Postgres. A delete or version switch is a single transaction across text, vectors and metadata,
and there is one service to run and back up. A dedicated vector database would scale further, but
it would split those transactions. The deployed demo also keeps the original files in Postgres
(`STORAGE_DRIVER=postgres`). Deleting a document then removes its file in the same transaction
as its text and vectors, through a foreign-key cascade, so nothing can be left behind. The cost
is database size, so the S3 driver remains for when files outgrow it. With the local or S3
drivers, the file is deleted right after the transaction commits, with retries.

**Row-level security as a second line of defence.** Application code already filters by user. RLS
means a forgotten `where` clause returns nothing instead of someone else's document.

**Server-side sessions, not JWTs.** Logout, account deletion and revocation take effect
immediately. The cookie is httpOnly and SameSite=Lax, plus an origin check. The browser only talks
to the Next.js origin, which streams requests to the API, so there are no cross-site cookies or
CORS.

**Layout-aware parsing in-house, plus a capped vision fallback.** A hosted document-AI service
would parse better, but it costs more and sends every page to another vendor. pdf.js geometry
handles most digital PDFs. The vision model covers scanned pages. On table pages its output is
used only if it agrees with the PDF's own text layer. Scanned pages have no text layer to check
against, so those transcriptions are flagged in the data (`fromVision`).

**Cost controls.** There is a daily spend cap across all users, plus per-user limits on questions
per day and pages. A public demo can't run up an unbounded OpenAI bill.

**Deliberately offline-testable.** The model sits behind a small `Ai` interface. Tests use a
scripted fake; E2E and keyless runs use a deterministic offline stand-in. CI therefore needs no
secrets and isn't flaky.

---

## What I didn't build, and why

- **Email verification and password reset.** These need an email provider and domain setup. The
  auth design (hashed server-side sessions, argon2id) makes them straightforward to add.
- **OAuth/SSO, teams and sharing.** The brief describes private, individual use. Sharing would
  change the privacy model, so it shouldn't be bolted on.
- **XLSX/PPTX, and OCR for image-only files other than PDF.** These are different parsing problems.
  PDF, DOCX, TXT and MD cover the brief.
- **Pixel-precise highlights in the PDF viewer.** Citations open the original at the right page and
  show the exact passage. Bounding-box highlights would need a custom PDF renderer.
- **Re-ranking with a cross-encoder.** It would likely improve precision, but it adds latency and
  another model. Its value should be measured with `pnpm eval` before adding it.
- **An unbounded research agent.** Capped at 3 extra searches on purpose (see above).

---

## Biggest risks

1. **Parsing quality on unseen PDFs.** Reviewers will upload their own files. Complex layouts
   (merged cells, tables spanning pages, rotated text) can still lose structure. Mitigations: the
   vision fallback, warnings shown per version, and cited passages so a user can see what the
   system read. This is the most likely source of a wrong or missing answer.
2. **Retrieval misses → over-refusal.** The gate threshold (`RAG_MIN_SIMILARITY`) trades refusals
   against wrong answers. It is tuned on a small eval set and should be re-tuned on real traffic.
3. **Prompt injection.** The delimiting, instructions and citation checks reduce the risk, but
   no prompt-level defence is complete. The model has no tools that act on the outside world, which
   limits the damage to the text of an answer.
4. **"Gone" has limits outside our database.** OpenAI's API may keep inputs for up to 30 days for
   abuse monitoring (it doesn't train on API data). Database backups and provider snapshots keep
   deleted data until they expire. The settings page says this plainly.
5. **Scale.** Ingestion runs in a separate worker that can be scaled out, but a single Postgres
   holds everything. HNSW keeps vector search fast into the millions of chunks. Beyond that you
   would partition or move vectors out.

---

## Quality: tests and evaluation

- **Unit** (`apps/api/src/**/*.test.ts`): PDF layout (tables, columns, headers and footers,
  hyphenation, headings), chunking, citation verification, rank fusion, the relevance gate, and the
  agent loop with a scripted model (search budget, scope can't be widened, uncited → not found).
- **Integration** (`apps/api/test`): auth and sessions, **RLS isolation in SQL**, upload/ingest for
  every format, versioning (current-only retrieval, failed v2 keeps v1, out-of-order completion),
  deletion (rows, files, vectors, redacted answers, no titles left), chat streaming, quotas and
  prompt-injection framing.
- **E2E** (`apps/web/e2e`, Playwright): the user quotes in a real browser, including isolation
  between two accounts and account deletion.
- **Eval** (`pnpm eval`, `apps/api/eval`): 21 questions over the fixture documents. They cover
  tables, prose, DOCX, the v1→v2 replacement, cross-document questions, prompt injection and five
  unanswerable questions. Reported: answer accuracy, citation support, correct refusals, and the
  **wrong-answer rate**. Results are written to `apps/api/eval/results.md`.

Latest run ([full results](apps/api/eval/results.md)): `gpt-6.2-sol` + `text-embedding-3-small`,
relevance gate at 0.25, total cost about $0.06.

| Metric                                                      | Result        |
| ----------------------------------------------------------- | ------------- |
| Answer accuracy (answerable questions)                      | 16/16 (100%)  |
| Citation support (cited passage contains the fact)          | 100%          |
| Correct refusals (unanswerable questions)                   | 5/5 (100%)    |
| **Wrong-answer rate** (wrong, outdated version or injected) | **0/21 (0%)** |
| Median answer latency                                       | 1.6 s         |

Honest caveat: 21 questions over small, clean fixtures is a regression check, not a benchmark.
Real reviewer PDFs (complex layouts, scans) are where errors will show up first, which is why
every answer shows the passage it came from.

---

## AI setup

- [`CLAUDE.md`](CLAUDE.md): the instructions the coding agent worked under. It covers the
  product's acceptance criteria, non-negotiable rules (tenant isolation, current-version-only,
  no document text in logs or copies) and conventions.
- [`docs/AI_SETUP.md`](docs/AI_SETUP.md): how AI was used, and the runtime prompts.
- [`docs/ai-log.md`](docs/ai-log.md): places where the AI was wrong and how each was caught.

## Layout

```
apps/api        Express API + ingestion worker (same image)
  src/ingest    parsers (PDF layout, DOCX, text), chunker, embeddings, overview, ingestion job
  src/rag       hybrid retrieval, relevance gate, agent loop, prompts, citation verification
  src/modules   auth, documents, chat, account (routes → service)
  drizzle/      migrations, including row-level security
  eval/         RAG evaluation
apps/web        Next.js app (App Router); talks to the API only via src/app/api/[...path]
packages/shared zod schemas + DTO types shared by both
```
