export function resolveEvidence(project: { id:string; pages:any[]; aiRules?: unknown },
  pageId:string, evidence:string[], directory:string, markdownResources?:boolean): Promise<{
    links: Map<string,string>;
    steps: {action:"page.create"; args:Record<string,unknown>}[];
  }>;
