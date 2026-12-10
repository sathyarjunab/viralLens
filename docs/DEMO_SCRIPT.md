# Demo script (about 4 minutes)

Use a real table-heavy PDF (for example a 40–100 page annual report or policy handbook), an
older and a newer version of one document, and a DOCX contract.

## Part 1: the product (about 2.5 min)

1. **Sign up** (10s). Mention that the documents are private to this account, enforced by Postgres
   row-level security and not only by the app.
2. **Upload** the long PDF and the DOCX by drag and drop (20s). Show the live progress ("Reading
   pages · 37 of 96", "Indexing for search").
3. **Document page** (20s). Show the overview, topics and suggested questions: "for the documents
   someone else wrote". Click a suggested question, which starts a chat scoped to that document.
4. **A table question** (30s), e.g. a figure from a table. Click the citation chip: the sources
   panel shows the exact table rows, section and page. Click "Open original at page N".
5. **An unanswerable question** (15s), e.g. something plausible but absent. Show "Not found in your
   documents", what was searched, and the closest documents. No guess.
6. **New version** (30s). Upload the newer file with the same name, and the app asks "new version?"
   While it processes, the old version still answers. When it's ready, the earlier answer is
   flagged "older version", and asking again gives the new figure.
7. **Delete** (20s). Delete the document. The answers that came from it are removed from the chat;
   only your question remains. Mention that the file, text and search index are gone in one
   transaction.

## Part 2: the decision I'd defend hardest (about 1.5 min)

**"Refuse rather than guess."**

- The brief's first quote: a wrong answer is worse than no answer. So the system is built to
  prefer "not found" whenever the evidence is thin, and that is enforced **in code, not just in
  the prompt**:
  1. a relevance gate that refuses before the model is even called;
  2. a prompt that requires a citation for every factual sentence, or `NOT_FOUND`;
  3. server-side verification: citations must point at passages this answer actually retrieved,
     and an answer with no valid citation is downgraded to "not found".
- **The cost, honestly:** some answerable questions get refused, usually unusual phrasings. Two
  mitigations: the agent may run up to three extra searches with different wording, and a refusal
  shows what was searched and the closest documents, so the user can rephrase or narrow the scope.
- **How I know it's working:** `pnpm eval` tracks the **wrong-answer rate** as the headline metric,
  alongside correct refusals, on questions including old-version values and an injected
  instruction. The relevance threshold is a setting, tuned against that eval.
- **Why it matters beyond the demo:** the same principle runs through versioning (never answer from
  a replaced version) and deletion (never answer from, or keep, deleted content). Trust is the
  product.
