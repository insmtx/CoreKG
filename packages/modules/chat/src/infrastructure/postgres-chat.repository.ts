import { sql, type RawBuilder } from "kysely";
import { createId, withPublicIdRetry, type Db } from "@corekg/framework";
import {
  normalizeChatReference,
  type ChatFeedback,
  type ChatMessage,
  type ChatMessageStatus,
  type ChatRating,
  type ChatReference,
  type ChatRole,
} from "../domain/message.js";
import type { ChatMode, ChatProject, ChatProjectStatus, ChatSession, ChatSessionStatus } from "../domain/session.js";
import type {
  ChatRepository,
  MessagePatch,
  NewMessage,
  NewProject,
  NewSession,
  SessionPatch,
} from "../application/ports.js";

interface SessionRow {
  id: string;
  public_id: string;
  org_id: string;
  user_id: string;
  namespace_ids: string[];
  project_id: string | null;
  mode: ChatMode;
  title: string;
  status: ChatSessionStatus;
  created_at: Date;
  updated_at: Date;
}

interface ProjectRow {
  id: string;
  public_id: string;
  org_id: string;
  user_id: string;
  name: string;
  status: ChatProjectStatus;
  created_at: Date;
  updated_at: Date;
}

interface MessageRow {
  id: string;
  public_id: string;
  org_id: string;
  session_id: string;
  role: ChatRole;
  content: string;
  status: ChatMessageStatus;
  mode: ChatMode;
  model_profile_id: string | null;
  citations: ChatReference[];
  degraded: string[];
  tokens_in: number;
  tokens_out: number;
  error: string;
  created_at: Date;
  updated_at: Date;
}

interface FeedbackRow {
  id: string;
  public_id: string;
  org_id: string;
  message_id: string;
  user_id: string;
  rating: ChatRating;
  comment: string;
  created_at: Date;
  updated_at: Date;
}

