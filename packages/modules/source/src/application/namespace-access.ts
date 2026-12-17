/** Caller shape shared by source route principals and worker identities. */
export interface NamespacePrincipal {
  kind: "user" | "api_key";
  userId: number;
  orgId: number;
  apiKeyId?: number | undefined;
}

/** Namespace permission boundary injected by the assembly layer. */
export interface NamespaceAccess {
  requireRead(principal: NamespacePrincipal, namespaceId: number): Promise<void>;
  listReadableNamespaceIds(principal: NamespacePrincipal): Promise<number[]>;
}
