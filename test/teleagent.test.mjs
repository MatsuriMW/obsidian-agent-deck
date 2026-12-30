// Consolidated test suite: teleagent.test.mjs

// --- merged from teleagent-sessions.test.mjs ---
{
const { default: assert } = await import('node:assert/strict');
const { default: fs } = await import('node:fs');
const { default: os } = await import('node:os');
const { default: path } = await import('node:path');
const { execFileSync } = await import('node:child_process');
const { test } = await import('node:test');
const { resolveSqliteBinary } = await import('../src/infra/sqlite.js');
const { teleAgentDatabases, teleAgentHome, teleAgentOwners } = await import('../src/adapters/teleagent.js');
const { stripTeleAgentContext } = await import('../src/core/prompt-text.js');
const { desktopMessages, desktopSessions } = await import('../src/tracking/desktop-sessions.js');
const { AgentUsage } = await import('../src/tracking/readers.js');
const { AGENTS, DEFAULTS, deepMerge } = await import('../src/constants.js');
const J = await import('../src/journal/index.js');
const { Delegator } = await import('../src/delegation/delegation.js');
const { hasAgentCapability, usesDeckSessionLink } = await import('../src/agent-registry.js');
const { destinations, executionStatus } = await import('../src/delegation/workflow.js');
const { createRequire } = await import('node:module');

const quote = (x) => "'" + String(typeof x === 'object' ? JSON.stringify(x) : x).replaceAll("'", "''") + "'";
const sql = (db, s) => execFileSync(resolveSqliteBinary(), [db, s], { stdio: 'pipe' });
const now = Date.now() - 60000;

function makeRoot(owners) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ad-teleagent-'));
  for (const owner of owners) {
    const dir = path.join(root, 'users', owner);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'teleagent.db'), '');
  }
  return root;
}

test('teleAgentHome honors SUPER_AGENT_APP_DATA_DIR and falls back per platform', () => {
  const home = path.join(os.tmpdir(), 'ad-teleagent-home');
  // 内核注入的环境变量优先
  assert.equal(teleAgentHome({ SUPER_AGENT_APP_DATA_DIR: 'C:\\data\\TA\\' }, 'win32', home).replace(/\\/g, '/'), 'C:/data/TA');
  // Windows 上 LOCALAPPDATA 里真有 users/ 才采用（布局是 %LOCALAPPDATA%\TeleAgent\users\...）
  const appData = fs.mkdtempSync(path.join(os.tmpdir(), 'ad-teleagent-appdata-'));
  const local = path.join(appData, 'TeleAgent');
  fs.mkdirSync(path.join(local, 'users', 'owner'), { recursive: true });
  assert.equal(teleAgentHome({ LOCALAPPDATA: appData }, 'win32', home).replace(/\\/g, '/'), local.replace(/\\/g, '/'));
  assert.equal(teleAgentHome({ LOCALAPPDATA: path.join(appData, 'nope') }, 'win32', home).replace(/\\/g, '/'), `${home.replace(/\\/g, '/')}/.local/share/TeleAgent`);
  // 没有环境变量时是 ~/.local/share/TeleAgent（macOS/Linux/Windows 同一套布局）
  assert.equal(teleAgentHome({}, 'linux', home).replace(/\\/g, '/'), `${home.replace(/\\/g, '/')}/.local/share/TeleAgent`);
  assert.equal(teleAgentHome({}, 'darwin', home).replace(/\\/g, '/'), `${home.replace(/\\/g, '/')}/.local/share/TeleAgent`);
});

test('teleAgentOwners puts the current account first and keeps the other accounts', () => {
  const root = makeRoot(['v1_public_2', 'v1_public_1']);
  fs.writeFileSync(path.join(root, 'current-owner.json'), JSON.stringify({ ownerDir: 'v1_public_1', tenantId: 'public' }));
  fs.mkdirSync(path.join(root, 'users', '.DS_Store'), { recursive: true });
  assert.deepEqual(teleAgentOwners(root), ['v1_public_1', 'v1_public_2']);
  // 目录名里带分隔符或点号的条目不是账号，跳过避免路径穿越
  fs.writeFileSync(path.join(root, 'current-owner.json'), JSON.stringify({ ownerDir: '../escape' }));
  assert.deepEqual(teleAgentOwners(root), ['v1_public_1', 'v1_public_2']);
});

test('teleAgentDatabases only returns existing account databases', () => {
  const root = makeRoot(['v1_public_1']);
  fs.writeFileSync(path.join(root, 'current-owner.json'), JSON.stringify({ ownerDir: 'v1_public_1' }));
  fs.mkdirSync(path.join(root, 'users', 'v1_public_empty'), { recursive: true });
  const dbs = teleAgentDatabases({ env: { SUPER_AGENT_APP_DATA_DIR: root }, platform: 'win32', homeDir: root });
  assert.equal(dbs.length, 1);
  assert.ok(dbs[0].replace(/\\/g, '/').endsWith('/users/v1_public_1/teleagent.db'));
});

