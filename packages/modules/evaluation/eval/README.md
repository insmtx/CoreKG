# Evaluation datasets

## lework-v12.jsonl

50 Chinese queries over the single-document baseline corpus
`LeWork SaaS 轻量知识库：产品形态与技术方案（V1.2）.docx` (27 passages, 44 chunks).

- `namespace_ids` must point to a namespace containing **only that document**,
  otherwise duplicate copies of the same content (e.g. the PDF edition) distort
  Recall@10.
- `gold_ids` are passage `public_id`s of that document.
- `expected_evidence` uses the passage's first IR `block_id`, which is what the
  retrieval API returns in `evidence[].block_id`.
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
  --dataset-version lework-v12 \
  --out docs/plans/evidence/2026-12-22-lework-v12-baseline.json
```

`smoke.jsonl` is the unit-test fixture with fake ids and is not a real baseline.
