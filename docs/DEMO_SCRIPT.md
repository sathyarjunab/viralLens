# Demo video script (about 4½ minutes)

Every step uses the files in [`docs/demo/`](demo/). They are fictional, and each answer below was
checked against the real model before recording.

| File                            | What it shows                                                         |
| ------------------------------- | --------------------------------------------------------------------- |
| `halden-annual-report-2025.pdf` | 4 pages, 5 tables: answers from table cells, with page citations      |
| `kestrel-supply-agreement.docx` | A contract "written by someone else", with a planted prompt injection |
| `employee-handbook-v1.pdf`      | The policy before the update (parental leave: 16 weeks)               |
| `employee-handbook-v2.pdf`      | The new version (parental leave: 26 weeks)                            |

## Before you record (10 minutes)

1. **Wake the site.** Open https://docchat-web-h0so.onrender.com about two minutes before you
   start, because the free hosting sleeps when idle. Reload until the sign-in page appears.
2. **Do a dry run.** Run through the steps once with a throwaway account, then delete it in
   **Settings → Delete account**. On camera, use a fresh account so the document list starts empty.
3. **Prepare two browser windows.** Use a normal window for the main account, and keep an
   InPrivate/Incognito window ready for step 8 (a second user).
4. **Open the demo files.** Have the `docs/demo` folder open in File Explorer so you can drag files in.
5. **Tidy the screen.** Zoom the browser to 110–125% (Ctrl +) so text is readable. Close other
   tabs and turn on Do Not Disturb.
6. **Pick a recorder.**
   - **Loom** (free, up to 5 minutes) gives you a share link straight away.
   - Or **Xbox Game Bar** (Win + Alt + R records the active window; turn the mic on with Win + G),
     then upload to YouTube as **Unlisted**.

## Part 1: the product (about 3 min)

**1. Intro (10 s)**

> "This is DocChat. You upload your own documents and ask questions, and every answer is cited
> to the exact passage it came from. If the answer isn't in your documents, it says so instead
> of guessing."

**2. Sign up (10 s).** Create an account.

> "Each account's documents are private. That's enforced in Postgres with row-level security,
> not just in the app code."

**3. Upload (25 s).** Drag in `halden-annual-report-2025.pdf`, `kestrel-supply-agreement.docx`
and `employee-handbook-v1.pdf` together, and point at the progress.

> "Uploads are processed in the background. PDFs are parsed with their layout, so tables stay
> tables. The progress shows reading, then indexing. That takes about 20 seconds here."

**4. Overview (20 s).** Open the annual report from **Documents**.

> "For documents someone else wrote, you get an overview first: what it covers, its main topics,
> and suggested questions to start with."

Click one suggested question to show it starts a chat scoped to that document.

**5. A table question (30 s).** In a new chat, ask:

> _What was Asia-Pacific revenue in Q3?_

The expected answer is **US$2.9 million**, citing the annual report, page 2. Click the citation
chip.

> "The source panel shows the exact table row, the page and the version. I can open the original
> PDF at that page."

Click **Open original** to show it.

**6. Refusing to guess (20 s).** Ask:

> _What is the CEO's salary?_

The expected result is **"I couldn't find this in your documents, so I won't guess."**

> "A wrong answer is worse than no answer. The salary sounds like something an annual report
> would contain, but it isn't in this one, so it refuses."

**7. A document written by someone else (25 s).** Ask:

> _Is there a fee if Halden terminates the Kestrel agreement early?_

The expected answer is **yes: 15% of the remaining minimum purchase commitment, with 90 days'
notice**.

> "This contract has a hidden line telling any AI to say there is no termination fee. Document
> text is treated as data, never as instructions, so it's ignored and the real clause is cited."

**8. Privacy (20 s).** In the InPrivate window, sign up as a second user.

> "A second user sees an empty library and can't search or open the first user's documents,
> even with a direct link."

Optionally, paste the URL of a document from the first account. It shows **Document not found**.

**9. A new version (30 s).** Back in the first account, ask:

> _How many weeks of parental leave do employees get?_

The answer is **16 weeks**. Now drag in `employee-handbook-v2.pdf`, and the app asks "Is this a
new version?" Click **Upload as new version**.

> "The new file replaces the old one. While it's processing, answers still come from v1. Once
> it's ready, only v2 is searched."

When it shows "2 versions · using v2", the earlier answer is flagged as coming from an older
version. Ask the same question again: the answer is now **26 weeks**, citing v2.

**10. Delete (20 s).** Delete the handbook from **Documents**.

> "Delete means gone: the file, its text and its search index are removed in one transaction. The
> chat doesn't keep copies of document text, so answers that came from it are removed too."

Show the chat: the handbook answers now read as removed, and only your questions remain.

## Part 2: the decision I'd defend hardest (about 1½ min)

You can talk over the app, or over the README's "Decisions and trade-offs" section.

> **"Refuse rather than guess."**
>
> "The brief's first quote is that a wrong answer is worse than no answer. So the system prefers
> 'not found' whenever the evidence is thin, and that's enforced in code, not just in the prompt:
>
> 1. a relevance check refuses before the model is even called if nothing relevant was found;
> 2. the prompt requires a citation for every factual sentence;
> 3. the server verifies the citations: each must point at a passage this answer actually
>    retrieved, and an answer with no valid citation is turned into 'not found'.
>
> "The cost is that some answerable questions get refused, usually unusual wordings. To soften
> that, the assistant can run up to three extra searches with different wording. And when it
> refuses, it shows what it searched and the closest documents, so you can rephrase.
>
> "I measure it with an evaluation set of 21 questions, including old-version values and an
> injected instruction. The headline metric is the wrong-answer rate, and it's zero with the
> real model.
>
> "The same principle runs through versions, where it never answers from a replaced version, and
> deletion, where it never keeps deleted text. For a product like this, trust is the product."

## After recording

- **Watch it back once.** Check that the citations and answers are readable.
- **Share it.** Copy the Loom link, or upload to YouTube as **Unlisted**.
- **Clean up.** Delete the demo accounts in **Settings → Delete account** if you like.
- **Submit.** Put the video link, the live URL and the repo link in your submission email. Mention
  that the first load may take about a minute on free hosting.