test('TeleAgent sessions are tracked from the real session/message/part schema', async () => {
  const root = makeRoot(['v1_public_owner']);
  fs.writeFileSync(path.join(root, 'current-owner.json'), JSON.stringify({ ownerDir: 'v1_public_owner' }));
  const db = path.join(root, 'users', 'v1_public_owner', 'teleagent.db');
  const sid = 'ses_tele_demo_001';
  sql(db, `CREATE TABLE session(id,title,directory,parent_id,time_created,time_updated,time_archived);
    CREATE TABLE message(id,session_id,time_created,time_updated,data);
    CREATE TABLE part(id,message_id,session_id,time_created,time_updated,data);
    INSERT INTO session VALUES('${sid}','培训 PPT 规划','E:\\Project\\demo',NULL,${now},${now + 1000},NULL);
    INSERT INTO message VALUES('u','${sid}',${now},${now},${quote({ role: 'user', time: { created: now } })}),
      ('a','${sid}',${now + 1000},${now + 1000},${quote({
        role: 'assistant', modelID: 'chat-pro',
        time: { created: now + 1000, completed: now + 2000 },
        tokens: { input: 120, output: 30, cache: { read: 40, write: 10 } },
        finish: 'stop',
      })});
    INSERT INTO part VALUES('p1','u','${sid}',${now},${now},${quote({ type: 'text', text: '<span data-path-name="D:/secret/report.pdf" data-path-kind="file">@report.pdf</span> 帮我看看这份材料' })}),
      ('p2','a','${sid}',${now},${now},${quote({ type: 'text', text: '材料已读完' })});`);

  const prev = process.env.SUPER_AGENT_APP_DATA_DIR;
  process.env.SUPER_AGENT_APP_DATA_DIR = root;
  try {
    const settings = deepMerge(DEFAULTS, { agents: { teleagent: true }, primaryAgents: [] });
    const usage = new AgentUsage({ settings, cfg: settings });
    assert.deepEqual(usage.desktopDatabases().filter(([, a]) => a === 'teleagent').map(([p]) => p.replace(/\\/g, '/')), [db.replace(/\\/g, '/')]);
    // 只读夹具库：不要让扫描去读本机真实的 Claude/Codex 目录和别的桌面库
    usage.roots = () => [];
    usage.desktopDatabases = () => [[db, 'teleagent']];
    await usage.scan({ since: 0 });
    const meta = usage.meta.get(sid);
    assert.ok(meta, 'TeleAgent session must be discovered');
    assert.equal(meta.agent, 'teleagent');
    assert.equal(meta.title, '培训 PPT 规划');
    assert.equal(meta.cwd, 'E:\\Project\\demo');
    assert.equal(meta.out, 30);
    assert.equal(meta.fresh, 130, 'input + cache.write');
    assert.equal(meta.cached, 40, 'cache.read');
    assert.equal(meta.lastText, '材料已读完');
    assert.equal(meta.state, 'wait');
    // 附件 span 的绝对路径不能进会话视图
    const messages = await desktopMessages(db, 'teleagent', sid);
    const user = messages.find((m) => m.role === 'user');
    assert.ok(user.text.startsWith('@report.pdf'));
    assert.ok(!user.text.includes('secret'));
  } finally {
    if (prev === undefined) delete process.env.SUPER_AGENT_APP_DATA_DIR; else process.env.SUPER_AGENT_APP_DATA_DIR = prev;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('stripTeleAgentContext keeps the visible attachment name and drops absolute paths', () => {  const raw = '<span data-path-name="C:/Users/x/secret/a.pdf" data-path-kind="file">@a.pdf</span> 请总结这个文件';
  assert.equal(stripTeleAgentContext(raw), '@a.pdf 请总结这个文件');
  assert.equal(stripTeleAgentContext('<span data-path-kind="image"></span>看图'), '看图');
  assert.equal(stripTeleAgentContext('普通提问'), '普通提问');
});

test('TeleAgent is registered as a desktop-only agent with copy handoff', () => {
  assert.equal(AGENTS.teleagent.desktopOnly, true);
  assert.equal(AGENTS.teleagent.trackingOnly, undefined, 'handoff agents are not trackingOnly; that flag blocks drops');
  assert.equal(DEFAULTS.agents.teleagent, true);
});

test('TeleAgent journal links round-trip through the deck scheme and get the ta block prefix', () => {
  const line = J.linkLine('', 'teleagent', '培训 PPT 规划', 'ses_tele_demo_001');
  assert.ok(line.includes('🔗 [TeleAgent：培训 PPT 规划](obsidian://agent-deck?do=open&agent=teleagent&sid=ses_tele_demo_001)'), line);
  assert.deepEqual(J.parseLink(line), { agent: 'teleagent', sid: 'ses_tele_demo_001', title: '培训 PPT 规划' });
  const blockId = J.makeBlockId('ses_tele_demo_001', 'teleagent', 'demo');
  assert.ok(blockId.startsWith('ta-demo-'), blockId);
  assert.equal(J.isDeckBlockId(blockId), true);
});

test('TeleAgent is handoff-only: it accepts desktop drops but never claims background delegation', () => {
  assert.equal(hasAgentCapability('teleagent', 'delegate'), false);
  assert.equal(hasAgentCapability('teleagent', 'desktopHandoffOnly'), true);
  assert.equal(hasAgentCapability('teleagent', 'terminalHandoff'), false);
  assert.equal(usesDeckSessionLink('teleagent'), true, 'no client deep link, so the deck scheme carries the session');
  assert.deepEqual(destinations('teleagent').map((d) => d.id), ['desktop']);
  assert.equal(executionStatus({ agent: 'teleagent', handoff: true, state: 'starting' }), '等待你在客户端粘贴发送');
});

test('dragging a task to TeleAgent copies it, opens the client and claims the new session', async () => {
  const req = createRequire(import.meta.url);
  const opened = [];
  globalThis.require = (s) => (s === 'electron' ? { shell: { openExternal: (u) => opened.push(u) } } : req(s));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ad-teleagent-handoff-'));
  const note = '- TODO 核对培训材料 ^ta-demo\n';
  const plugin = {
    settings: deepMerge(DEFAULTS, {}),
    jobs: {},
    vaultPath: dir,
    usage: { meta: new Map() },
    saveSettings() {},
    saveJobs() {},
    refreshUI() {},
    notice() {},
    readNote: async () => note,
    writeNote: async () => {},
    agentEnabled: () => true,
    modelsFor: () => [],
    defaultModel: () => '',
    markBound() {},
  };
  try {
    const d = new Delegator(plugin);
    const job = await d.delegate({ agent: 'teleagent', file: { path: 'note.md' }, line: 0 });
    assert.equal(job.agent, 'teleagent');
    assert.equal(job.handoff, true, 'no delegate capability, so the job is a copy handoff');
    assert.ok(opened.includes('teleai-cowork://'), 'the client is opened through its URL scheme');
    assert.ok(plugin.jobs[job.id], 'the job is persisted so a later scan can claim it');

    // 下一轮扫描里出现的新会话：文本开头对得上，就绑回这一行
    plugin.usage.meta.set('ses_claimed', { agent: 'teleagent', sid: 'ses_claimed', lastAt: Date.now(), text: job.prompt.slice(0, 40) });
    d.resolveHandoffs(plugin.usage);
    assert.equal(job.sessionId, 'ses_claimed');
    assert.equal(job.state, 'bound');
  } finally {
    delete globalThis.require;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a message that ended in a tool loop is running, not waiting (tool_calls and tool-calls)', async () => {
  const root = makeRoot(['owner']);
  fs.writeFileSync(path.join(root, 'current-owner.json'), JSON.stringify({ ownerDir: 'owner' }));
  const db = path.join(root, 'users', 'owner', 'teleagent.db');
  try {
    sql(db, `CREATE TABLE session(id,title,directory,parent_id,time_created,time_updated,time_archived);
      CREATE TABLE message(id,session_id,time_created,time_updated,data);
      CREATE TABLE part(id,message_id,session_id,time_created,time_updated,data);
      INSERT INTO session VALUES('ses_loop','工具循环','/p',NULL,${now},${now + 1000},NULL),
        ('ses_stale','客户端关掉的半截会话','/p',NULL,${now - 7200000},${now - 7200000},NULL);
      INSERT INTO message VALUES
        ('a1','ses_loop',${now},${now},${quote({ role: 'assistant', finish: 'tool_calls', time: { created: now, completed: now } })}),
        ('a2','ses_loop',${now + 1},${now + 1},${quote({ role: 'assistant', finish: 'tool-calls', time: { created: now + 1, completed: now + 1 } })}),
        ('a3','ses_loop',${now + 2},${now + 2},${quote({ role: 'assistant', finish: 'stop', time: { created: now + 2, completed: now + 2 } })}),
        ('b1','ses_stale',${now - 7200000},${now - 7200000},${quote({ role: 'assistant', finish: 'tool_calls', time: { created: now - 7200000, completed: now - 7200000 } })});`);
    const messages = await desktopMessages(db, 'teleagent', 'ses_loop');
    assert.deepEqual(messages.map((m) => m.state), ['run', 'run', 'wait'], 'both spellings keep the turn running; stop ends it');
    // 两小时前就停在工具循环里的会话，客户端多半已经关了：不能一直挂在「在跑」
    const stale = await desktopMessages(db, 'teleagent', 'ses_stale');
    assert.equal(stale.at(-1).state, 'wait');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
}

// --- merged from teleagent-dispatch.test.mjs ---
{
// TeleAgent 一键派发模块的静态契约测试。
// 这里刻意不驱动真实界面：脚本能否跑通是端到端验证的事，而“脚本里不该出现什么、
// 关键判据有没有写进去”是纯字符串契约，适合用单元测试长期锁住。
const { default: assert } = await import('node:assert/strict');
const { test } = await import('node:test');
const { DISPATCH_STAGES,
  POWERSHELL_SCRIPT,
  buildDispatchArgs,
  dispatchTeleagentTask,
  encodePayload,
  normalizePayload,
  parseDispatchOutput,
  runHandoffDispatch,
  verifyDispatchedSession } = await import('../src/delegation/teleagent-dispatch.js');

test('normalizePayload 校验必填项并给节奏/超时默认值', () => {
  assert.equal(normalizePayload({}).ok, false);
  assert.equal(normalizePayload({ project: 'p', text: '   ' }).ok, false);
  assert.equal(normalizePayload({ project: '  ', text: 'x' }).ok, false);

  const ok = normalizePayload({ project: ' jifang_data_analysis ', text: '请发送你好' });
  assert.equal(ok.ok, true);
  assert.equal(ok.payload.project, 'jifang_data_analysis');
  assert.equal(ok.payload.text, '请发送你好');
  assert.equal(ok.payload.mode, 'default');
  assert.equal(ok.payload.model, 'flagship');
  assert.equal(ok.payload.paceMs, 25);
  assert.equal(ok.payload.stepTimeoutMs, 15000);

  // 超长文本要挡下来，避免一次注入几千字符把客户端卡住
  assert.equal(normalizePayload({ project: 'p', text: 'x'.repeat(4001) }).ok, false);
  // 换行必须原样保留（脚本用 Shift+Enter 注入），不能被规范化成空格
  assert.equal(normalizePayload({ project: 'p', text: '第一行\n第二行' }).payload.text, '第一行\n第二行');
  // 节奏上限兜底：过慢的注入会让用户等太久
  assert.equal(normalizePayload({ project: 'p', text: 'x', paceMs: 9999 }).payload.paceMs, 200);
});

test('encodePayload 走 Base64，能原样还原含引号/换行/美元的文本', () => {
  const payload = { project: 'p', text: '含\'引号\' 与 "双引号" 以及 $var 和 \n 换行', paceMs: 20, stepTimeoutMs: 1000 };
  const back = JSON.parse(Buffer.from(encodePayload(payload), 'base64').toString('utf8'));
  assert.equal(back.text, payload.text);
  assert.equal(back.project, 'p');
});

test('buildDispatchArgs 把脚本与载荷分别作为参数传入', () => {
  const args = buildDispatchArgs('C:/tmp/dispatch.ps1', { project: 'p', text: 'x' });
  assert.deepEqual(args.slice(0, 6), ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', 'C:/tmp/dispatch.ps1']);
  assert.equal(args[6], '-PayloadB64');
  const decoded = JSON.parse(Buffer.from(args[7], 'base64').toString('utf8'));
  assert.equal(decoded.project, 'p');
});

test('脚本不得回退到 ValuePattern.SetValue（实测只改 DOM，不会让“运行”变可用）', () => {
  assert.equal(POWERSHELL_SCRIPT.includes('SetValue'), false);
  // 反证：正确路径是 SetFocus + SendInput 的 Unicode 注入
  assert.ok(POWERSHELL_SCRIPT.includes('TypeChar'));
  assert.ok(POWERSHELL_SCRIPT.includes('0x0004'));
});

test('脚本保留三条关键判据：模式/模型只校验不修改、提交前看 IsEnabled', () => {
  for (const marker of ['默认权限', '旗舰', 'SelectionItemPattern', 'TogglePattern', 'IsEnabled', 'InvokePattern', 'ExpandCollapsePattern']) {
    assert.ok(POWERSHELL_SCRIPT.includes(marker), `脚本缺少判据：${marker}`);
  }
  // 校验失败要中止，而不是替用户改设置（设置属于用户偏好）
  assert.ok(POWERSHELL_SCRIPT.includes("Fail 'mode'"));
  assert.ok(POWERSHELL_SCRIPT.includes("Fail 'model'"));
});

test('脚本不含 JS 插值标记，避免模板字符串把 PowerShell 变量吃掉', () => {
  const marker = String.fromCharCode(36, 123); // ${
  assert.equal(POWERSHELL_SCRIPT.includes(marker), false);
  // 同时不能出现反引号（PowerShell 的转义符，也是 JS 模板字符串的定界符）
  assert.equal(POWERSHELL_SCRIPT.includes('`'), false);
});

test('每个失败阶段名都在 DISPATCH_STAGES 里，前端可以按 stage 定位卡点', () => {
  const emitted = [...POWERSHELL_SCRIPT.matchAll(/Fail '([a-z]+)'/g)].map((m) => m[1]);
  assert.ok(emitted.length >= 6);
  for (const stage of new Set(emitted)) assert.ok(DISPATCH_STAGES.includes(stage), `未登记的阶段：${stage}`);
});

test('parseDispatchOutput 只认最后一条可解析结果，前面有噪声也不影响', () => {
  const noisy = ['警告：某依赖缺失', '{"ok":false,"stage":"attach"}', '{"ok":true,"stage":"sent","project":"p"}'].join('\r\n');
  assert.deepEqual(parseDispatchOutput(noisy), { ok: true, stage: 'sent', project: 'p' });
  assert.equal(parseDispatchOutput('完全不是 JSON'), null);
  assert.equal(parseDispatchOutput(''), null);
});

test('非 Windows 直接返回 platform，不启动任何子进程', async () => {
  let spawned = 0;
  const result = await dispatchTeleagentTask(
    { project: 'p', text: 'x' },
    { platform: 'darwin', spawn: () => { spawned += 1; throw new Error('不该被调用'); } },
  );
  assert.equal(result.ok, false);
  assert.equal(result.stage, 'platform');
  assert.equal(spawned, 0);
});

test('载荷不合法时返回 input，不写临时脚本', async () => {
  let wrote = 0;
  const fakeFs = {
    mkdtempSync: () => { throw new Error('不该创建临时目录'); },
    writeFileSync: () => { wrote += 1; },
    rmSync: () => {},
  };
  const result = await dispatchTeleagentTask({ project: 'p', text: '' }, { platform: 'win32', fs: fakeFs });
  assert.equal(result.ok, false);
  assert.equal(result.stage, 'input');
  assert.equal(wrote, 0);
});

test("runHandoffDispatch 只在“用户点了自动发送 + TeleAgent + Windows + 有项目名”四条同时成立时才真的派发", async () => {
  const calls = [];
  const dispatch = async (payload) => { calls.push(payload); return { ok: true, stage: "sent" }; };

  // 没点自动发送 / 目标不是 TeleAgent：一律不派发
  assert.deepEqual(await runHandoffDispatch({ agent: "teleagent", autoSend: false, projectName: "p", text: "t", platform: "win32", dispatch }), { skipped: "not-requested" });
  assert.deepEqual(await runHandoffDispatch({ agent: "workbuddy", autoSend: true, projectName: "p", text: "t", platform: "win32", dispatch }), { skipped: "not-requested" });
  // 非 Windows：不派发（UI Automation 只在 Windows 可用）
  assert.deepEqual(await runHandoffDispatch({ agent: "teleagent", autoSend: true, projectName: "p", text: "t", platform: "darwin", dispatch }), { skipped: "platform" });
  // 没有项目名：退回复制交接，绝不猜目录
  assert.deepEqual(await runHandoffDispatch({ agent: "teleagent", autoSend: true, projectName: "   ", text: "t", platform: "win32", dispatch }), { skipped: "no-project" });
  assert.equal(calls.length, 0, "上述四种情况都不该触发真实派发");

  // 四条成立：真正调用，并把项目名带回给调用方提示
  const ok = await runHandoffDispatch({ agent: "teleagent", autoSend: true, projectName: " jifang_data_analysis ", text: "请发送你好", platform: "win32", dispatch });
  assert.equal(ok.ok, true);
  assert.equal(ok.project, "jifang_data_analysis");
  assert.deepEqual(calls, [{ project: "jifang_data_analysis", text: "请发送你好" }]);

  // 失败时 stage/error 原样透传，不静默降级
  const failed = await runHandoffDispatch({
    agent: "teleagent", autoSend: true, projectName: "p", text: "t", platform: "win32",
    dispatch: async () => ({ ok: false, stage: "project", error: "找不到「运行环境」选择器" }),
  });
  assert.equal(failed.ok, false);
  assert.equal(failed.stage, "project");
  assert.match(failed.error, /运行环境/);
});

test("verifyDispatchedSession 只在“新会话 + 同项目目录 + 正文匹配”三者同时成立时才认账", () => {
  const sessionLine = JSON.stringify({ id: "ses_new", title: "自检", created: 2000 });
  const runSql = (db, sql) => {
    if (db === "db-a") {
      if (sql.includes("FROM session")) return sessionLine + "\n";
      if (sql.includes("FROM part")) return "Agent Deck 派发链路自检 请只回复收到\n";
      return "";
    }
    throw new Error("db locked");
  };

  const hit = verifyDispatchedSession({ project: "jifang_data_analysis", text: "Agent Deck 派发链路自检 请只回复收到", sinceMs: 1000, dbs: ["db-a"], runSql });
  assert.equal(hit.found, true);
  assert.equal(hit.id, "ses_new");

  // 正文对不上：不能因为同目录有新会话就当成成功
  const mismatch = verifyDispatchedSession({ project: "jifang_data_analysis", text: "完全不同的内容", sinceMs: 1000, dbs: ["db-a"], runSql });
  assert.equal(mismatch.found, false);
  assert.equal(mismatch.reason, "not-found");

  // 读不了的库要跳过，继续看下一个
  const skip = verifyDispatchedSession({ project: "p", text: "Agent Deck", sinceMs: 1000, dbs: ["db-locked", "db-a"], runSql });
  assert.equal(skip.found, true);

  // 没有项目名：直接拒绝，不查库
  assert.deepEqual(verifyDispatchedSession({ project: "  ", text: "x", runSql }), { found: false, reason: "no-project" });
});

}

// --- merged from teleagent-dispatch-linux.test.mjs ---
{
// Linux 派发后端的契约测试：不驱动真实界面，只锁住“平台分流 / 依赖缺失 / 窗口选择 /
// 焦点校验 / 粘贴失败降级 / 填入后不自动提交”这些能用注入依赖验证的行为。
const { default: assert } = await import('node:assert/strict');
const { default: fs } = await import('node:fs');
const { default: path } = await import('node:path');
const { test } = await import('node:test');

const { COMPOSER_POINT_RATIO,
  RUN_POINT_RATIO,
  buildFocusPasteArgs,
  composerLooksFilled,
  detectLinuxDispatchEnvironment,
  dispatchTeleagentLinux,
  resolveActivationHelper,
  findTeleAgentMainWindow,
  geometryIsUsable,
  parsePpm,
  parseWindowGeometry,
  submitTeleAgentDispatch,
  writeClipboard } = await import('../src/delegation/teleagent-dispatch-linux.js');
const { DISPATCH_STAGES, runHandoffDispatch } = await import('../src/delegation/teleagent-dispatch.js');

const ok = (stdout = "") => ({ ok: true, code: 0, stdout, stderr: "", error: "" });
const fail = (error = "boom") => ({ ok: false, code: 1, stdout: "", stderr: error, error });

// 跨平台的可执行文件替身：process.execPath 是当前 Node 的绝对路径，每个平台都真实存在且可执行。
// 原先硬编码 /bin/true，Windows 上会被解析成 <盘符>:\bin\true 而不存在，导致三条断言失败。
const HELPER_BIN = process.execPath;

function makeClipboard(initial = "") {
  return {
    text: initial,
    writeText(value) { this.text = String(value); },
    readText() { return this.text; },
  };
}

// 一个可控的 xdotool / xprop 替身：默认让主窗 102 通过所有步骤。
function makeRunner({ focus = "102", pasteOk = true, searchIds = "101\n102\n103" } = {}) {
  const calls = [];
  const run = async (command, args = []) => {
    calls.push([command, ...args]);
    if (command === "/usr/bin/xdotool" || command === "xdotool") {
      if (args[0] === "search") return ok(searchIds);
      if (args[0] === "getwindowname") {
        if (args[1] === "101") return ok("TeleAgent Screenshot");
        if (args[1] === "102") return ok("TeleAgent 星辰超级智能体");
        return ok("teleagent");
      }
      if (args[0] === "getwindowgeometry") {
        const id = args[args.length - 1];
        if (id === "102") return ok("WINDOW=102\nX=176\nY=40\nWIDTH=1513\nHEIGHT=1005\nSCREEN=0\n");
        return ok("WINDOW=10\nX=10\nY=10\nWIDTH=10\nHEIGHT=10\nSCREEN=0\n");
      }
      if (args.includes("ctrl+v")) return pasteOk ? ok() : fail("ctrl+v 失败");
      if (args[0] === "windowfocus") return ok();
      if (args[0] === "getwindowfocus") return ok(focus);
      if (args[0] === "mousemove") return ok();
      if (args[0] === "key") return ok();
    }
    if (command === "/usr/bin/xprop" || command === "xprop") return ok("_NET_WM_PID(CARDINAL) = 50510\n");
    if (command === HELPER_BIN || command === "/usr/bin/treeland-activate") return ok("activated: TeleAgent 星辰超级智能体\n");
    return fail(`unexpected ${command} ${args.join(" ")}`);
  };
  return { run, calls };
}

const which = (name) => {
  if (name === "xdotool") return "/usr/bin/xdotool";
  if (name === "xprop") return "/usr/bin/xprop";
  if (name === "xclip") return "/usr/bin/xclip";
  return "";
};

test("Linux 后端只接受 linux，其他平台明确返回 platform", async () => {
  const result = await dispatchTeleagentLinux({ project: "p", text: "t" }, { platform: "darwin" });
  assert.equal(result.ok, false);
  assert.equal(result.stage, "platform");
});

test("缺 xdotool / 剪贴板时返回 dependency，并列出缺什么", async () => {
  const result = await dispatchTeleagentLinux(
    { project: "p", text: "t" },
    { platform: "linux", env: { DISPLAY: ":1", PATH: "" }, which: () => "", clipboard: null },
  );
  assert.equal(result.ok, false);
  assert.equal(result.stage, "dependency");
  assert.match(result.error, /xdotool/);
  assert.match(result.error, /clipboard/);
  assert.ok(Array.isArray(result.missing) && result.missing.length >= 2);
});

test("依赖探测：DISPLAY + xdotool + Electron 剪贴板都齐时通过", () => {
  const det = detectLinuxDispatchEnvironment({
    env: { DISPLAY: ":1", PATH: "/usr/bin" },
    which: (name) => (name === "xdotool" ? "/usr/bin/xdotool" : ""),
    clipboard: makeClipboard(),
  });
  assert.equal(det.ok, true);
  assert.equal(det.clipboard, "electron");
  assert.deepEqual(det.missing, []);
});

test("窗口定位：排除 Screenshot/小窗，选面积最大的主窗并记录几何与 _NET_WM_PID", async () => {
  const { run } = makeRunner();
  const found = await findTeleAgentMainWindow({ run, xdotool: "/usr/bin/xdotool", which, env: {} });
  assert.equal(found.ok, true);
  assert.equal(found.window.id, "102");
  assert.equal(found.window.title, "TeleAgent 星辰超级智能体");
  assert.deepEqual(found.window.geometry, { x: 176, y: 40, width: 1513, height: 1005 });
  assert.equal(found.window.pid, 50510);
});

test("几何解析与可用性：正常窗口通过，10×10 辅助窗不通过", () => {
  assert.deepEqual(parseWindowGeometry("WINDOW=102\nX=176\nY=40\nWIDTH=1513\nHEIGHT=1005\nSCREEN=0"), { x: 176, y: 40, width: 1513, height: 1005 });
  assert.equal(geometryIsUsable({ x: 0, y: 0, width: 1513, height: 1005 }), true);
  assert.equal(geometryIsUsable({ x: 0, y: 0, width: 10, height: 10 }), false);
});

test("焦点校验失败立即中止，不点输入框、不写剪贴板", async () => {
  const { run, calls } = makeRunner({ focus: "999" });
  const result = await dispatchTeleagentLinux(
    { project: "p", text: "t" },
    { platform: "linux", env: { DISPLAY: ":1", PATH: "/usr/bin" }, which, run, clipboard: makeClipboard() },
  );
  assert.equal(result.ok, false);
  assert.equal(result.stage, "focus");
  assert.equal(calls.some((call) => call.includes("mousemove")), false);
  assert.equal(calls.some((call) => call.includes("ctrl+v")), false);
});

test("Ctrl+V 失败返回 paste，不静默当成已填入", async () => {
  const { run } = makeRunner({ pasteOk: false });
  const result = await dispatchTeleagentLinux(
    { project: "p", text: "t" },
    { platform: "linux", env: { DISPLAY: ":1", PATH: "/usr/bin" }, which, run, clipboard: makeClipboard() },
  );
  assert.equal(result.ok, false);
  assert.equal(result.stage, "paste");
});

test("成功路径：填入后停在 filled/manualSubmit，绝不自动点「运行」", async () => {
  const { run, calls } = makeRunner();
  const clipboard = makeClipboard();
  const result = await dispatchTeleagentLinux(
    { project: "p", text: "请回复：收到" },
    { platform: "linux", env: { DISPLAY: ":1", PATH: "/usr/bin" }, which, run, clipboard, capture: async () => null },
  );
  assert.equal(result.ok, true);
  assert.equal(result.stage, "filled");
  assert.equal(result.manualSubmit, true);
  assert.equal(result.verified, false);
  assert.equal(result.verify.reason, "not-submitted");
  assert.equal(result.chars, "请回复：收到".length);
  assert.equal(clipboard.text, "请回复：收到");

  // 只点了输入框的相对坐标，没有点「运行」的坐标
  const composer = calls.find((call) => call.includes("mousemove"));
  assert.ok(composer, "应该点一次输入框");
  // 单进程批：["/usr/bin/xdotool","windowfocus","102","getwindowfocus","mousemove","--window","102",x,y,"click","1","key","--clearmodifiers","ctrl+v"]
  assert.equal(composer[1], "windowfocus");
  assert.equal(composer[2], "102");
  assert.equal(composer[4], "mousemove");
  assert.equal(composer[6], "102");
  assert.equal(composer[7], String(Math.round(1513 * COMPOSER_POINT_RATIO.x)));
  assert.equal(composer[8], String(Math.round(1005 * COMPOSER_POINT_RATIO.y)));
  assert.ok(composer.includes("ctrl+v"), "批处理里必须包含 Ctrl+V");
  const runX = String(Math.round(1513 * RUN_POINT_RATIO.x));
  const runY = String(Math.round(1005 * RUN_POINT_RATIO.y));
  assert.equal(calls.some((call) => call.includes("mousemove") && call[7] === runX && call[8] === runY), false);
});

test("激活 helper：可显式注入/环境变量/PATH 探测；缺失时返回 focus 且不点不粘", async () => {
  assert.equal(resolveActivationHelper({ explicit: HELPER_BIN, env: {}, which: () => "" }), HELPER_BIN);
  assert.equal(resolveActivationHelper({ env: { AGENT_DECK_TREELAND_ACTIVATE: HELPER_BIN }, which: () => "" }), HELPER_BIN);
  assert.equal(resolveActivationHelper({ env: {}, which: (name) => (name === "treeland-activate" ? HELPER_BIN : "") }), HELPER_BIN);
  assert.equal(resolveActivationHelper({ env: {}, which: () => "" }), "");

  const { run, calls } = makeRunner({ focus: "999" });
  const blocked = await dispatchTeleagentLinux(
    { project: "p", text: "t" },
    { platform: "linux", env: { DISPLAY: ":1", PATH: "/usr/bin" }, which, run, clipboard: makeClipboard(), activationHelper: "" },
  );
  assert.equal(blocked.ok, false);
  assert.equal(blocked.stage, "focus");
  assert.match(blocked.error, /treeland-activate/);
  assert.equal(calls.some((call) => call.includes("mousemove")), false);
  assert.equal(calls.some((call) => call.includes("ctrl+v")), false);

  const { run: run2, calls: calls2 } = makeRunner();
  const ok2 = await dispatchTeleagentLinux(
    { project: "p", text: "t" },
    { platform: "linux", env: { DISPLAY: ":1", PATH: "/usr/bin" }, which, run: run2, clipboard: makeClipboard(), activationHelper: HELPER_BIN, capture: async () => null },
  );
  assert.equal(ok2.ok, true);
  assert.equal(ok2.stage, "filled");
  assert.ok(calls2.some((call) => call[0] === HELPER_BIN), "应先调用激活 helper");
  assert.ok(calls2.some((call) => call.includes("ctrl+v")), "激活后应走单进程粘贴");
});

test("buildFocusPasteArgs 把 focus/点击/粘贴合并成一次 xdotool 调用", () => {
  const args = buildFocusPasteArgs({ id: "102", geometry: { x: 0, y: 0, width: 1513, height: 1005 } });
  assert.deepEqual(args.slice(0, 4), ["windowfocus", "102", "getwindowfocus", "mousemove"]);
  assert.ok(args.includes("click") && args.includes("ctrl+v"));
});

test("提交原语必须显式 confirm:true；未确认时不动鼠标", async () => {
  const calls = [];
  const run = async (command, args) => { calls.push([command, ...args]); return ok(); };
  const window = { id: "102", geometry: { x: 176, y: 40, width: 1513, height: 1005 } };
  const blocked = await submitTeleAgentDispatch(window, { run, xdotool: "/usr/bin/xdotool", env: {} });
  assert.equal(blocked.ok, false);
  assert.equal(blocked.stage, "submit");
  assert.equal(calls.length, 0);

  const done = await submitTeleAgentDispatch(window, { run, xdotool: "/usr/bin/xdotool", env: {}, confirm: true });
  assert.equal(done.ok, true);
  assert.equal(done.point.x, Math.round(1513 * RUN_POINT_RATIO.x));
  assert.equal(done.point.y, Math.round(1005 * RUN_POINT_RATIO.y));
});

test("workbuddy 等其它 Agent 不受影响；linux 只在注入 dispatchLinux 时才派发", async () => {
  let linux = 0;
  let win = 0;
  const dispatchLinux = async (payload) => { linux += 1; return { ok: true, stage: "filled", manualSubmit: true, project: payload.project }; };
  const dispatch = async () => { win += 1; return { ok: true, stage: "sent", verified: true }; };

  assert.deepEqual(await runHandoffDispatch({ agent: "workbuddy", autoSend: true, projectName: "p", text: "t", platform: "linux" }), { skipped: "not-requested" });
  assert.deepEqual(await runHandoffDispatch({ agent: "teleagent", autoSend: true, projectName: "p", text: "t", platform: "linux" }), { skipped: "platform" });
  assert.deepEqual(await runHandoffDispatch({ agent: "teleagent", autoSend: true, projectName: "p", text: "t", platform: "darwin" }), { skipped: "platform" });

  const linuxHit = await runHandoffDispatch({ agent: "teleagent", autoSend: true, projectName: "p", text: "t", platform: "linux", dispatch, dispatchLinux });
  assert.equal(linuxHit.stage, "filled");
  assert.equal(linux, 1);
  assert.equal(win, 0);

  const winHit = await runHandoffDispatch({ agent: "teleagent", autoSend: true, projectName: "p", text: "t", platform: "win32", dispatch, dispatchLinux });
  assert.equal(winHit.stage, "sent");
  assert.equal(win, 1);
});

test("PPM 解析与“输入框是否变化”的判据", () => {
  const ppm = (w, h, fill) => {
    const data = Buffer.alloc(w * h * 3, fill);
    return Buffer.concat([Buffer.from(`P6\n${w} ${h}\n255\n`, "ascii"), data]);
  };
  const before = parsePpm(ppm(200, 200, 0));
  const same = parsePpm(ppm(200, 200, 0));
  const afterBytes = ppm(200, 200, 0);
  // 在输入框区域涂一块亮色，模拟出现文字
  for (let y = 140; y < 160; y += 1) {
    for (let x = 70; x < 180; x += 1) {
      const offset = 16 + (y * 200 + x) * 3;
      afterBytes[offset] = 255;
      afterBytes[offset + 1] = 255;
      afterBytes[offset + 2] = 255;
    }
  }
  const after = parsePpm(afterBytes);
  assert.equal(before.width, 200);
  assert.equal(composerLooksFilled(before, same), false);
  assert.equal(composerLooksFilled(before, after), true);
  assert.equal(composerLooksFilled(null, after), null);

  // 16-bit PPM：每通道 2 字节，采样必须读高字节而不是相邻通道的低字节
  const ppm16 = Buffer.concat([Buffer.from("P6\n2 2\n65535\n", "ascii"), Buffer.from([
    0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
    255, 255, 255, 255, 255, 255, 0, 0, 0, 0, 0, 0,
  ])]);
  const sixteen = parsePpm(ppm16);
  assert.equal(sixteen.channels, 6);
  assert.equal(sixteen.width, 2);
  assert.equal(sixteen.height, 2);
});

test("写剪贴板：Electron 可用时读回一致；缺 xclip 时返回 dependency", async () => {
  const clipboard = makeClipboard();
  const viaElectron = await writeClipboard("中文测试", { clipboard });
  assert.equal(viaElectron.ok, true);
  assert.equal(viaElectron.source, "electron");
  assert.equal(clipboard.text, "中文测试");

  const missing = await writeClipboard("x", { clipboard: null, xclip: "", run: async () => ok() });
  assert.equal(missing.ok, false);
  assert.equal(missing.stage, "dependency");
});

test("失败阶段都登记在 DISPATCH_STAGES，且模块不引入网络请求", () => {
  for (const stage of ["dependency", "focus", "paste", "submit"]) {
    assert.ok(DISPATCH_STAGES.includes(stage), `未登记的阶段：${stage}`);
  }
  const source = fs.readFileSync(path.join(import.meta.dirname, "../src/delegation/teleagent-dispatch-linux.js"), "utf8");
  assert.equal(/https?:\/\//.test(source), false);
  assert.equal(/\bfetch\s*\(/.test(source), false);
  assert.equal(/node:https?/.test(source), false);
});

}
