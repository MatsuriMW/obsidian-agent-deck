import test from "node:test";
import assert from 'node:assert/strict';
import { destinations, defaultDestination, activeJob, canOpenClient, executionStatus, workspaceLabel } from '../src/workflow.js';

test("workflow", async () => {
assert.deepEqual(destinations('antigravity').map(x=>x.id),['background','terminal']);
assert.deepEqual(destinations('opencode').map(x=>x.id),['desktop','background','terminal']);
assert.deepEqual(destinations('qoder').map(x=>x.id),['desktop','background','terminal']);
assert.equal(destinations('qoder').find(x=>x.id==='desktop').hint,'复制任务并打开客户端，等待你粘贴发送。');
assert.deepEqual(destinations('workbuddy').map(x=>x.id),['background','desktop','terminal']);
assert.deepEqual(destinations('dsh').map(x=>x.id),['desktop','background']);
assert.ok(!destinations('claude').some(x=>x.id==='obsidian'));
assert.equal(canOpenClient({agent:'antigravity',transport:'acp'}),false);
assert.equal(canOpenClient({agent:'antigravity'}),true);
assert.equal(defaultDestination({settings:{delegate:{claude:{openDesktop:true}}}},'claude'),'desktop');
assert.equal(defaultDestination({settings:{delegate:{qoder:{}}}},'qoder'),'background');
assert.equal(executionStatus({agent:'claude',destination:'desktop',state:'running'}),'首轮执行中，结束后打开桌面');
assert.equal(executionStatus({agent:'workbuddy',handoff:true}),'等待你在客户端粘贴发送');
assert.equal(executionStatus({state:'done'}),'本轮结束');
assert.equal(activeJob({state:'needs-approval'}),true);
console.log('PASS destinations expose real capabilities and honest lifecycle states');

assert.equal(workspaceLabel('/Users/me/claude/agent-deck'),'agent-deck');
assert.equal(workspaceLabel('/Documents/Codex/1-5031567a-cc11-4b71-a9ec-8a290ee39dc9'),'会话工作区');
assert.equal(workspaceLabel('C:\\Users\\Thinkpad\\WorkBuddy\\2026-12-15-20-27-03'),'会话工作区');
assert.equal(workspaceLabel('C:\\Users\\Thinkpad\\2026-售前工厂'),'2026-售前工厂');
});
