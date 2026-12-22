# Evaluation datasets

## lework-v12.jsonl

50 Chinese queries over the single-document baseline corpus
`LeWork SaaS 轻量知识库：产品形态与技术方案（V1.2）.docx` (27 passages, 44 chunks).

- `namespace_ids` must point to a namespace containing **only that document**,
  otherwise duplicate copies of the same content (e.g. the PDF edition) distort
  Recall@10.
- `gold_ids` use the passage's first IR `block_id` instead of passage
  `public_id`: block ids are stable when a version is rebuilt with a new
  chunker strategy (rebuilding creates new passage rows/public ids), while the
  retrieval API exposes `evidence[].block_id` for each hit.
- `expected_evidence` carries the same block id so evidence citation accuracy is
  tracked alongside recall.
- Queries mix exact-terminology questions and semantic paraphrases so that
  `semantic` and `exact` modes can be compared on the same set.

Run from the repo root after the API and workers are up:

```bash
pnpm --filter @corekg/evaluation build
node packages/modules/evaluation/dist/runner/cli.js \
  --dataset packages/modules/evaluation/eval/datasets/lework-v12.jsonl \
  --base-url http://127.0.0.1:18080 \
  --token "$TOKEN" \
  --top-k 10 \
  --dataset-version lework-v12-pg-v2-semantic \
  --out docs/plans/evidence/2026-12-22-lework-v12-pg-v2-semantic-baseline.json
```

`smoke.jsonl` is the unit-test fixture with fake ids and is not a real baseline.

Add `--mode exact` (or `semantic`) to override the mode for every query.
