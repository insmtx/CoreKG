import type {
  ChatFeedback,
  ChatMessage,
  ChatRating,
  ChatProject,
  ChatRepository,
  ChatSession,
  MessagePatch,
  NewMessage,
  NewProject,
  NewSession,
  SessionPatch,
} from "../../src/index.js";

const now = () => new Date("2026-12-04T00:00:00Z");
let seq = 0;

function publicId(): string {
  seq += 1;
  return String(seq).padStart(12, "0");
}

/** In-memory `ChatRepository`; enough for service tests that never touch SQL. */
export class FakeChatRepository implements ChatRepository {
  sessions: ChatSession[] = [];
  projects: ChatProject[] = [];
  messages: ChatMessage[] = [];
  feedback: ChatFeedback[] = [];
  favorites: Array<{ messageId: number; userId: number; at: Date }> = [];

  async createSession(input: NewSession): Promise<ChatSession> {
    const session: ChatSession = {
      id: this.sessions.length + 1,
      publicId: publicId(),
      orgId: input.orgId,
      userId: input.userId,
      namespaceIds: input.namespaceIds,
      projectId: input.projectId ?? null,
      mode: input.mode,
      title: input.title,
      status: "active",
      createdAt: now(),
      updatedAt: now(),
    };
    this.sessions.push(session);
    return session;
  }

  async findSession(orgId: number, sessionId: number): Promise<ChatSession | undefined> {
    return this.sessions.find(
      (session) =>
        session.id === sessionId && session.orgId === orgId && session.status === "active",
    );
  }

  async findSessionByPublicId(
    orgId: number,
    publicIdValue: string,
  ): Promise<ChatSession | undefined> {
    return this.sessions.find(
      (session) =>
        session.publicId === publicIdValue &&
        session.orgId === orgId &&
        session.status === "active",
    );
  }

  async findByPublicIdIncludingDeleted(
    orgId: number,
    publicIdValue: string,
  ): Promise<ChatSession | undefined> {
    return this.sessions.find(
      (session) => session.publicId === publicIdValue && session.orgId === orgId,
    );
  }

  async listSessions(input: {
    orgId: number;
    userId: number;
    projectId?: number | null;
    namespaceId?: number;
    mode?: ChatSession["mode"];
    beforeId?: number;
    limit: number;
  }): Promise<ChatSession[]> {
    return this.sessions
      .filter(
        (session) =>
          session.orgId === input.orgId &&
          session.userId === input.userId &&
          session.status === "active" &&
          (input.projectId === undefined || session.projectId === input.projectId) &&
          (input.namespaceId === undefined || session.namespaceIds.includes(input.namespaceId)) &&
          (input.mode === undefined || session.mode === input.mode) &&
          (input.beforeId === undefined || session.id < input.beforeId),
      )
      .sort((a, b) => b.id - a.id)
      .slice(0, input.limit);
  }

  async updateSession(
    orgId: number,
    userId: number,
    sessionId: number,
    patch: SessionPatch,
  ): Promise<boolean> {
    const session = this.sessions.find(
      (item) => item.id === sessionId && item.orgId === orgId && item.userId === userId,
    );
    if (session === undefined) {
      return false;
    }
    if (patch.title !== undefined) session.title = patch.title;
    if (patch.status !== undefined) session.status = patch.status;
    if (patch.projectId !== undefined) session.projectId = patch.projectId;
    session.updatedAt = now();
    return true;
  }

  async createProject(input: NewProject): Promise<ChatProject> {
    const project: ChatProject = {
      id: this.projects.length + 1,
      publicId: publicId(),
      orgId: input.orgId,
      userId: input.userId,
      name: input.name,
      status: "active",
      createdAt: now(),
      updatedAt: now(),
    };
    this.projects.push(project);
    return project;
  }

  async findProjectByPublicId(
    orgId: number,
    userId: number,
    publicIdValue: string,
  ): Promise<ChatProject | undefined> {
    return this.projects.find(
      (project) =>
        project.publicId === publicIdValue &&
        project.orgId === orgId &&
        project.userId === userId &&
        project.status === "active",
    );
  }

  async listProjects(orgId: number, userId: number): Promise<ChatProject[]> {
    return this.projects.filter(
      (project) =>
        project.orgId === orgId && project.userId === userId && project.status === "active",
    );
  }

  async renameProject(
    orgId: number,
    userId: number,
    projectId: number,
    name: string,
  ): Promise<boolean> {
    const project = this.projects.find(
      (item) =>
        item.id === projectId &&
        item.orgId === orgId &&
        item.userId === userId &&
        item.status === "active",
    );
    if (project === undefined) return false;
    project.name = name;
    project.updatedAt = now();
    return true;
  }

