import test from "node:test";
import assert from "node:assert/strict";
import { normalizeChange, normalizeMarkdown } from "../src/markdown.mjs";

test("decodes double-escaped Markdown line breaks", () => {
  assert.equal(normalizeMarkdown("当前结论\\n\\n## 最近变更\\n内容"), "当前结论\n\n## 最近变更\n内容");
  assert.equal(normalizeMarkdown("第一行\n第二行"), "第一行\n第二行");
});

test("keeps a literal line-break escape inside a normally formatted code fence", () => {
  const source = "```text\nconst marker = \\\"\\\\n\\\";\n```\n正文\\n下一行";
  assert.equal(normalizeMarkdown(source), "```text\nconst marker = \\\"\\\\n\\\";\n```\n正文\n下一行");
});

test("restores the structure of an entirely escaped Markdown document", () => {
  assert.equal(normalizeMarkdown("```text\\n第一行\\n第二行\\n```\\n\\n正文"), "```text\n第一行\n第二行\n```\n\n正文");
});

test("normalizes only Markdown-bearing change fields", () => {
  const change = normalizeChange({
    action: "project.batch",
    args: {
      steps: [
        { action: "page.create", args: {
          title: "标题\\n保持单行",
          blocks: [{ id: "body", type: "markdown", content: "一段\\n\\n二段" },
            { id: "heading", type: "heading", content: "标题\\n保持单行" }]
        } },
        { action: "block.update", args: { pageId: "p", blockId: "body", patch: { content: "更新\\n内容" } } }
      ]
    }
  });
  const [create, update] = change.args.steps;
  assert.equal(create.args.title, "标题\\n保持单行");
  assert.equal(create.args.blocks[0].content, "一段\n\n二段");
  assert.equal(create.args.blocks[1].content, "标题\\n保持单行");
  assert.equal(update.args.patch.content, "更新\n内容");
});

test("normalizes native page and block operations without touching other payloads", () => {
  const change = normalizeChange({ ops: [
    { kind: "page:add", page: { title: "页面", blocks: [{ type: "markdown", content: "一\\n二" }] } },
    { kind: "block:update", patch: { content: "三\\n四" }, expected: { content: "三\\n四" } },
    { kind: "resource:update", patch: { name: "表\\n名" } }
  ] });
  assert.equal(change.ops[0].page.blocks[0].content, "一\n二");
  assert.equal(change.ops[1].patch.content, "三\n四");
  assert.equal(change.ops[1].expected.content, "三\\n四");
  assert.equal(change.ops[2].patch.name, "表\\n名");
});
