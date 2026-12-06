// Project-folder dispatch: the resolved folder must reach the runner, not just the job record.
import test from "node:test";
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { Delegator, ancestorLines, buildWindowsPowerShellLauncher, psSingleQuote } from '../src/delegation.js';
import { parseCodexTrustedDirs, resetLoginShellPathCache, resolveWindowsTerminalCli } from '../src/delegation-runners.js';
import { DEFAULTS, deepMerge } from '../src/constants.js';
import { writeMockNodeBin } from './helpers/mock-cli.mjs';

test("project dispatch", async () => {
const req = createRequire(import.meta.url);
globalThis.require = (s) => s === 'electron' ? { shell: { openExternal() {} } } : req(s);

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ad-project-dispatch-'));
const vault = path.join(root, 'vault');
const project = path.join(root, 'demo-project');
const explicitProject = path.join(root, 'explicit-project');
for (const dir of [vault, project, explicitProject]) fs.mkdirSync(dir, { recursive: true });
const cwdFile = path.join(root, 'ran-in.txt');
const bin = writeMockNodeBin(root, 'claude', `
require('fs').writeFileSync(${JSON.stringify(cwdFile)}, process.cwd());
process.stdout.write('完成');
`);

let note = '- [[demo]]\n\t- TODO 只做这一项\n';
const plugin = {
  settings: deepMerge(DEFAULTS, {}),
  jobs: {},
  vaultPath: vault,
  usage: { meta: new Map() },
  saved: 0,
  saveSettings() { this.saved++; },
  saveJobs() {},
  refreshUI() {},
  notice() {},
  readNote: async () => note,
  writeNote: async (p, text) => { note = text; },
  agentEnabled: () => true,
  modelsFor: () => [],
  defaultModel: () => '',
};
Object.assign(plugin.settings.delegate.claude, { path: bin, cwd: "", autoTrustedCwd: false, openDesktop: false, useBackground: false });
plugin.settings.autoWriteResult = false;
plugin.settings.projectFolders = { demo: project };

const d = new Delegator(plugin);
const lines = () => note.split('\n');
const wait = async (job) => {
  for (let i = 0; i < 400 && ['starting', 'running'].includes(job.state); i++) await new Promise((r) => setTimeout(r, 10));
  assert.equal(job.state, 'done');
};
const real = (p) => fs.realpathSync(p);
const norm = (p) => String(p || '').replace(/\\/g, '/');
const ranIn = () => fs.realpathSync(fs.readFileSync(cwdFile, 'utf8'));

try {
  // A [[demo]] ancestor link selects the registered folder for an ordinary dispatch.
  const auto = await d.delegate({ file: { path: 'task.md' }, lines: lines(), line: 1, agent: 'claude', destination: 'background' });
  await wait(auto);
  assert.equal(auto.cwd, norm(project));
  assert.equal(auto.project, 'demo');
  assert.equal(ranIn(), real(project), 'the runner really started in the project folder');
  assert.deepEqual(ancestorLines(lines(), 1), ['- [[demo]]']);
  assert.ok(plugin.settings.noteDispatchSessions?.[auto.sessionId], 'ordinary-note dispatch is marked for autoLog to skip');

  // An explicit folder wins and is remembered under the given project name.
  const explicit = await d.delegate({
    file: { path: 'task.md' }, lines: lines(), line: 1, agent: 'claude',
    destination: 'background', cwd: explicitProject, projectName: '显式项目', newSession: true,
  });
  await wait(explicit);
  assert.equal(explicit.cwd, norm(explicitProject));
  assert.equal(explicit.project, '显式项目');
  assert.equal(ranIn(), real(explicitProject));
  assert.equal(plugin.settings.projectFolders['显式项目'], norm(explicitProject), 'explicit folder is remembered');
  assert.ok(plugin.saved >= 1);

  // The note's project outranks the per-agent default cwd.
  plugin.settings.delegate.claude.cwd = explicitProject;
  plugin.settings.projectFolders = { demo: project };
  const priority = await d.delegate({ file: { path: 'task.md' }, lines: lines(), line: 1, agent: 'claude', destination: 'background', newSession: true });
  await wait(priority);
  assert.equal(priority.cwd, norm(project), 'note project wins over delegate.claude.cwd');
  assert.equal(ranIn(), real(project));
  plugin.settings.delegate.claude.cwd = '';

  // Turning the automatic lookup off keeps the vault root.
  plugin.settings.autoProjectFolder = false;
  const off = await d.delegate({ file: { path: 'task.md' }, lines: lines(), line: 1, agent: 'claude', destination: 'background', newSession: true });
  await wait(off);
  assert.equal(norm(off.cwd), norm(vault));
  assert.equal(ranIn(), real(vault));
  plugin.settings.autoProjectFolder = true;

  // explicitVault: true overrides delegate[agent].cwd and note project links.
  plugin.settings.delegate.claude.cwd = explicitProject;
  const forcedVault = await d.delegate({
    file: { path: 'task.md' }, lines: lines(), line: 1, agent: 'claude',
    destination: 'background', explicitVault: true, fromDialog: true, newSession: true,
  });
  await wait(forcedVault);
  assert.equal(norm(forcedVault.cwd), norm(vault));
  assert.equal(forcedVault.project, '');
  assert.equal(ranIn(), real(vault), 'explicitVault forces runner to execute inside vaultPath');
  plugin.settings.delegate.claude.cwd = '';

  // Non-existent explicit cwd fails fast with clear error instead of ENOENT from runner.
  await assert.rejects(
    () => d.delegate({
      file: { path: 'task.md' }, lines: lines(), line: 1, agent: 'claude',
      destination: 'background', cwd: path.join(root, 'does-not-exist'), newSession: true,
    }),
    /工作目录不存在/,
  );

  // handoffCli resolves registered project folders and passes Codex -C + --add-dir vault.
  plugin.settings.delegate.codex.path = process.platform === 'win32' ? process.execPath : bin;
  const termCalls = [];
  d.openTerminal = async (cmd, cwd, ...rest) => { termCalls.push({ cmd, cwd, rest }); return 'terminal'; };
  const handoffJob = await d.handoffCli({
    file: { path: 'task.md' }, lines: lines(), line: 1, agent: 'codex', newSession: true,
  });
  assert.equal(handoffJob.cwd, norm(project));
  assert.equal(handoffJob.project, 'demo');
  assert.equal(termCalls.length, 1);
  assert.equal(termCalls[0].cwd, norm(project));
  if (process.platform === 'win32') {
    const psMatch = /-File "([^"]+\.ps1)"/.exec(termCalls[0].cmd);
    assert.ok(psMatch, 'win32 handoffCli generates a PowerShell launcher script');
    const psNorm = fs.readFileSync(psMatch[1], 'utf8').replace(/\\/g, '/');
    assert.ok(psNorm.includes("'-C', '" + norm(project) + "'"), 'win32 codex handoffCli sets -C project cwd in ps1');
    assert.ok(psNorm.includes("'--add-dir', '" + norm(vault) + "'"), 'win32 codex handoffCli includes --add-dir vaultPath in ps1');
  } else {
    assert.ok(termCalls[0].cmd.includes(`-C '${norm(project)}'`), 'codex handoffCli sets -C project cwd');
    assert.ok(termCalls[0].cmd.includes(`--add-dir '${norm(vault)}'`), 'codex handoffCli includes --add-dir vaultPath');
  }

  const handoffOptions = { file: { path: 'task.md' }, lines: lines(), line: 1, agent: 'codex', newSession: true };
  const priorJobIds = Object.keys(d.jobs);
  const brokenPath = path.join(root, 'missing-codex');
  plugin.settings.delegate.codex.path = brokenPath;
  await assert.rejects(() => d.handoffCli(handoffOptions), /找不到 Codex CLI/);
  assert.equal(termCalls.length, 1, 'missing CLI must not open a terminal');
  plugin.settings.delegate.codex.path = process.platform === 'win32' ? process.execPath : bin;
  d.openTerminal = async () => '';
  await assert.rejects(() => d.handoffCli(handoffOptions), /无法打开终端/);
  assert.deepEqual(Object.keys(d.jobs), priorJobIds, 'failed terminal handoffs must not leave pending jobs');

  // continueSession recovers gracefully when a job's previous cwd was removed on disk.
  const goneDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ad-gone-'));
  fs.rmSync(goneDir, { recursive: true, force: true });
  const notices = [];
  plugin.notice = (msg) => notices.push(msg);
  const contBin = writeMockNodeBin(root, 'dsh-cont', `
const fs = require('fs');
const rl = require('readline').createInterface({ input: process.stdin });
const send = (m) => process.stdout.write(JSON.stringify(m) + '\\n');
fs.writeFileSync(${JSON.stringify(cwdFile)}, process.cwd());
rl.on('line', (line) => {
  const m = JSON.parse(line);
  if (m.method === 'initialize') return send({ id: m.id, result: { agentCapabilities: { sessionCapabilities: { resume: {} } } } });
  if (m.method === 'session/resume' || m.method === 'session/new') return send({ id: m.id, result: { sessionId: m.params.sessionId || 'sid-gone-dir', configOptions: [] } });
  if (m.method === 'session/prompt') {
    send({ method: 'session/update', params: { sessionId: 'sid-gone-dir', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '续聊成功' } } } });
    return send({ id: m.id, result: { stopReason: 'end_turn' } });
  }
  if (m.id != null) send({ id: m.id, result: {} });
});
`);
  plugin.settings.delegate.dsh.path = contBin;
  const contJob = await d.continueSession({
    agent: 'dsh', sid: 'sid-gone-dir', cwd: goneDir, path: 'task.md',
  }, '继续执行');
  await wait(contJob);
  assert.equal(contJob.cwd, norm(project), 'continueSession falls back to note project when old cwd disappeared');
  assert.equal(ranIn(), real(project));
  assert.ok(notices.some((m) => /原工作目录不存在/.test(m)), 'notifies user when recovering from missing cwd');

  // Windows PowerShell UTF-8 launcher escaping & Codex TOML trusted-dirs parsing
  assert.equal(psSingleQuote("it's $var %TEMP%"), "'it''s $var %TEMP%'");
  const psScript = buildWindowsPowerShellLauncher({
    bin: 'C:\\Program Files\\Codex\\codex.exe',
    preArgs: ['exec', '--model', "o'3"],
    taskFile: 'C:\\Users\\陈\\AppData\\Local\\Temp\\prompt.txt',
    postArgs: ['--full'],
  });
  assert.equal(psScript.charCodeAt(0), 0xfeff, 'Windows PowerShell must detect UTF-8 in launcher source');
  assert.match(psScript, /\[Console\]::InputEncoding/);
  assert.match(psScript, /\[System\.IO\.File\]::ReadAllText\('C:\\Users\\陈\\AppData\\Local\\Temp\\prompt\.txt'/);
  assert.ok(psScript.includes("[Diagnostics.ProcessStartInfo]::new('C:\\Program Files\\Codex\\codex.exe')"));
  assert.ok(psScript.includes("@('exec', '--model', 'o''3', $taskText, '--full')"));
  assert.ok(psScript.includes(String.raw`(\\+)\z`), 'PowerShell native arg escaper anchors trailing backslashes at end of string');

  // resolveWindowsTerminalCli resolves sibling .exe pass-throughs, cmd-shim 6.0.3 & main, and rejects custom batch scripts.
  {
    const winDir = path.join(root, 'win-cli');
    const nodeDir = path.join(root, 'win-node');
    const pkgDir = path.join(winDir, 'node_modules', 'demo');
    fs.mkdirSync(pkgDir, { recursive: true });
    fs.mkdirSync(nodeDir, { recursive: true });
    const nativeExe = path.join(winDir, 'codex.exe');
    const entryJs = path.join(pkgDir, 'cli.js');
    const pathNodeExe = path.join(nodeDir, 'node.exe');
    fs.writeFileSync(nativeExe, '');
    fs.writeFileSync(entryJs, '');
    fs.writeFileSync(pathNodeExe, '');

    assert.deepEqual(resolveWindowsTerminalCli(nativeExe, { platform: 'win32' }), { bin: nativeExe, prefix: [] });

    const directNoSlash = path.join(winDir, 'direct1.cmd');
    fs.writeFileSync(directNoSlash, '@echo off\r\n"%~dp0codex.exe" %*\r\n');
    assert.deepEqual(resolveWindowsTerminalCli(directNoSlash, { platform: 'win32' }), { bin: nativeExe, prefix: [] });

    const directWithSlash = path.join(winDir, 'direct2.cmd');
    fs.writeFileSync(directWithSlash, '@echo off\r\n"%~dp0\\codex.exe" %*\r\n');
    assert.deepEqual(resolveWindowsTerminalCli(directWithSlash, { platform: 'win32' }), { bin: nativeExe, prefix: [] });

    const shim603 = path.join(winDir, 'demo-603.cmd');
    fs.writeFileSync(shim603, [
      '@ECHO off',
      'GOTO start',
      ':find_dp0',
      'SET dp0=%~dp0',
      'EXIT /b',
      ':start',
      'SETLOCAL',
      'CALL :find_dp0',
      'IF EXIST "%dp0%\\node.exe" (',
      '  SET "_prog=%dp0%\\node.exe"',
      ') ELSE (',
      '  SET "_prog=node"',
      '  SET PATHEXT=%PATHEXT:;.JS;=;%',
      ')',
      'endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\node_modules\\demo\\cli.js" %*',
      '',
    ].join('\r\n'));
    assert.deepEqual(
      resolveWindowsTerminalCli(shim603, { platform: 'win32', pathDirs: [nodeDir] }),
      { bin: pathNodeExe, prefix: [entryJs] },
      'cmd-shim 6.0.3 layout resolves PATH node.exe and target script',
    );

    const shimMain = path.join(winDir, 'demo-main.cmd');
    fs.writeFileSync(shimMain, [
      '@ECHO off',
      'GOTO start',
      ':find_dp0',
      'SET dp0=%~dp0',
      'EXIT /b',
      ':start',
      'SETLOCAL',
      'CALL :find_dp0',
      'IF EXIST "%dp0%\\node.exe" (',
      '  SET "_prog=%dp0%\\node.exe"',
      ') ELSE (',
      '  SET "_prog=node"',
      ')',
      'endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & set PATHEXT=%PATHEXT:;.JS;=;% & "%_prog%"  "%dp0%\\node_modules\\demo\\cli.js" %*',
      '',
    ].join('\r\n'));
    const localNodeExe = path.join(winDir, 'node.exe');
    fs.writeFileSync(localNodeExe, '');
    assert.deepEqual(
      resolveWindowsTerminalCli(shimMain, { platform: 'win32', pathDirs: [nodeDir] }),
      { bin: localNodeExe, prefix: [entryJs] },
      'cmd-shim main layout prefers sibling node.exe over PATH',
    );

    const prefixedCustom = path.join(winDir, 'prefixed.cmd');
    fs.writeFileSync(prefixedCustom, [
      '@ECHO off',
      'SET EXTRA=1',
      'CALL :find_dp0',
      'IF EXIST "%dp0%\\node.exe" (',
      '  SET "_prog=%dp0%\\node.exe"',
      ') ELSE (',
      '  SET "_prog=node"',
      ')',
      'endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & set PATHEXT=%PATHEXT:;.JS;=;% & "%_prog%"  "%dp0%\\node_modules\\demo\\cli.js" %*',
    ].join('\r\n'));
    assert.equal(resolveWindowsTerminalCli(prefixedCustom, { platform: 'win32', pathDirs: [nodeDir] }), null);

    const customBatch = path.join(winDir, 'custom.bat');
    fs.writeFileSync(customBatch, '@echo off\r\necho custom\r\n"%~dp0codex.exe" %*\r\n');
    assert.equal(resolveWindowsTerminalCli(customBatch, { platform: 'win32', pathDirs: [nodeDir] }), null);

    const shimFlags = path.join(winDir, 'demo-flags.cmd');
    fs.writeFileSync(shimFlags, [
      '@ECHO off',
      'GOTO start',
      ':find_dp0',
      'SET dp0=%~dp0',
      'EXIT /b',
      ':start',
      'SETLOCAL',
      'CALL :find_dp0',
      'IF EXIST "%dp0%\\node.exe" (',
      '  SET "_prog=%dp0%\\node.exe"',
      ') ELSE (',
      '  SET "_prog=node"',
      ')',
      'endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%" --no-warnings --max-old-space-size=4096 "%dp0%\\node_modules\\demo\\cli.js" %*',
    ].join('\r\n'));
    assert.deepEqual(
      resolveWindowsTerminalCli(shimFlags, { platform: 'win32', pathDirs: [nodeDir] }),
      { bin: localNodeExe, prefix: ['--no-warnings', '--max-old-space-size=4096', entryJs] },
      'cmd-shim with safe Node interpreter flags preserves flags ahead of entry script',
    );

    const shimChained = path.join(winDir, 'demo-chained.cmd');
    fs.writeFileSync(shimChained, [
      '@ECHO off',
      'GOTO start',
      ':find_dp0',
      'SET dp0=%~dp0',
      'EXIT /b',
      ':start',
      'SETLOCAL',
      'CALL :find_dp0',
      'IF EXIST "%dp0%\\node.exe" (',
      '  SET "_prog=%dp0%\\node.exe"',
      ') ELSE (',
      '  SET "_prog=node"',
      ')',
      'endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%" --no-warnings & echo evil "%dp0%\\node_modules\\demo\\cli.js" %*',
    ].join('\r\n'));
    assert.equal(resolveWindowsTerminalCli(shimChained, { platform: 'win32', pathDirs: [nodeDir] }), null);

    const shimEval = path.join(winDir, 'demo-eval.cmd');
    fs.writeFileSync(shimEval, [
      '@ECHO off',
      'GOTO start',
      ':find_dp0',
      'SET dp0=%~dp0',
      'EXIT /b',
      ':start',
      'SETLOCAL',
      'CALL :find_dp0',
      'IF EXIST "%dp0%\\node.exe" (',
      '  SET "_prog=%dp0%\\node.exe"',
      ') ELSE (',
      '  SET "_prog=node"',
      ')',
      'endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%" -e evil "%dp0%\\node_modules\\demo\\cli.js" %*',
    ].join('\r\n'));
    assert.equal(resolveWindowsTerminalCli(shimEval, { platform: 'win32', pathDirs: [nodeDir] }), null);
  }

  if (process.platform !== 'win32') {
    const loginBinDir = path.join(root, 'login-shell-bin');
    fs.mkdirSync(loginBinDir, { recursive: true });
    const bareName = 'my-login-codex';
    const bareBin = path.join(loginBinDir, bareName);
    fs.writeFileSync(bareBin, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    const mockShell = path.join(root, 'mock-login-shell.sh');
    fs.writeFileSync(mockShell, `#!/bin/sh\nprintf "__AD_PATH__%s__AD_PATH__" ${JSON.stringify(loginBinDir)}\n`, { mode: 0o755 });

    const prevShell = process.env.SHELL;
    const prevTerm = d.openTerminal;
    const prevCodexPath = plugin.settings.delegate.codex.path;
    const loginCalls = [];
    process.env.SHELL = mockShell;
    resetLoginShellPathCache();
    d.openTerminal = async (cmd, cwd) => { loginCalls.push({ cmd, cwd }); return 'terminal'; };
    try {
      plugin.settings.delegate.codex.path = bareName;
      const loginJob = await d.handoffCli({
        file: { path: 'task.md' }, lines: lines(), line: 1, agent: 'codex', newSession: true,
      });
      assert.equal(loginCalls.length, 1);
      assert.ok(loginCalls[0].cmd.includes(bareBin), 'handoffCli resolves bare CLI name from login-shell PATH');
      assert.ok(loginJob.id);

      // Directory path or missing explicit path must still be rejected immediately.
      plugin.settings.delegate.codex.path = loginBinDir;
      await assert.rejects(() => d.handoffCli({
        file: { path: 'task.md' }, lines: lines(), line: 1, agent: 'codex', newSession: true,
      }), /找不到 Codex CLI/);
      plugin.settings.delegate.codex.path = path.join(root, 'missing', bareName);
      await assert.rejects(() => d.handoffCli({
        file: { path: 'task.md' }, lines: lines(), line: 1, agent: 'codex', newSession: true,
      }), /找不到 Codex CLI/);
    } finally {
      if (prevShell === undefined) delete process.env.SHELL;
      else process.env.SHELL = prevShell;
      resetLoginShellPathCache();
      d.openTerminal = prevTerm;
      plugin.settings.delegate.codex.path = prevCodexPath;
    }
  }

  const parsedTrusted = parseCodexTrustedDirs([
    '[projects."C:\\\\work\\\\My Repo"]',
    'trust_level = "trusted"',
    "[projects.'D:\\另一项目']",
    'trust_level = "trusted"',
    '[projects."C:\\\\untrusted"]',
    'trust_level = "untrusted"',
  ].join('\n'));
  assert.deepEqual(parsedTrusted, ['C:\\work\\My Repo', 'D:\\另一项目']);

  console.log('PASS project dispatch: auto link folder, explicit folder + memory, explicitVault, handoffCli, continueSession recovery');
} finally {
  clearTimeout(d._saveT);
  fs.rmSync(root, { recursive: true, force: true });
}
});
