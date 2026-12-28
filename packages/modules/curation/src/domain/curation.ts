export type ReviewDecision = "approved" | "rejected" | "conflicted";
export type PublishAction = "publish" | "update" | "deprecate" | "delete" | "restore";
export type PublishTarget = "entity" | "relation" | "fact" | "event";
export type PublishRecordActorType = "user" | "api_key" | "system";