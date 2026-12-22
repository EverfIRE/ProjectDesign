type Project = { id: string; pages: any[]; aiRules?: unknown };
export function ancestors(pages: any[], id?: string | null): string[];
export function declaredDirectory(project: Project, path: string[]): boolean;
export function stableId(kind: string, ...parts: unknown[]): string;
export function normalized(value: unknown): string;
export function stem(value: unknown): string;
export function titleVariants(project: Project, title: string, kinds: string[]): Set<string>;
export function placement(project: Project, input: {
  title: string; page?: any; parentId?: string | null; kinds: string[];
  tracker?: string; resource?: any; development?: boolean; defaultDirectory?: string; directory?: string[];
}): {
  title: string; name: string; path: string[]; parentId: string | null;
  steps: { action: string; args: Record<string, unknown> }[]; summaryRequired: boolean;
};
