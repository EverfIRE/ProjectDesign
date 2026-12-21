import type { Plan, Snapshot } from "../src/development/types.js";

export function snapshot(): Snapshot {
  return {
    project: { id: "demo", revision: 0, name: "隔离测试", pages: [], resources: [] },
    origin: "https://example.invalid",
    workspaceId: "workspace",
    actor: { authProvider: "wps", nickname: "小王", userId: "wang" }
  };
}

// Only the action subset used by the planner. Preserve edits between simulated revisions.
export function apply(snapshot: Snapshot, plan: Plan) {
  const { pages, resources } = snapshot.project;
  for (const step of structuredClone(plan.steps)) {
    const args: any = step.args;
    switch (step.action) {
      case "smartTable.create":
        resources.push({
          id: args.id,
          name: args.name,
          type: "smartTable",
          smartTable: {
            activeTableId: args.tableId,
            tables: [{ id: args.tableId, title: args.tableTitle, fields: args.fields, records: [] }]
          }
        });
        break;
      case "smartTable.edit": {
        const document = resources.find((r) => r.id === args.resourceId).smartTable;
        for (const op of args.operations) {
          const table = document.tables.find((t: any) => t.id === op.tableId);
          if (op.type === "table:add") document.tables.push({ ...op.table, records: [] });
          else if (op.type === "table:activate") document.activeTableId = op.tableId;
          else if (op.type === "record:add") table.records.push(op.record);
          else if (op.type === "record:addMany") table.records.push(...op.records);
          else if (op.type === "record:update")
            Object.assign(table.records.find((r: any) => r.id === op.recordId).values, op.values);
          else throw Error(op.type);
        }
        break;
      }
      case "page.create":
        pages.push({ ...args, updatedBy: snapshot.actor.nickname });
        break;
      case "block.add":
      case "block.update": {
        const page = pages.find((p) => p.id === args.pageId);
        if (step.action === "block.add") page.blocks.push(args);
        else
          Object.assign(
            page.blocks.find((item: any) => item.id === args.blockId),
            args.patch
          );
        page.updatedBy = snapshot.actor.nickname;
        break;
      }
      default:
        throw Error(step.action);
    }
  }
  snapshot.project.revision++;
}
