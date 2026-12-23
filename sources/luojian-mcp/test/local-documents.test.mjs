import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, symlink, link, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { tmpdir } from "node:os";
import { mayReference, resolveDocuments } from "../src/local-documents.mjs";

const project = { id:"docs", pages:[{id:"spec",title:"设计说明",blocks:[{type:"markdown",id:"body",content:"原有 secret.md"}]}] };
const add = content => ({action:"block.add",args:{pageId:"spec",type:"markdown",content}});
const tick = s => String.fromCharCode(96) + s + String.fromCharCode(96);
async function fixture(t) {
  const root = await mkdtemp(path.join(tmpdir(),"lj-local-docs-"));
  t.after(()=>rm(root,{recursive:true,force:true}));
  await mkdir(path.join(root,"资料"));
  await writeFile(path.join(root,"资料","依据.md"),"文本包含 " + tick("nested.md"));
  return root;
}
test("in-project sources resolve once across ops, re-use intact originals and preserve manual changes", async t=>{
  const root = await fixture(t);
  const change = {ops:[{kind:"block:update",pageId:"spec",id:"body",
    patch:{content:"原有 secret.md\n资料/依据.md\n[原文](资料/依据.md)"}}]};
  await writeFile(path.join(root,"secret.md"),"old path");
  assert.equal(mayReference(change),true);
  const {payload,notes} = await resolveDocuments(project,change,root);
  assert.equal(notes.length,1);
  assert.equal(payload.ops.length,2);
  assert.match(payload.ops[0].patch.content,/原有 secret.md\n\[\[lj_source_/);
  const page = payload.ops[1].page;
  assert.equal(page.blocks[0].content,"文本包含 " + tick("nested.md"));
  const next = {...project,pages:project.pages.concat(page)};
  assert.equal((await resolveDocuments(next,change,root)).notes[0].outcome,"reuse");
  page.blocks[0].content="人工保留";
  assert.deepEqual((await resolveDocuments(next,add("资料/依据.md"),root)).payload,add("资料/依据.md"));
  assert.equal(mayReference({action:"project.batch",args:{steps:{}}}),false);
});
test("ignore external paths, examples, globs, credentials, links and source code", async t=>{
  const root = await fixture(t), file = name => path.join(root,name);
  for (const name of ["raw.json","source.ts","unreal.uasset","hidden.md","linked.txt","denied.json"])
    await writeFile(file(name),"must not upload");
  await writeFile(file("raw.json"),'{"access_token":"secret"}');
  await symlink(file("hidden.md"),file("alias.md"));
  await link(file("linked.txt"),file("copy.txt"));
  const fence = String.fromCharCode(96).repeat(3);
  const content = [fence,"hidden.md",fence,"https://example.invalid/hidden.md",
    ...["*.md","../hidden.md","alias.md","source.ts","unreal.uasset","linked.txt","copy.txt","denied.json","raw.json"].map(tick)].join("\n");
  const plan = await resolveDocuments(project,add(content),root,{assets:true,exclude:[file("denied.json")]});
  assert.deepEqual(plan.payload,add(content));
  assert.equal(plan.notes.some(n=>n.pageId),false);
  assert.equal(plan.uploads.length,0);
  const flat = await resolveDocuments(project,add("资料/依据.md"),root,{exchangeOnly:true});
  assert.equal(flat.notes[0].outcome,"relative");
  const unsupported = await resolveDocuments(project,add(tick(file("unreal.uasset"))),root);
  assert.equal(unsupported.payload.args.content,tick("unreal.uasset"));
});
test("respects placement, depth and file prefixes, decodes UTF-16 data without coercion",async t=>{
  const root = await fixture(t);
  await writeFile(path.join(root,"中文 数据.csv"),Buffer.from("\ufeff001,2\r\n","utf16le"));
  await writeFile(path.join(root,"说明.pdf"),"%PDF-1.7");
  const scoped = {...project,aiRules:{version:1,placements:[{kind:"pdf",prefix:"说明-"}]}};
  const change = add("[表](<中文 数据.csv>)\n说明.pdf");
  const plan = await resolveDocuments(scoped,change,root,{assets:true});
  assert.equal(plan.uploads[0].name,"说明-说明.pdf");
  assert.match(plan.payload.args.steps[1].args.blocks[0].content,/001,2/);
  scoped.aiRules.maxDepth=1;
  const blocked = await resolveDocuments(scoped,change,root,{assets:true});
  assert.equal(blocked.uploads.length,0);
  assert.ok(blocked.notes.every(n=>n.outcome==="relative"));
});

test("Markdown resources reuse the canonical page across Keeper and MCP, and never replace a changed source",async t=>{
  const root=await fixture(t), name="资料/依据.md";
  const {resolveEvidence}=await import("../src/local-documents.mjs");
  const docs=await resolveEvidence(project,"spec",[name],root,true);
  const page=docs.steps[0].args;
  assert.equal(page.markdownFile.name,"依据.md");
  assert.match(page.markdownFile.sha256,/^[a-f0-9]{64}$/);
  page.blocks[0].content="人工更新";
  const current={...project,pages:project.pages.concat(page)};
  const run=()=>resolveDocuments(current,add(name),root,{markdownResources:true});
  const result=await run();
  assert.equal(result.notes[0].outcome,"reuse");
  assert.equal(result.notes[0].pageId,page.id);
  await writeFile(path.join(root,name),"不同原件");
  assert.match((await run()).notes[0].reason,/同名/);
  assert.equal((await resolveEvidence(project,"spec",[name],root)).steps[0].args.markdownFile,undefined);
});
