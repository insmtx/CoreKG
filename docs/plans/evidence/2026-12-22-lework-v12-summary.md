# LeWork V1.2 50 问检索基线（2026-12-22）

> 历史实验证据：文件名与配置中的 `v1`/`v2` 指当时实验使用的切块策略；切块 `v1`/`v2` 已于 2026-12-25 删除（现行默认 `v3`）。本目录报告与 JSON 作为历史结果保留，不代表现行默认策略，见 `docs/design/V3_2.4_语段与索引.md`。

## 数据集

- 文件：`packages/modules/evaluation/eval/datasets/lework-v12.jsonl`
- 语料：`eval-lework-v12` 命名空间（`eb8i1Bqa0XPp`）中的单个文档
  `LeWork SaaS 轻量知识库：产品形态与技术方案（V1.2）.docx`
  （27 个 passage / 44 个 chunk，全部已向量化）
- 50 条中文问法，覆盖 26 个一级/二级章节，包含原文术语问法与语义改写问法
- `gold_ids` / `expected_evidence` 使用该节第一个 IR block id（如 `b52`），
  避免重建切块生成新 passage public_id 后评测集失效
- dataset hash：`96e4938d1441...`

## 结果（top_k=10，rerank 启用）

| 报告 | 配置 | Recall@10 | NDCG@10 | 证据命中 | 平均耗时 |
|---|---|---|---|---|---|
| `2026-12-22-lework-v12-pg-v1-baseline.json` | PG 关键词 + 向量，chunker v1 | 1.0000 | 0.9926 | 1.0000 | 1433 ms |
| `2026-12-22-lework-v12-pg-v2-semantic-baseline.json` | PG，chunker v2，semantic | 1.0000 | 0.9926 | 1.0000 | 1527 ms |
| `2026-12-22-lework-v12-pg-v2-exact-baseline.json` | PG，chunker v2，exact | 1.0000 | 0.9926 | 1.0000 | 1528 ms |
| `2026-12-22-lework-v12-es-v2-baseline.json` | ES 关键词（`ke_test_v3`）+ PG 向量，chunker v2 | 1.0000 | 0.9926 | 1.0000 | 1517 ms |

唯一未满分问法：第 4 条「轻量知识库一期建设要达成什么目标？」，
gold `b9` 排在第 2 位（第 1 位为 `b5`），NDCG 0.6309。

## 结论与局限

- 当前单文档小型语料（27 篇）下 top_k=10 已接近上限，四种配置指标一致；
  该基线用于防止后续 chunker/权限改动造成回归，不足以区分 PG/ES 或
  semantic/exact 的细粒度差异。
- 后续（权限/ACL → 生命周期 → 版本回滚 → `/api/*` 与 MCP）需引入多文档语料
  （含干扰文档、无答案问法、多部门权限）扩充评测集。
- 复现命令见 `packages/modules/evaluation/eval/README.md`。
