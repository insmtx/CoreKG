import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { sql } from "kysely";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, createId, destroyDb, runMigrations, type Db } from "@corekg/framework";
import { PostgresChatRepository } from "../src/infrastructure/postgres-chat.repository.js";

const url = process.env.TEST_DATABASE_URL;
const schema = `chat_repo_${randomBytes(4).toString("hex")}`;
const repoRoot = join(import.meta.dirname, "../../../..");

describe.skipIf(!url)("chat repository", () => {
  let db: Db;
  let repo: PostgresChatRepository;
  let orgId: number;
  let otherOrgId: number;
  let userId: number;
  let spaceId: number;

  beforeAll(async () => {
    const admin = createDb(url as string);
    await sql`create schema ${sql.id(schema)}`.execute(admin);
    await destroyDb(admin);
    const scoped = new URL(url as string);
    scoped.searchParams.set("options", `-c search_path=${schema}`);
    db = createDb(scoped.toString());
    await runMigrations(db, join(repoRoot, "database/migrations"));
    repo = new PostgresChatRepository(db);

    const org = await sql<{ id: string }>`
      insert into organizations (public_id, name) values (${createId()}, 'Acme') returning id
    `.execute(db);
    orgId = Number(org.rows[0]!.id);
    const other = await sql<{ id: string }>`
      insert into organizations (public_id, name) values (${createId()}, 'Other') returning id
    `.execute(db);
    otherOrgId = Number(other.rows[0]!.id);
    const user = await sql<{ id: string }>`
      insert into users (public_id, email) values (${createId()}, 'chat@example.test') returning id
    `.execute(db);
    userId = Number(user.rows[0]!.id);
    const workspace = await sql<{ id: string }>`
      insert into knowledge_workspaces (public_id, org_id, name)
      values (${createId()}, ${orgId}, 'Main') returning id
    `.execute(db);
    const space = await sql<{ id: string }>`
      insert into knowledge_spaces (public_id, org_id, workspace_id, name)
      values (${createId()}, ${orgId}, ${Number(workspace.rows[0]!.id)}, 'Team') returning id
    `.execute(db);
    spaceId = Number(space.rows[0]!.id);
  });

  afterAll(async () => {
    if (db !== undefined) {
      await destroyDb(db);
    }
    const admin = createDb(url as string);
    await sql`drop schema ${sql.id(schema)} cascade`.execute(admin);
    await destroyDb(admin);
  });

  async function session(title: string) {
    return repo.createSession({
      orgId,
      userId,
      namespaceIds: [spaceId],
      mode: "forest",
      title,
    });
  }

  it("creates, lists, renames and soft deletes sessions", async () => {
    const first = await session("First");
    const second = await session("Second");
    expect(first.namespaceIds).toEqual([spaceId]);
    expect(await repo.findSessionByPublicId(orgId, first.publicId)).toMatchObject({
      id: first.id,
      title: "First",
    });
    expect(await repo.findSession(otherOrgId, first.id)).toBeUndefined();

    const listed = await repo.listSessions({ orgId, userId, limit: 10 });
    expect(listed.map((item) => item.id)).toEqual([second.id, first.id]);

    expect(await repo.updateSession(orgId, userId, first.id, { title: "Renamed" })).toBe(true);
    expect((await repo.findSession(orgId, first.id))?.title).toBe("Renamed");
    expect(await repo.updateSession(otherOrgId, userId, first.id, { title: "Nope" })).toBe(false);

    expect(await repo.updateSession(orgId, userId, first.id, { status: "deleted" })).toBe(true);
    expect(await repo.findSession(orgId, first.id)).toBeUndefined();
    expect(await repo.findSessionByPublicId(orgId, first.publicId)).toBeUndefined();
    expect(
      (await repo.findByPublicIdIncludingDeleted(orgId, first.publicId))?.status,
    ).toBe("deleted");

    const remaining = await repo.listSessions({ orgId, userId, limit: 1 });
    expect(remaining.map((item) => item.id)).toEqual([second.id]);
    const older = await repo.listSessions({
      orgId,
      userId,
      beforeId: second.id,
      limit: 1,
    });
    expect(older).toEqual([]);
  });

  it("appends messages and pages them backwards", async () => {
    const created = await session("Messages");
    const question = await repo.appendMessage({
      orgId,
      sessionId: created.id,
      role: "user",
      content: "What is the policy?",
      status: "completed",
      mode: "forest",
    });
    const answer = await repo.appendMessage({
      orgId,
      sessionId: created.id,
      role: "assistant",
      content: "It is documented.",
      status: "streaming",
      mode: "forest",
      references: [
        {
          refPublicId: "P1",
          passagePublicId: "P1",
          documentPublicId: "D1",
          documentVersionPublicId: "V1",
          type: "document_passage",
          page: 2,
          blockId: "b1",
        },
      ],
    });
    expect(question.publicId).toMatch(/^[0-9A-Za-z]{12}$/);
    expect(answer.status).toBe("streaming");

    const page = await repo.listMessages({ orgId, sessionId: created.id, limit: 10 });
    expect(page.map((item) => item.id)).toEqual([answer.id, question.id]);

    const before = await repo.listMessages({
      orgId,
      sessionId: created.id,
      beforeId: answer.id,
      limit: 10,
    });
    expect(before.map((item) => item.id)).toEqual([question.id]);

    expect(
      await repo.updateMessage(orgId, answer.id, {
        content: "It is documented.",
        status: "completed",
        tokensIn: 10,
        tokensOut: 4,
        degraded: ["rerank_unavailable"],
      }),
    ).toBe(true);
    const stored = await repo.findMessageByPublicId(orgId, answer.publicId);
    expect(stored).toMatchObject({
      status: "completed",
      tokensIn: 10,
      tokensOut: 4,
      degraded: ["rerank_unavailable"],
    });
    expect(stored?.references[0]?.passagePublicId).toBe("P1");
    expect(await repo.updateMessage(otherOrgId, answer.id, { content: "x" })).toBe(false);
  });

  it("rejects an unknown message status in the database", async () => {
    const created = await session("Bad");
    await expect(
      sql`
        insert into chat_messages (public_id, org_id, session_id, role, status)
        values (${createId()}, ${orgId}, ${created.id}, 'assistant', 'done')
      `.execute(db),
    ).rejects.toThrow();
  });

  it("upserts feedback and keeps favorites idempotent", async () => {
    const created = await session("Feedback");
    const message = await repo.appendMessage({
      orgId,
      sessionId: created.id,
      role: "assistant",
      content: "answer",
      status: "completed",
      mode: "direct",
    });

    const like = await repo.upsertFeedback({
      orgId,
      messageId: message.id,
      userId,
      rating: "like",
    });
    expect(like.rating).toBe("like");
    const changed = await repo.upsertFeedback({
      orgId,
      messageId: message.id,
      userId,
      rating: "dislike",
      comment: "wrong",
    });
    expect(changed).toMatchObject({ rating: "dislike", comment: "wrong" });
    expect(changed.publicId).toBe(like.publicId);

    expect(await repo.addFavorite({ orgId, messageId: message.id, userId })).toBe(true);
    expect(await repo.addFavorite({ orgId, messageId: message.id, userId })).toBe(false);
    const favorites = await repo.listFavorites({ orgId, userId, limit: 10 });
    expect(favorites.map((item) => item.id)).toEqual([message.id]);
    expect(await repo.removeFavorite({ orgId, messageId: message.id, userId })).toBe(true);
    expect(await repo.removeFavorite({ orgId, messageId: message.id, userId })).toBe(false);
    expect(await repo.listFavorites({ orgId, userId, limit: 10 })).toEqual([]);
  });

  it("groups sessions into projects and derives the project's spaces", async () => {
    const project = await repo.createProject({ orgId, userId, name: "Renewal" });
    expect(await repo.findProjectByPublicId(otherOrgId, userId, project.publicId)).toBeUndefined();
    expect(await repo.findProjectByPublicId(orgId, userId + 1, project.publicId)).toBeUndefined();

    const grouped = await repo.createSession({
      orgId,
      userId,
      namespaceIds: [spaceId],
      mode: "forest",
      title: "Grouped",
      projectId: project.id,
    });
    const loose = await session("Loose");

    const all = await repo.listSessions({ orgId, userId, limit: 10 });
    expect(all.map((item) => item.id)).toEqual(
      expect.arrayContaining([loose.id, grouped.id]),
    );
    const inProject = await repo.listSessions({
      orgId,
      userId,
      projectId: project.id,
      limit: 10,
    });
    expect(inProject.map((item) => item.id)).toEqual([grouped.id]);
    const ungrouped = await repo.listSessions({
      orgId,
      userId,
      projectId: null,
      limit: 10,
    });
    expect(ungrouped.map((item) => item.id)).toContain(loose.id);
    expect(ungrouped.map((item) => item.id)).not.toContain(grouped.id);
    expect(await repo.projectNamespaceIds(orgId, userId, project.id)).toEqual([spaceId]);

    expect(await repo.updateSession(orgId, userId, grouped.id, { projectId: null })).toBe(true);
    expect((await repo.findSession(orgId, grouped.id))?.projectId).toBeNull();
    expect(await repo.projectNamespaceIds(orgId, userId, project.id)).toEqual([]);

    expect(await repo.renameProject(orgId, userId, project.id, "Renewal 2")).toBe(true);
    expect(
      (await repo.findProjectByPublicId(orgId, userId, project.publicId))?.name,
    ).toBe("Renewal 2");
    expect(await repo.renameProject(otherOrgId, userId, project.id, "Nope")).toBe(false);
  });

  it("deletes a project with or without keeping its sessions", async () => {
    const kept = await repo.createProject({ orgId, userId, name: "Keep" });
    const keptSession = await repo.createSession({
      orgId,
      userId,
      namespaceIds: [spaceId],
      mode: "forest",
      title: "Kept",
      projectId: kept.id,
    });
    expect(await repo.deleteProject(orgId, userId, kept.id, true)).toBe(true);
    expect(
      await repo.findProjectByPublicId(orgId, userId, kept.publicId),
    ).toBeUndefined();
    expect((await repo.findSession(orgId, keptSession.id))?.projectId).toBeNull();

    const dropped = await repo.createProject({ orgId, userId, name: "Drop" });
    const droppedSession = await repo.createSession({
      orgId,
      userId,
      namespaceIds: [spaceId],
      mode: "forest",
      title: "Dropped",
      projectId: dropped.id,
    });
    expect(await repo.deleteProject(orgId, userId, dropped.id, false)).toBe(true);
    expect(await repo.findSession(orgId, droppedSession.id)).toBeUndefined();
    expect(await repo.deleteProject(orgId, userId, dropped.id, false)).toBe(false);
  });
});
