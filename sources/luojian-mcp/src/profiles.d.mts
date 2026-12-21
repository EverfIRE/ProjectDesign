export type ProfileContext = { root?: string; sessionId?: string };
export type ProfileScope = "default" | "project" | "session";
export type ProfileOverride = { target?: { url: string; projectId?: string }; hookEnabled?: boolean };
export type ProfileTarget = { url: string; projectId?: string; hookEnabled: boolean; scope: string; hookScope: string };
export type ProfileView = {
  root?: string;
  session: boolean;
  initial: ProfileTarget;
  effective: ProfileTarget;
  overrides: Partial<Record<ProfileScope, ProfileOverride>>;
  revision: string;
};
export const defaultUrl: string;
export const profileEnvNames: string[];
export function profileDirectory(): string;
export function sessionFrom(meta?: unknown, env?: Record<string, string | undefined>): string | undefined;
export function rememberContext(sessionId: string | undefined, cwd: string): Promise<void>;
export function resolveProfile(context?: ProfileContext): Promise<{
  view: ProfileView; namespace?: string; identity: string;
}>;
export function validateOverride(value: unknown): ProfileOverride;
export function saveProfile(context: ProfileContext, scope: ProfileScope, value: ProfileOverride | null,
  revision: string, beforeRename: () => Promise<void>): Promise<ProfileView>;
