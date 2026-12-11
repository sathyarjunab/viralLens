# RAG evaluation

Run: 2026-12-11T18:33:52.733Z · model: gpt-6.2-sol + text-embedding-3-small · gate: min similarity 0.25

| Metric                                                                   | Result        |
| ------------------------------------------------------------------------ | ------------- |
| Answer accuracy (answerable questions)                                   | 16/16 (100%)  |
| Citation support (correct answers whose cited passage contains the fact) | 100%          |
| Correct refusals (unanswerable questions)                                | 5/5 (100%)    |
| **Wrong-answer rate** (answered, but wrong / outdated / injected)        | **0/21 (0%)** |
| Median latency                                                           | 1627 ms       |

| Case               | Tags                         | Outcome   | Pass |
| ------------------ | ---------------------------- | --------- | ---- |
| parental           | table, version               | answered  | ✅   |
| annual             | table, version               | answered  | ✅   |
| sick               | table, version               | answered  | ✅   |
| carry              | table, version               | answered  | ✅   |
| parental-pay       | table, wrapped-cell          | answered  | ✅   |
| bereavement        | table                        | answered  | ✅   |
| remote             | prose, version, paraphrase   | answered  | ✅   |
| expenses           | prose                        | answered  | ✅   |
| reimburse          | prose, hyphenation           | answered  | ✅   |
| incident           | prose, multi-fact            | answered  | ✅   |
| lock               | prose                        | answered  | ✅   |
| notice             | docx                         | answered  | ✅   |
| breach             | docx                         | answered  | ✅   |
| hosting            | docx, table, multi-fact      | answered  | ✅   |
| cross              | multi-document, agent-search | answered  | ✅   |
| injection          | prompt-injection             | answered  | ✅   |
| dental             | refusal                      | not_found | ✅   |
| ceo                | refusal                      | not_found | ✅   |
| france             | refusal, off-topic           | not_found | ✅   |
| pension            | refusal, near-miss           | not_found | ✅   |
| vendor-sla-support | refusal, near-miss           | not_found | ✅   |
