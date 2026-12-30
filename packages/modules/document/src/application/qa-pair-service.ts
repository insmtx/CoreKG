import { AppError, createId, withTransaction } from "@corekg/framework";
import {
  normalizeAnswer,
  normalizeQuestion,
  type QaPair,
  type QaPairWithChildren,
} from "../domain/qa-pair.js";
import type { QaPairServiceDeps, Trx } from "./ports.js";

const NOT_FOUND = (): AppError => new AppError("qa_pair_not_found", 404, "qa_pair_not_found");
const INVALID = (message: string): AppError => new AppError("invalid_argument", 400, message);

const MAX_QUESTION = 4000;

export interface QaPairInput {
  orgId: number;
  namespaceId: number;
  actorId: number;
  question: string;
  answer: string;
  subQuestions?: string[];
  sourceFrom?: string;
  sourceDocumentPublicId?: string | null | undefined;
  sourceSheetPublicId?: string | null | undefined;
  sourceRow?: number | null | undefined;
}

export interface QaPairPatch {
  orgId: number;
  actorId: number;
  publicId: string;
  question?: string;
  answer?: string;
  enabled?: boolean;
  subQuestions?: Array<{ id?: string; question: string; deleted?: boolean }>;
}

function cleanSubQuestions(values: unknown): string[] {
  if (values === undefined) {
    return [];
  }
  if (!Array.isArray(values)) {
    throw INVALID("sub_questions_invalid");
  }
  const seen = new Set<string>();
  const out: string[] = [];
  for (const value of values) {
    if (typeof value !== "string") {
      throw INVALID("sub_questions_invalid");
    }
    const question = value.trim();
    if (question === "" || seen.has(question)) {
      continue;
    }
    if (question.length > MAX_QUESTION) {
      throw INVALID("question_too_long");
    }
    seen.add(question);
    out.push(question);
  }
  return out;
}

/** QA pair management for QA-type knowledge bases (`forest_type = qa`). */
export class QaPairService {
  constructor(private readonly deps: QaPairServiceDeps) {}

  async mainQuestions(orgId: number, namespaceId: number): Promise<string[]> {
    return this.deps.repository.listMainQuestions(orgId, namespaceId);
  }

  async list(input: {
    orgId: number;
    namespaceId: number;
    offset: number;
    limit: number;
    q?: string;
  }): Promise<{ items: QaPairWithChildren[]; total: number }> {
    const page = await this.deps.repository.list(input.orgId, input.namespaceId, {
      offset: input.offset,
      limit: input.limit,
      ...(input.q === undefined || input.q === "" ? {} : { q: input.q }),
    });
    const children = await this.deps.repository.children(
      input.orgId,
      page.items.map((item) => item.id),
    );
    const byParent = new Map<number, QaPair[]>();
    for (const child of children) {
      const list = byParent.get(child.parentId as number) ?? [];
      list.push(child);
      byParent.set(child.parentId as number, list);
    }
    return {
      items: page.items.map((item) => ({
        ...item,
        subQuestions: byParent.get(item.id) ?? [],
      })),
      total: page.total,
    };
  }

  async create(input: QaPairInput): Promise<QaPairWithChildren> {
    const question = normalizeQuestion(input.question);
    const answer = normalizeAnswer(input.answer);
    const subQuestions = cleanSubQuestions(input.subQuestions);
    const created = await withTransaction(this.deps.db, async (trx) => {
      const main = await this.deps.repository.create(trx, {
        publicId: createId(),
        orgId: input.orgId,
        namespaceId: input.namespaceId,
        parentId: null,
        question,
        answer,
        sourceFrom: input.sourceFrom ?? "manul_import",
        sourceDocumentPublicId: input.sourceDocumentPublicId ?? null,
        sourceSheetPublicId: input.sourceSheetPublicId ?? null,
        sourceRow: input.sourceRow ?? null,
        createdBy: input.actorId,
      });
      const children: QaPair[] = [];
      for (const childQuestion of subQuestions) {
        children.push(await this.insertChild(trx, main, childQuestion, input.actorId));
      }
      return { ...main, subQuestions: children };
    });
    return created;
  }

  async update(input: QaPairPatch): Promise<QaPairWithChildren> {
    const main = await this.requirePair(input.orgId, input.publicId);
    if (main.parentId !== null) {
      throw INVALID("qa_pair_is_sub_question");
    }
    const question = input.question === undefined ? undefined : normalizeQuestion(input.question);
    const answer = input.answer === undefined ? undefined : normalizeAnswer(input.answer);
    return withTransaction(this.deps.db, async (trx) => {
      const updated =
        question === undefined && answer === undefined && input.enabled === undefined
          ? main
          : await this.deps.repository.update(trx, {
              id: main.id,
              ...(question === undefined ? {} : { question }),
              ...(answer === undefined ? {} : { answer }),
              ...(input.enabled === undefined
                ? {}
                : { status: input.enabled ? ("active" as const) : ("disabled" as const) }),
            });
      const children =
        input.subQuestions === undefined
          ? await this.deps.repository.children(input.orgId, [main.id])
          : await this.syncChildren(trx, main, input.subQuestions, input.actorId);
      return { ...updated, subQuestions: children };
    });
  }

