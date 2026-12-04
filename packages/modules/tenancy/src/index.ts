export { createTenancyModule, TenancyModule, createTenancyAuthenticator } from "./module.js";
export { createSpaceDirectory } from "./space-directory.js";
export type { SpaceDirectory } from "./space-directory.js";
export { createSpaceWriter } from "./space-writer.js";
export type { SpaceWriter } from "./space-writer.js";
export type { TenancyModuleDeps } from "./module.js";
export type { Authenticator } from "./interfaces/authentication.js";
export type { EmailSender, OAuthProvider, SmsSender } from "./application/external-ports.js";
export type { Space, SpaceType, User, Workspace } from "./domain/tenancy.js";
