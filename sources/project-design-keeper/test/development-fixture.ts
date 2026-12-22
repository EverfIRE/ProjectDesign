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
      case "page.update":
        Object.assign(pages.find(p => p.id === args.pageId), args.patch, { updatedBy: snapshot.actor.nickname });
        break;
      case "block.add":
      case "block.update": {
        const page = pages.find((p) => p.id === args.pageId);
        if (step.action === "block.add") {
          const { pageId, targetPageId, ...block } = args;
          page.blocks.push(targetPageId ? { ...block, pageId: targetPageId } : block);
        }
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

// A project with nine document destinations and one native weekly task table.
// Field IDs intentionally differ from their meaning and the plugin's internal IDs.
export function projectTable(snap: Snapshot, conflict = false) {
  const pages = [
    ["common", "公共系统"], ["management", "任务管理", "common"],
    ["anim", "动画"], ["mix", "事件与混合", "anim"], ["work", "工作记录"]
  ].map(([id, title, parentId]) => ({ id, title, parentId: parentId ?? null, summary: title + "的人工说明", blocks: [] }));
  const name = "任务智能表格";
  const fields = [
    ["name", "姓名"], ["task", "任务 ID"], ["week", "ISO 周次"], ["title", "任务"],
    ["knowledge", "关联知识页面", "pageLink"], ["result", "执行结果", "longText"],
    ["status", "状态"], ["next", "下一步", "longText"], ["key", "唯一键"], ["extra", "备注"]
  ].map(([id, title, type]) => ({ id, title, type: type ?? "text" }));
  const table = { id: "knowledge_tasks", title: name, fields, records: [] as any[],
    views: [{ id: "grid", title: "任务", type: "grid", options: {} }] };
  const resource = { type: "smartTable", id: "weekly", name,
    smartTable: { version: 1, activeTableId: table.id, tables: [table] } };
  const entry = { id: "index_page", kind: "smartTable", resourceId: resource.id, parentId: "management",
    title: name, summary: "任务唯一索引", blocks: [] };
  snap.project.resources = [resource];
  snap.project.pages = [...pages, entry];
  if (conflict) snap.project.pages.push({ ...entry, id: "conflict", parentId: "work", title: "任务记录", summary: "" });
  snap.project.aiRules = {
    version: 1, instructions: "统一维护任务及证据", rootTitles: ["公共系统", "动画", "工作记录"],
    maxDepth: 3, uniqueTitles: true, duplicateCheck: "block", requireSummary: true, requiredPaths: ["公共系统/任务管理", "动画/事件与混合"],
    placements: [
      { kind: "smartTable", path: "公共系统/任务管理", prefix: name },
      { kind: "document", path: "动画/事件与混合", prefix: "方案-" },
      ...["接口", "变更记录", "开发约束", "测试与验证"].map(x => ({ kind: "document", path: "公共系统/" + x, prefix: x + "-" })),
      ...["周报", "月报", "季报", "年报"].map(x => ({ kind: "document", path: "工作记录/" + x, prefix: x + "-" }))
    ]
  };
  return table;
}
