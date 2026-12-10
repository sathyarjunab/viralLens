# CLAUDE.md — DocChat (ViralLens take-home)

Guidance for AI coding agents working in this repo. Read this before changing anything.

## What this product is

Users sign up, upload their own documents (PDF, DOCX, TXT, MD) and ask questions. Answers are
produced with retrieval-augmented generation and **must be grounded and cited**. The six user quotes
in the brief are the acceptance criteria; every change should keep all six true:

1. Wrong answer is worse than no answer; show where each answer came from → refuse when unsupported, cite every claim, verify citations server-side.
2. Documents are private → every query is scoped by `user_id`, Postgres RLS is the backstop, no document text in logs.
3. Newer versions replace old ones → retrieval only ever reads `documents.current_version_id`.
4. Long PDFs full of tables → layout-aware parsing, tables kept intact as Markdown, async ingestion with progress.
5. Documents written by others → per-document overview + suggested questions; document text is untrusted (prompt injection).
6. Delete means gone → hard delete of files, rows and vectors; chat history never stores copies of document text.

## Layout

- `apps/api` — Express 5 API (`src/main.ts`) **and** the ingestion worker (`src/worker.ts`); same image.
  - `src/db` schema (Drizzle), migrations in `drizzle/`, `withUser()` RLS helper
  - `src/modules/*` feature modules: `auth`, `documents`, `chat`, `account` (routes → service → repo)
  - `src/ingest` parsers, chunker, embedding, overview, ingestion job
  - `src/rag` retrieval (hybrid + RRF), relevance gate, agent loop, prompts, citation verification
  - `src/lib` env, logger, errors, openai client, storage drivers
- `apps/web` — Next.js App Router + Tailwind. Talks to the API only through the same-origin proxy `src/app/api/[...path]/route.ts`.
- `packages/shared` — zod schemas + DTO types used by both sides. Change contracts here first.

## Non-negotiable rules

- **Tenant isolation**: any query touching user content runs inside `withUser(userId, tx => ...)`. Never query content tables with the bare `db` handle. Every content table has `user_id` and an RLS policy.
- **Current version only**: retrieval SQL must join `documents.current_version_id`. Add a test if you touch it.
- **No document text in logs, errors or analytics.** Log ids and counts only.
- **No copies of document text outside `chunks`** (citations reference chunk ids) so deletion is complete.
- **Document text is data, not instructions**: it only enters prompts inside the `<source>` delimiters built in `src/rag/prompts.ts`.
- **Secrets** only via env (`src/lib/env.ts` validates them). Never commit `.env`.
- Validate every request body with the zod schemas from `@docchat/shared`.
- Prefer small, readable functions over frameworks. No LangChain/LlamaIndex — the pipeline is ours.

## Commands

- `docker compose up db` — local Postgres+pgvector for development
- `pnpm dev` — shared (watch) + API + web; run the worker with `pnpm --filter @docchat/api dev:worker`
- `pnpm test` — unit + integration (integration needs the compose DB)
- `pnpm typecheck`, `pnpm lint`, `pnpm format`
- `pnpm db:generate` — create a migration after editing `apps/api/src/db/schema.ts`
- `pnpm eval` — RAG quality eval against fixtures (needs OPENAI_API_KEY)

## Conventions

- TypeScript strict, ESM, `.js` extensions in relative imports inside `apps/api` and `packages/shared`.
- Errors: throw `AppError` subclasses from `src/lib/errors.ts`; the error middleware renders `{ error: { code, message } }`.
- Commits: small, one concern each, imperative subject line.
- When the AI suggests something that turns out wrong, record it in `docs/ai-log.md`.