  async deleteProject(
    orgId: number,
    userId: number,
    projectId: number,
    moveToFree: boolean,
  ): Promise<boolean> {
    const project = this.projects.find(
      (item) =>
        item.id === projectId &&
        item.orgId === orgId &&
        item.userId === userId &&
        item.status === "active",
    );
    if (project === undefined) return false;
    project.status = "deleted";
    for (const session of this.sessions) {
      if (session.projectId !== projectId) continue;
      session.projectId = null;
      if (!moveToFree) session.status = "deleted";
    }
    return true;
  }

  async projectNamespaceIds(
    orgId: number,
    userId: number,
    projectId: number,
  ): Promise<number[]> {
    const ids = new Set<number>();
    for (const session of this.sessions) {
      if (
        session.orgId === orgId &&
        session.userId === userId &&
        session.projectId === projectId &&
        session.status === "active"
      ) {
        session.namespaceIds.forEach((id) => ids.add(id));
      }
    }
    return [...ids];
  }

  async appendMessage(input: NewMessage): Promise<ChatMessage> {
    const message: ChatMessage = {
      id: this.messages.length + 1,
      publicId: publicId(),
      orgId: input.orgId,
      sessionId: input.sessionId,
      role: input.role,
      content: input.content,
      status: input.status,
      mode: input.mode,
      modelProfileId: input.modelProfileId ?? null,
      references: input.references ?? [],
      degraded: input.degraded ?? [],
      tokensIn: input.tokensIn ?? 0,
      tokensOut: input.tokensOut ?? 0,
      error: input.error ?? "",
      createdAt: now(),
      updatedAt: now(),
    };
    this.messages.push(message);
    return message;
  }

  async updateMessage(
    orgId: number,
    messageId: number,
    patch: MessagePatch,
  ): Promise<boolean> {
    const message = this.messages.find(
      (item) => item.id === messageId && item.orgId === orgId,
    );
    if (message === undefined) {
      return false;
    }
    Object.assign(message, patch);
    message.updatedAt = now();
    return true;
  }

  async findMessage(orgId: number, messageId: number): Promise<ChatMessage | undefined> {
    return this.messages.find((item) => item.id === messageId && item.orgId === orgId);
  }

  async findMessageByPublicId(
    orgId: number,
    publicIdValue: string,
  ): Promise<ChatMessage | undefined> {
    return this.messages.find(
      (item) => item.publicId === publicIdValue && item.orgId === orgId,
    );
  }

  async listMessages(input: {
    orgId: number;
    sessionId: number;
    beforeId?: number;
    limit: number;
  }): Promise<ChatMessage[]> {
    return this.messages
      .filter(
        (message) =>
          message.orgId === input.orgId &&
          message.sessionId === input.sessionId &&
          (input.beforeId === undefined || message.id < input.beforeId),
      )
      .sort((a, b) => b.id - a.id)
      .slice(0, input.limit);
  }

  async upsertFeedback(input: {
    orgId: number;
    messageId: number;
    userId: number;
    rating: ChatRating;
    comment?: string;
  }): Promise<ChatFeedback> {
    const existing = this.feedback.find(
      (item) => item.messageId === input.messageId && item.userId === input.userId,
    );
    if (existing !== undefined) {
      existing.rating = input.rating;
      existing.comment = input.comment ?? "";
      existing.updatedAt = now();
      return existing;
    }
    const created: ChatFeedback = {
      id: this.feedback.length + 1,
      publicId: publicId(),
      orgId: input.orgId,
      messageId: input.messageId,
      userId: input.userId,
      rating: input.rating,
      comment: input.comment ?? "",
      createdAt: now(),
      updatedAt: now(),
    };
    this.feedback.push(created);
    return created;
  }

  async addFavorite(input: {
    orgId: number;
    messageId: number;
    userId: number;
  }): Promise<boolean> {
    const exists = this.favorites.some(
      (item) => item.messageId === input.messageId && item.userId === input.userId,
    );
    if (exists) {
      return false;
    }
    this.favorites.push({ messageId: input.messageId, userId: input.userId, at: now() });
    return true;
  }

  async removeFavorite(input: {
    orgId: number;
    messageId: number;
    userId: number;
  }): Promise<boolean> {
    const before = this.favorites.length;
    this.favorites = this.favorites.filter(
      (item) => !(item.messageId === input.messageId && item.userId === input.userId),
    );
    return this.favorites.length < before;
  }

  async listFavorites(input: {
    orgId: number;
    userId: number;
    limit: number;
  }): Promise<ChatMessage[]> {
    return this.favorites
      .filter((favorite) => favorite.userId === input.userId)
      .sort((a, b) => b.at.getTime() - a.at.getTime())
      .map((favorite) => this.messages.find((message) => message.id === favorite.messageId))
      .filter((message): message is ChatMessage => message !== undefined)
      .slice(0, input.limit);
  }
}
