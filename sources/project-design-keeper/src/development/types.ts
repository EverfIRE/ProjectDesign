// The local MCP transport returns a full current project snapshot, never a historical revision.
export type ProjectData = {
  id: string;
  revision: number;
  name: string;
  pages: any[];
  resources: any[];
  [key: string]: any;
};
export type Step = { action: string; args: Record<string, unknown> };
export type Actor = { nickname: string; authProvider: string; userId?: string };
export type Snapshot = { markdownResources?:boolean; project: ProjectData; actor: Actor; origin: string; workspaceId: string };
export type Target = {
  projectId: string;
  module: string; // human-readable feature name
  pageId: string; // long-lived feature page
  resourceId: string; // smartTable shared across features
  parentPageId?: string;
  tracker?: import("./tracker.js").Tracker; // pageId is the project's task-table entry
  knowledgePageId?: string;
};
export type Progress = {
  id: string; // stable event ID, ASCII
  at: string; // ISO
  taskId: string; // stable task code
  task: string; // task title
  kind: "development" | "research" | "fix" | "test" | "delivery" | "blocker" | "decision" | "acceptance" | "correction";
  summary: string;
  details: string;
  verification: string;
  evidence: string[];
  next: string;
  blocker: string;
  current: string; // updated implementation summary, empty means leave it alone
  artifacts: { name: string; version: string; reference: string }[];
  corrects?: string;
  criteria?: string;
  status?: string;
  knowledge?: {
    pageId?: string;
    title?: string;
    system?: string;
    directory?: string[];
    scope?: string;
    rationale?: string;
    impact?: string;
  };
};
export type Plan = { steps: Step[]; reasons: string[]; duplicate?: boolean; duplicateOf?: string; proof?: import("./tracker-plan.js").Proof };
