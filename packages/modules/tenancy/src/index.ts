export { createTenancyModule, TenancyModule, createTenancyAuthenticator } from "./module.js";
export type { TenancyModuleDeps } from "./module.js";
export type { Authenticator } from "./interfaces/authentication.js";
export type { EmailSender, OAuthProvider, SmsSender } from "./application/external-ports.js";
export type { Space, SpaceType, User, Workspace } from "./domain/tenancy.js";