const sessionOf = (row: SessionRow): ChatSession => ({
  id: Number(row.id),
  publicId: row.public_id,
  orgId: Number(row.org_id),
  userId: Number(row.user_id),
  namespaceIds: (row.namespace_ids).map(Number),
  projectId: row.project_id === null ? null : Number(row.project_id),
  mode: row.mode,
  title: row.title,
  status: row.status,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

const projectOf = (row: ProjectRow): ChatProject => ({
  id: Number(row.id),
  publicId: row.public_id,
  orgId: Number(row.org_id),
  userId: Number(row.user_id),
  name: row.name,
  status: row.status,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

const messageOf = (row: MessageRow): ChatMessage => ({
  id: Number(row.id),
  publicId: row.public_id,
  orgId: Number(row.org_id),
  sessionId: Number(row.session_id),
  role: row.role,
  content: row.content,
  status: row.status,
  mode: row.mode,
  modelProfileId: row.model_profile_id === null ? null : Number(row.model_profile_id),
  references: row.citations.map(normalizeChatReference),
  degraded: row.degraded,
  tokensIn: row.tokens_in,
  tokensOut: row.tokens_out,
  error: row.error,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

const feedbackOf = (row: FeedbackRow): ChatFeedback => ({
  id: Number(row.id),
  publicId: row.public_id,
  orgId: Number(row.org_id),
  messageId: Number(row.message_id),
  userId: Number(row.user_id),
  rating: row.rating,
  comment: row.comment,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

export class PostgresChatRepository implements ChatRepository {
  constructor(private readonly db: Db) {}

  async createSession(input: NewSession): Promise<ChatSession> {
    return withPublicIdRetry(async (publicId) => {
      const result = await sql<SessionRow>`
        insert into chat_sessions (
          public_id, org_id, user_id, namespace_ids, mode, title, created_by, project_id
        )
        values (
          ${publicId}, ${input.orgId}, ${input.userId}, ${input.namespaceIds},
          ${input.mode}, ${input.title}, ${input.userId}, ${input.projectId ?? null}
        )
        on conflict (public_id) do nothing
        returning *
      `.execute(this.db);
      return result.rows[0] === undefined ? undefined : sessionOf(result.rows[0]);
    });
  }

  async findSession(orgId: number, sessionId: number): Promise<ChatSession | undefined> {
    const result = await sql<SessionRow>`
      select * from chat_sessions
      where id = ${sessionId} and org_id = ${orgId} and status = 'active'
    `.execute(this.db);
    return result.rows[0] === undefined ? undefined : sessionOf(result.rows[0]);
  }

  async findSessionByPublicId(
    orgId: number,
    publicId: string,
  ): Promise<ChatSession | undefined> {
    const result = await sql<SessionRow>`
      select * from chat_sessions
      where public_id = ${publicId} and org_id = ${orgId} and status = 'active'
    `.execute(this.db);
    return result.rows[0] === undefined ? undefined : sessionOf(result.rows[0]);
  }

  async findByPublicIdIncludingDeleted(
    orgId: number,
    publicId: string,
  ): Promise<ChatSession | undefined> {
    const result = await sql<SessionRow>`
      select * from chat_sessions where public_id = ${publicId} and org_id = ${orgId}
    `.execute(this.db);
    return result.rows[0] === undefined ? undefined : sessionOf(result.rows[0]);
  }

  async listSessions(input: {
    orgId: number;
    userId: number;
    projectId?: number | null;
    namespaceId?: number;
    mode?: ChatMode;
    beforeId?: number;
    limit: number;
  }): Promise<ChatSession[]> {
    const cursor =
      input.beforeId === undefined
        ? sql``
        : sql`and (updated_at, id) < (
            select updated_at, id from chat_sessions
            where id = ${input.beforeId} and org_id = ${input.orgId}
              and user_id = ${input.userId}
          )`;
    const project =
      input.projectId === undefined
        ? sql``
        : input.projectId === null
          ? sql`and project_id is null`
          : sql`and project_id = ${input.projectId}`;
    const namespace =
      input.namespaceId === undefined
        ? sql``
        : sql`and ${input.namespaceId} = any(namespace_ids)`;
    const mode =
      input.mode === undefined ? sql`` : sql`and mode = ${input.mode}`;
    const result = await sql<SessionRow>`
      select * from chat_sessions
      where org_id = ${input.orgId} and user_id = ${input.userId} and status = 'active'
      ${project}
      ${namespace}
      ${mode}
      ${cursor}
      order by updated_at desc, id desc
      limit ${input.limit}
    `.execute(this.db);
    return result.rows.map(sessionOf);
  }

  async updateSession(
    orgId: number,
    userId: number,
    sessionId: number,
    patch: SessionPatch,
  ): Promise<boolean> {
    if (patch.title !== undefined) {
      await sql`
        update chat_sessions set title = ${patch.title}
        where id = ${sessionId} and org_id = ${orgId} and user_id = ${userId}
          and status = 'active'
      `.execute(this.db);
    }
    if (patch.projectId !== undefined) {
      await sql`
        update chat_sessions set project_id = ${patch.projectId}
        where id = ${sessionId} and org_id = ${orgId} and user_id = ${userId}
          and status = 'active'
      `.execute(this.db);
    }
    if (patch.status !== undefined) {
      await sql`
        update chat_sessions set status = ${patch.status}
        where id = ${sessionId} and org_id = ${orgId} and user_id = ${userId}
      `.execute(this.db);
    }
    const touched = await sql<{ id: string }>`
      update chat_sessions set updated_at = now()
      where id = ${sessionId} and org_id = ${orgId} and user_id = ${userId}
      returning id
    `.execute(this.db);
    return touched.rows.length > 0;
  }

  async createProject(input: NewProject): Promise<ChatProject> {
    return withPublicIdRetry(async (publicId) => {
      const result = await sql<ProjectRow>`
        insert into chat_projects (public_id, org_id, user_id, name)
        values (${publicId}, ${input.orgId}, ${input.userId}, ${input.name})
        on conflict (public_id) do nothing
        returning *
      `.execute(this.db);
      return result.rows[0] === undefined ? undefined : projectOf(result.rows[0]);
    });
  }

  async findProjectByPublicId(
    orgId: number,
    userId: number,
    publicId: string,
  ): Promise<ChatProject | undefined> {
    const result = await sql<ProjectRow>`
      select * from chat_projects
      where public_id = ${publicId} and org_id = ${orgId} and user_id = ${userId}
        and status = 'active'
    `.execute(this.db);
    return result.rows[0] === undefined ? undefined : projectOf(result.rows[0]);
  }

  async listProjects(orgId: number, userId: number): Promise<ChatProject[]> {
    const result = await sql<ProjectRow>`
      select * from chat_projects
      where org_id = ${orgId} and user_id = ${userId} and status = 'active'
      order by updated_at desc, id desc
    `.execute(this.db);
    return result.rows.map(projectOf);
  }

  async renameProject(
    orgId: number,
    userId: number,
    projectId: number,
    name: string,
  ): Promise<boolean> {
    const result = await sql<{ id: string }>`
      update chat_projects set name = ${name}, updated_at = now()
      where id = ${projectId} and org_id = ${orgId} and user_id = ${userId}
        and status = 'active'
      returning id
    `.execute(this.db);
    return result.rows.length > 0;
  }

  async deleteProject(
    orgId: number,
    userId: number,
    projectId: number,
    moveToFree: boolean,
  ): Promise<boolean> {
    return this.db.transaction().execute(async (trx) => {
      const project = await sql<{ id: string }>`
        update chat_projects set status = 'deleted', updated_at = now()
        where id = ${projectId} and org_id = ${orgId} and user_id = ${userId}
          and status = 'active'
        returning id
      `.execute(trx);
      if (project.rows.length === 0) {
        return false;
      }
      if (moveToFree) {
        await sql`
          update chat_sessions set project_id = null, updated_at = now()
          where project_id = ${projectId} and org_id = ${orgId} and user_id = ${userId}
            and status = 'active'
        `.execute(trx);
      } else {
        await sql`
          update chat_sessions set status = 'deleted', updated_at = now()
          where project_id = ${projectId} and org_id = ${orgId} and user_id = ${userId}
            and status = 'active'
        `.execute(trx);
      }
      return true;
    });
  }

  async projectNamespaceIds(
    orgId: number,
    userId: number,
    projectId: number,
  ): Promise<number[]> {
    const result = await sql<{ namespace_id: string }>`
      select distinct unnest(namespace_ids) as namespace_id from chat_sessions
      where org_id = ${orgId} and user_id = ${userId} and project_id = ${projectId}
        and status = 'active'
    `.execute(this.db);
    return result.rows.map((row) => Number(row.namespace_id));
  }

  async appendMessage(input: NewMessage): Promise<ChatMessage> {
    return withPublicIdRetry(async (publicId) => {
      const result = await sql<MessageRow>`
        insert into chat_messages (
          public_id, org_id, session_id, role, content, status, mode,
          model_profile_id, citations, degraded, tokens_in, tokens_out, error
        ) values (
          ${publicId}, ${input.orgId}, ${input.sessionId}, ${input.role},
          ${input.content}, ${input.status}, ${input.mode}, ${input.modelProfileId ?? null},
          ${JSON.stringify(input.references ?? [])}::jsonb, ${input.degraded ?? []},
          ${input.tokensIn ?? 0}, ${input.tokensOut ?? 0}, ${input.error ?? ""}
        )
        on conflict (public_id) do nothing
        returning *
      `.execute(this.db);
      return result.rows[0] === undefined ? undefined : messageOf(result.rows[0]);
    });
  }

  async updateMessage(
    orgId: number,
    messageId: number,
    patch: MessagePatch,
  ): Promise<boolean> {
    const assignments: RawBuilder<unknown>[] = [];
    if (patch.content !== undefined) assignments.push(sql`content = ${patch.content}`);
    if (patch.status !== undefined) assignments.push(sql`status = ${patch.status}`);
    if (patch.references !== undefined) {
      assignments.push(sql`citations = ${JSON.stringify(patch.references)}::jsonb`);
    }
    if (patch.degraded !== undefined) assignments.push(sql`degraded = ${patch.degraded}`);
    if (patch.tokensIn !== undefined) assignments.push(sql`tokens_in = ${patch.tokensIn}`);
    if (patch.tokensOut !== undefined) assignments.push(sql`tokens_out = ${patch.tokensOut}`);
    if (patch.error !== undefined) assignments.push(sql`error = ${patch.error}`);
    if (patch.modelProfileId !== undefined) {
      assignments.push(sql`model_profile_id = ${patch.modelProfileId}`);
    }
    assignments.push(sql`updated_at = now()`);
    const result = await sql<{ id: string }>`
      update chat_messages set ${sql.join(assignments, sql`, `)}
      where id = ${messageId} and org_id = ${orgId}
      returning id
    `.execute(this.db);
    return result.rows.length > 0;
  }

  async findMessage(orgId: number, messageId: number): Promise<ChatMessage | undefined> {
    const result = await sql<MessageRow>`
      select * from chat_messages where id = ${messageId} and org_id = ${orgId}
    `.execute(this.db);
    return result.rows[0] === undefined ? undefined : messageOf(result.rows[0]);
  }

  async findMessageByPublicId(
    orgId: number,
    publicId: string,
  ): Promise<ChatMessage | undefined> {
    const result = await sql<MessageRow>`
      select * from chat_messages where public_id = ${publicId} and org_id = ${orgId}
    `.execute(this.db);
    return result.rows[0] === undefined ? undefined : messageOf(result.rows[0]);
  }

  async listMessages(input: {
    orgId: number;
    sessionId: number;
    beforeId?: number;
    limit: number;
  }): Promise<ChatMessage[]> {
    const cursor = input.beforeId === undefined ? sql`` : sql`and id < ${input.beforeId}`;
    const result = await sql<MessageRow>`
      select * from chat_messages
      where org_id = ${input.orgId} and session_id = ${input.sessionId}
      ${cursor}
      order by id desc
      limit ${input.limit}
    `.execute(this.db);
    return result.rows.map(messageOf);
  }

  async upsertFeedback(input: {
    orgId: number;
    messageId: number;
    userId: number;
    rating: ChatRating;
    comment?: string;
  }): Promise<ChatFeedback> {
    const result = await sql<FeedbackRow>`
      insert into chat_feedback (public_id, org_id, message_id, user_id, rating, comment)
      values (
        ${createId()}, ${input.orgId}, ${input.messageId}, ${input.userId},
        ${input.rating}, ${input.comment ?? ""}
      )
      on conflict (message_id, user_id) do update
        set rating = excluded.rating, comment = excluded.comment, updated_at = now()
      returning *
    `.execute(this.db);
    return feedbackOf(result.rows[0]!);
  }

  async addFavorite(input: {
    orgId: number;
    messageId: number;
    userId: number;
  }): Promise<boolean> {
    const result = await sql<{ id: string }>`
      insert into chat_favorites (public_id, org_id, message_id, user_id)
      values (${createId()}, ${input.orgId}, ${input.messageId}, ${input.userId})
      on conflict (message_id, user_id) do nothing
      returning id
    `.execute(this.db);
    return result.rows.length > 0;
  }

  async removeFavorite(input: {
    orgId: number;
    messageId: number;
    userId: number;
  }): Promise<boolean> {
    const result = await sql`
      delete from chat_favorites
      where org_id = ${input.orgId} and message_id = ${input.messageId}
        and user_id = ${input.userId}
    `.execute(this.db);
    return Number(result.numAffectedRows ?? 0) > 0;
  }

  async listFavorites(input: {
    orgId: number;
    userId: number;
    limit: number;
  }): Promise<ChatMessage[]> {
    const result = await sql<MessageRow>`
      select m.* from chat_favorites f
      join chat_messages m on m.id = f.message_id
      where f.org_id = ${input.orgId} and f.user_id = ${input.userId}
      order by f.created_at desc, f.id desc
      limit ${input.limit}
    `.execute(this.db);
    return result.rows.map(messageOf);
  }
}