  async delete(input: { orgId: number; publicId: string }): Promise<void> {
    const pair = await this.requirePair(input.orgId, input.publicId);
    await withTransaction(this.deps.db, (trx) => this.deps.repository.delete(trx, pair.id));
  }

  async get(input: { orgId: number; publicId: string }): Promise<QaPair> {
    return this.requirePair(input.orgId, input.publicId);
  }

  async setEnabled(input: {
    orgId: number;
    publicIds: string[];
    enabled: boolean;
  }): Promise<number> {
    return this.deps.repository.setEnabled(input);
  }

  async bulkCreate(input: {
    orgId: number;
    namespaceId: number;
    actorId: number;
    items: Array<{
      question: string;
      answer: string;
      sourceDocumentPublicId?: string | undefined;
      sourceSheetPublicId?: string | undefined;
      sourceRow?: number | undefined;
    }>;
    sourceFrom?: string;
  }): Promise<number> {
    if (input.items.length === 0) {
      throw INVALID("items_required");
    }
    const items = input.items.map((item) => {
      const sourceDocumentPublicId = item.sourceDocumentPublicId?.trim();
      const sourceSheetPublicId = item.sourceSheetPublicId?.trim();
      if (sourceSheetPublicId !== undefined && sourceSheetPublicId !== "" && !sourceDocumentPublicId) {
        throw INVALID("source_document_required");
      }
      if (item.sourceRow !== undefined && (!Number.isInteger(item.sourceRow) || item.sourceRow <= 0)) {
        throw INVALID("source_row_invalid");
      }
      if (item.sourceRow !== undefined && (!sourceSheetPublicId || sourceSheetPublicId === "")) {
        throw INVALID("source_sheet_required");
      }
      return {
        question: normalizeQuestion(item.question),
        answer: normalizeAnswer(item.answer),
        sourceDocumentPublicId:
          sourceDocumentPublicId === undefined || sourceDocumentPublicId === ""
            ? null
            : sourceDocumentPublicId,
        sourceSheetPublicId:
          sourceSheetPublicId === undefined || sourceSheetPublicId === ""
            ? null
            : sourceSheetPublicId,
        sourceRow: item.sourceRow ?? null,
      };
    });
    await withTransaction(this.deps.db, async (trx) => {
      for (const item of items) {
        await this.deps.repository.create(trx, {
          publicId: createId(),
          orgId: input.orgId,
          namespaceId: input.namespaceId,
          parentId: null,
          question: item.question,
          answer: item.answer,
          sourceFrom: input.sourceFrom ?? "file_import",
          sourceDocumentPublicId: item.sourceDocumentPublicId,
          sourceSheetPublicId: item.sourceSheetPublicId,
          sourceRow: item.sourceRow,
          createdBy: input.actorId,
        });
      }
    });
    return items.length;
  }

  private async requirePair(orgId: number, publicId: string): Promise<QaPair> {
    const pair = await this.deps.repository.findByPublicId(orgId, publicId);
    if (pair === undefined) {
      throw NOT_FOUND();
    }
    return pair;
  }

  private insertChild(
    trx: Trx,
    main: QaPair,
    question: string,
    actorId: number,
  ): Promise<QaPair> {
    return this.deps.repository.create(trx, {
      publicId: createId(),
      orgId: main.orgId,
      namespaceId: main.namespaceId,
      parentId: main.id,
      question,
      answer: "",
      sourceFrom: main.sourceFrom,
      sourceDocumentPublicId: main.sourceDocumentPublicId,
      sourceSheetPublicId: main.sourceSheetPublicId,
      sourceRow: main.sourceRow,
      createdBy: actorId,
    });
  }

  private async syncChildren(
    trx: Trx,
    main: QaPair,
    incoming: Array<{ id?: string; question: string; deleted?: boolean }>,
    actorId: number,
  ): Promise<QaPair[]> {
    const existing = await this.deps.repository.children(main.orgId, [main.id]);
    const byPublicId = new Map(existing.map((child) => [child.publicId, child]));
    const kept = new Set<string>();
    const result: QaPair[] = [];
    for (const entry of incoming) {
      if (typeof entry.question !== "string") {
        throw INVALID("sub_questions_invalid");
      }
      const question = entry.question.trim();
      if (entry.id !== undefined) {
        const child = byPublicId.get(entry.id);
        if (child === undefined) {
          throw NOT_FOUND();
        }
        if (entry.deleted === true || question === "") {
          await this.deps.repository.delete(trx, child.id);
          continue;
        }
        kept.add(child.publicId);
        if (child.question === question) {
          result.push(child);
        } else {
          result.push(
            await this.deps.repository.update(trx, {
              id: child.id,
              question: normalizeQuestion(question),
            }),
          );
        }
        continue;
      }
      if (entry.deleted === true || question === "") {
        continue;
      }
      const created = await this.insertChild(trx, main, normalizeQuestion(question), actorId);
      kept.add(created.publicId);
      result.push(created);
    }
    for (const child of existing) {
      if (!kept.has(child.publicId)) {
        await this.deps.repository.delete(trx, child.id);
      }
    }
    return result;
  }
}
