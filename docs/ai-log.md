# AI log — where the AI was wrong, and how it was caught

Kept during the build (Claude Code). Each entry: what the AI produced, how the problem surfaced,
and the fix. The headline example is summarised in `docs/AI_SETUP.md`.

## 1. Header/footer removal deleted real content

**What the AI wrote.** To strip running headers and footers ("Page 3 of 40", "ACME — Confidential"),
the parser normalised each line by replacing digits with `#`, counted how many pages each
normalised line appeared on near the top/bottom (first/last two lines), and deleted lines seen on
at least half of the pages.

**Why that's wrong.** "The top or bottom two lines" is a position in reading order, not on the
page. On short pages _every_ line is in that zone, and body lines that differ only by a number
("Results for region 1", "Results for region 2", ...) normalise to the same key — so real content
was silently deleted. In a product where a wrong answer is worse than no answer, silently
dropping text is the worst kind of parser bug: nothing errors, answers just get worse.

**How it was caught.** A unit test written from the spec ("drops repeated headers and page
numbers, keeps body text") failed: the expected body line came back as an empty list.

**Fix.** Only lines physically inside the top/bottom 10% band of the page (from the PDF's media
box) can be treated as running headers/footers. A regression test now covers lines that differ
only by a number (`apps/api/src/ingest/pdf/layout.test.ts`).

## 2. Assumed port 5432 was free → misleading "password authentication failed"

**What the AI did.** Published the Compose Postgres on host port 5432 and pointed `.env` at it.

**How it surfaced.** Migrations failed with `password authentication failed for user
"docchat_admin"` — which looks like a credentials bug. Instead of changing passwords, we checked
what was listening: a locally installed PostgreSQL 17 Windows service already owned 5432, so the
app was talking to the wrong server.

**Fix.** Compose now publishes the DB on `${DB_HOST_PORT:-5433}`; `.env.example` uses 5433.
Lesson recorded in CLAUDE.md terms: verify the environment before "fixing" the symptom.

## 3. "Chat history never stores document text" — but the answers are document text

**What the AI did.** The deletion design said citations reference chunks by id and never copy
text, so deleting a document leaves nothing behind in chat history. The tests asserted exactly
that (citation rows become null, excerpt disappears) and passed.

**How it was caught.** Walking through the app in a browser: after deleting the handbook, the old
answer still read "Parental leave — 16 weeks…". The citation was gone, but the _answer itself_ is
content taken from the document. The same walk-through showed a "closest matches" hint on an
unrelated answer still naming the deleted document by title. The tests checked the mechanism
(no excerpt copies) instead of the user's requirement ("when I delete something it must be gone").

**Fix.** Deleting a document or version now redacts, in the same transaction, every answer that
cited it (the user's own question is kept). Message metadata stores document ids only; titles
are resolved when read, so deleted documents drop out. Tests now assert on the requirement:
no message in the database contains the deleted facts or the document's title
(`apps/api/test/chat.test.ts`).
