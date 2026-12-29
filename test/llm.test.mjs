import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  runCodex, runJournalModel, detectJournalProviders, resolveJournalProvider, normalizeApiUrl, runOpenAiApi,
  parseOpenAiSseLines, extractClaudeStreamDelta,
  JOURNAL_SYSTEM_PREFIX,
  journalProviderChain, resetJournalFailoverState, setJournalApiConsent,
} from '../src/llm.js';
import { Dreaming } from '../src/dream/dream.js';
import { writeMockNodeBin } from './helpers/mock-cli.mjs';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ad-llm-test-'));
const bin = writeMockNodeBin(dir, 'fake-cli', `
const fs = require('fs');
const args = process.argv.slice(2);
let input = '';
process.stdin.on('data', d => input += d);
process.stdin.on('end', () => {
 if (input.includes('FAIL')) { console.error('test CLI failure'); process.exit(1); }
 if (input.includes('HANG')) { setTimeout(() => {}, 10000); return; }
 const out = JSON.stringify({args, input});
 if (args[0] === 'exec') fs.writeFileSync(args[args.indexOf('--output-last-message') + 1], out);
 else console.log(JSON.stringify({result: out}));
});
`);
try {
  await test('Codex journaling passes model, effort, isolation flags and stdin without a shell', async () => {
    const r = JSON.parse(await runJournalModel('正文 $(echo nope)', {autoLogProvider:'codex', autoLogPath:bin, autoLogModel:'custom model', autoLogEffort:'low'}));
    assert.equal(r.args[r.args.indexOf('--model')+1], 'custom model');
    for (const flag of ['--ephemeral', '--ignore-user-config', '--ignore-rules', '--skip-git-repo-check']) assert.ok(r.args.includes(flag));
    assert.ok(r.args.includes('model_reasoning_effort="low"'));
    assert.equal(r.args[r.args.indexOf('--sandbox')+1], 'read-only');
    assert.ok(r.input.includes('$(echo nope)'));
    assert.ok(!fs.existsSync(path.dirname(r.args[r.args.indexOf('--output-last-message')+1])));
  });
  await test('Polish model override and same-model fallback use the selected CLI', async () => {
    const cfg = {autoLogProvider:'codex', delegate:{codex:{path:bin}}, autoLogModel:'small', roundPolishModel:'polish'};
    let r = JSON.parse(await runJournalModel('总结', cfg, {polish:true}));
    assert.equal(r.args[r.args.indexOf('--model')+1], 'polish');
    cfg.roundPolishModel = '';
    r = JSON.parse(await runJournalModel('总结', cfg, {polish:true}));
    assert.equal(r.args[r.args.indexOf('--model')+1], 'small');
  });
  await test('Existing Claude configuration remains supported', async () => {
    const r = JSON.parse(await runJournalModel('总结', {autoLogPath:bin, autoLogModel:'haiku'}));
    assert.ok(r.args.includes('--no-session-persistence'));
    assert.ok(r.args.includes('--strict-mcp-config'));
    assert.equal(r.args[r.args.indexOf('--setting-sources')+1], 'user,project');
    assert.equal(r.args[r.args.indexOf('--model')+1], 'haiku');
  });
  await test('CLI failure and timeout reject instead of returning a false success', async () => {
    await assert.rejects(runCodex('FAIL', {bin}), /test CLI failure/);
    await assert.rejects(runCodex('HANG', {bin, timeout:0.1}), /没回来/);
  });

  await test('agy, qodercli, and codebuddy JSON outputs are parsed cleanly and avoid errors', async () => {
    const cliDir = path.join(dir, 'clis');
    fs.mkdirSync(cliDir, { recursive: true });
    const fakeAgy = writeMockNodeBin(cliDir, 'agy', `
      const args = process.argv.slice(2);
      if (args.some(a => a.includes('ERR_AGY'))) console.log(JSON.stringify({status:'ERROR', error:'quota hit'}));
      else console.log(JSON.stringify({status:'SUCCESS', response: JSON.stringify({args})}));
    `);
    const fakeQoder = writeMockNodeBin(cliDir, 'qodercli', `
      console.log(JSON.stringify({is_error:false, result: JSON.stringify({args: process.argv.slice(2)})}));
    `);
    const fakeCb = writeMockNodeBin(cliDir, 'codebuddy', `
      console.log(JSON.stringify([{type:'message', role:'user'}, {type:'result', is_error:false, result: JSON.stringify({args: process.argv.slice(2)})}]));
    `);

    const agyRes = JSON.parse(await runJournalModel('总结内容', { autoLogProvider: 'agy', autoLogPath: fakeAgy, autoLogModel: 'gemini-3.8-flash-low' }));
    assert.ok(agyRes.args.includes('--output-format'));
    assert.ok(agyRes.args.includes('gemini-3.8-flash-low'));
    assert.ok(agyRes.args.some((a) => a.startsWith('--print=') && a.includes('总结内容')));
    await assert.rejects(runJournalModel('ERR_AGY', { autoLogProvider: 'agy', autoLogPath: fakeAgy }), /quota hit/);

    const qRes = JSON.parse(await runJournalModel('整理标题', { autoLogProvider: 'qodercli', autoLogPath: fakeQoder, autoLogModel: 'auto' }));
    assert.ok(qRes.args.includes('--no-session-persistence'));
    assert.equal(qRes.args[qRes.args.indexOf('-m') + 1], 'auto');

    const cbRes = JSON.parse(await runJournalModel('CodeBuddy', { autoLogProvider: 'codebuddy', autoLogPath: fakeCb }));
    assert.ok(cbRes.args.includes('--output-format'));
    assert.ok(cbRes.args.includes('json'));
  });

  await test('automatic API calls ask first, remember the grant and the refusal', async () => {
    const http = await import('node:http');
    const server = http.createServer((req, res) => {
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ choices: [{ message: { content: '整理好了' } }] }));
    });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const apiCfg = {
      autoLogProvider: 'api', autoLogApiConfirm: true, autoLogModel: 'test-model',
      autoLogApiUrl: `http://127.0.0.1:${server.address().port}/v1`, autoLogApiKey: 'k',
    };
    let asked = 0;
    try {
      resetJournalFailoverState();
      setJournalApiConsent(() => { asked += 1; return false; });
      await assert.rejects(runJournalModel('整理', apiCfg, { automatic: true }), /没有授权调用 API/);
      assert.equal(asked, 1);
      await assert.rejects(runJournalModel('整理', apiCfg, { automatic: true }), /没有授权调用 API/);
      assert.equal(asked, 1, 'a refusal is remembered, not re-asked every cycle');

      resetJournalFailoverState();
      setJournalApiConsent(() => { asked += 1; return true; });
      assert.equal(await runJournalModel('整理', apiCfg, { automatic: true }), '整理好了');
      assert.equal(asked, 2);
      assert.equal(await runJournalModel('整理', apiCfg, { automatic: true }), '整理好了');
      assert.equal(asked, 2, 'the grant covers the following 30 minutes');

      resetJournalFailoverState();
      setJournalApiConsent(() => { throw new Error('manual calls must not ask'); });
      assert.equal(await runJournalModel('整理', apiCfg), '整理好了');
    } finally {
      setJournalApiConsent(null);
      resetJournalFailoverState();
      await new Promise((r) => server.close(r));
    }
  });

  await test('a rate-limited source falls over to the configured backup and cools down', async () => {
    const quotaBin = writeMockNodeBin(dir, 'quota-cli', `console.error('usage limit reached, retry later'); process.exit(1);\n`);
    resetJournalFailoverState();
    const cfg = {
      autoLogProvider: 'codex', autoLogPath: quotaBin, autoLogFailover: true, autoLogBackupProvider: 'claude',
      delegate: { claude: { path: bin } },
    };
    assert.deepEqual(journalProviderChain(cfg).map((x) => x.id), ['codex', 'claude']);
    const answer = JSON.parse(await runJournalModel('正文', cfg));
    assert.ok(answer.args.includes('--model'), 'the backup Claude CLI answered');
    // 撞限额的那家在冷却期内被跳过，直接用上次成功的备用来源
    assert.deepEqual(journalProviderChain(cfg).map((x) => x.id), ['claude']);
    resetJournalFailoverState();
    await assert.rejects(runJournalModel('正文', { ...cfg, autoLogFailover: false }), /usage limit/);
    resetJournalFailoverState();
  });

  await test('DeepSeek CLI provider runs deepseek-ds and returns plain text', async () => {
    const dsBin = writeMockNodeBin(dir, 'deepseek-ds', `console.log(JSON.stringify({args: process.argv.slice(2)}).slice(0));\n`);
    const out = await runJournalModel('整理一下', { autoLogProvider: 'deepseek', autoLogPath: dsBin, autoLogModel: 'deepseek-chat' });
    const parsed = JSON.parse(out);
    assert.deepEqual(parsed.args.slice(0, 6), ['-p', process.platform === 'win32' ? `${JOURNAL_SYSTEM_PREFIX}  整理一下` : `${JOURNAL_SYSTEM_PREFIX}\n\n整理一下`, '--output-format', 'text', '--skip-trust', '-m']);
    assert.equal(parsed.args[6], 'deepseek-chat');
    assert.ok(detectJournalProviders({ cfg: { autoLogProvider: 'deepseek' } }).providers.some((p) => p.id === 'deepseek'));
  });

  await test('detectJournalProviders finds installed+signed-in local CLIs and picks default cleanly', () => {
    const fakeHome = path.join(dir, 'scan-home');
    const localBin = path.join(fakeHome, '.local', 'bin');
    fs.mkdirSync(localBin, { recursive: true });
    for (const name of ['claude', 'agy', 'qodercli']) {
      const f = path.join(localBin, name);
      if (name === 'agy') {
        fs.writeFileSync(f, process.platform === 'win32' ? Buffer.from([0x4d, 0x5a, 0x90, 0x00]) : Buffer.from([0xcf, 0xfa, 0xed, 0xfe]));
      } else {
        fs.writeFileSync(f, '#!/bin/sh\nexit 0\n');
      }
      fs.chmodSync(f, 0o755);
    }
    fs.mkdirSync(path.join(fakeHome, '.claude'), { recursive: true });
    fs.writeFileSync(path.join(fakeHome, '.claude', '.credentials.json'), '{}');
    fs.mkdirSync(path.join(fakeHome, '.gemini', 'antigravity'), { recursive: true });
    // qodercli binary present but ~/.qoder absent -> not signed in

    const res = detectJournalProviders({ homeDir: fakeHome, env: { PATH: '' } });
    assert.deepEqual(res.available.map((x) => x.id), ['agy', 'claude']);
    assert.equal(res.recommended, 'agy');
    assert.equal(resolveJournalProvider({ autoLogProvider: 'auto' }, { homeDir: fakeHome, env: { PATH: '' } }), 'agy');
    assert.equal(resolveJournalProvider({ autoLogProvider: 'auto', autoLogPath: '/tmp/custom-polish' }, { homeDir: fakeHome, env: { PATH: '' } }), 'claude');
    assert.equal(resolveJournalProvider({ autoLogProvider: 'auto', autoLogPath: '/tmp/my-codex' }, { homeDir: fakeHome, env: { PATH: '' } }), 'codex');
    assert.equal(resolveJournalProvider({ autoLogProvider: 'api' }, { homeDir: fakeHome, env: { PATH: '' } }), 'api');
    assert.equal(resolveJournalProvider({}, { homeDir: fakeHome, env: { PATH: '' } }), 'claude');
  });

  await test('detectJournalProviders recognizes Claude auth via ANTHROPIC_AUTH_TOKEN env or ~/.claude/settings.json env', () => {
    const fakeHome = path.join(dir, 'claude-settings-auth-home');
    const localBin = path.join(fakeHome, '.local', 'bin');
    fs.mkdirSync(localBin, { recursive: true });
    const claudeBin = path.join(localBin, 'claude');
    fs.writeFileSync(claudeBin, '#!/bin/sh\nexit 0\n');
    fs.chmodSync(claudeBin, 0o755);

    const claudeDir = path.join(fakeHome, '.claude');
    fs.mkdirSync(claudeDir, { recursive: true });
    const settingsPath = path.join(claudeDir, 'settings.json');
    fs.writeFileSync(settingsPath, JSON.stringify({ model: 'sonnet', env: { ANTHROPIC_BASE_URL: 'https://relay.example.com' } }));

    // Only settings.json without token/API key -> not logged in
    let res = detectJournalProviders({ homeDir: fakeHome, env: { PATH: '' } });
    assert.equal(res.providers.find((x) => x.id === 'claude')?.loggedIn, false);

    // Process env ANTHROPIC_AUTH_TOKEN -> logged in
    res = detectJournalProviders({ homeDir: fakeHome, env: { PATH: '', ANTHROPIC_AUTH_TOKEN: 'tok-env' } });
    assert.equal(res.providers.find((x) => x.id === 'claude')?.available, true);

    // ~/.claude/settings.json env.ANTHROPIC_AUTH_TOKEN -> logged in even with clean process env
    fs.writeFileSync(settingsPath, JSON.stringify({ env: { ANTHROPIC_AUTH_TOKEN: 'tok-file', ANTHROPIC_BASE_URL: 'https://relay.example.com' } }));
    res = detectJournalProviders({ homeDir: fakeHome, env: { PATH: '' } });
    assert.equal(res.providers.find((x) => x.id === 'claude')?.available, true);
    assert.equal(res.recommended, 'claude');
    assert.equal(resolveJournalProvider({ autoLogProvider: 'auto' }, { homeDir: fakeHome, env: { PATH: '' } }), 'claude');
  });

  await test('runOpenAiApi normalizes URL, handles auth headers and errors', async () => {
    assert.equal(normalizeApiUrl('https://api.deepseek.com/'), 'https://api.deepseek.com/chat/completions');
    assert.equal(normalizeApiUrl('https://api.openai.com/v1'), 'https://api.openai.com/v1/chat/completions');
    assert.equal(normalizeApiUrl('https://example.com/v1/chat/completions'), 'https://example.com/v1/chat/completions');

    let seenReq = null;
    const ok = await runOpenAiApi('请整理', {
      url: 'https://api.deepseek.com',
      apiKey: 'sk-test',
      model: 'deepseek-chat',
      requestFn: async (u, headers, body) => {
        seenReq = { u, headers, body: JSON.parse(body) };
        return { status: 200, text: JSON.stringify({ choices: [{ message: { content: '整理好了' } }] }) };
      },
    });
    assert.equal(ok, '整理好了');
    assert.equal(seenReq.u, 'https://api.deepseek.com/chat/completions');
    assert.equal(seenReq.headers.Authorization, 'Bearer sk-test');
    assert.equal(seenReq.body.model, 'deepseek-chat');

    await assert.rejects(
      runOpenAiApi('hi', {
        url: 'https://api.deepseek.com',
        model: 'deepseek-chat',
        requestFn: async () => ({ status: 401, text: JSON.stringify({ error: { message: 'Invalid API key' } }) }),
      }),
      /Invalid API key/,
    );
  });

  await test('parseOpenAiSseLines and extractClaudeStreamDelta handle chunked, CRLF, and error events', () => {
    const p1 = parseOpenAiSseLines('data: {"choices":[{"delta":{"content":"你"}}]}\r\ndata: {"choices":[{"delta":{"content":[{"text":"好"}]}}]}\r\ndata: {"choices":[{"delta":{"content":"半');
    assert.deepEqual(p1.deltas, ['你', '好']);
    assert.equal(p1.done, false);
    assert.equal(p1.remainder, 'data: {"choices":[{"delta":{"content":"半');

    const p2 = parseOpenAiSseLines(`${p1.remainder}截"}}]}\ndata: [DONE]\n`);
    assert.deepEqual(p2.deltas, ['半截']);
    assert.equal(p2.done, true);
    assert.equal(p2.remainder, '');

    assert.deepEqual(
      extractClaudeStreamDelta(JSON.stringify({ type: 'stream_event', event: { delta: { type: 'text_delta', text: '片断' } } })),
      { delta: '片断', fullText: '', result: null, isError: false },
    );
    assert.deepEqual(
      extractClaudeStreamDelta(JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: '完整' }] } })),
      { delta: '', fullText: '完整', result: null, isError: false },
    );
    assert.deepEqual(
      extractClaudeStreamDelta(JSON.stringify({ type: 'result', is_error: true, result: 'boom' })),
      { delta: '', fullText: '', result: 'boom', isError: true },
    );
    assert.deepEqual(extractClaudeStreamDelta('not json'), { delta: '', fullText: '', result: null, isError: false });
  });

  await test('runOpenAiApi streams UTF-8 SSE deltas, falls back to JSON, and aborts cleanly mid-stream', async () => {
    const http = await import('node:http');
    let mode = 'sse';
    const seenBodies = [];
    const server = http.createServer((req, res) => {
      let body = '';
      req.on('data', (d) => { body += d; });
      req.on('end', () => {
        seenBodies.push({ headers: req.headers, body: JSON.parse(body) });
        if (mode === 'json') {
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify({ choices: [{ message: { content: '整段回复' } }] }));
          return;
        }
        res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
        res.writeHead(200);
        const first = Buffer.from(`data: ${JSON.stringify({ choices: [{ delta: { content: '中文' } }] })}\n\n`);
        res.write(first.subarray(0, first.length - 8));
        setTimeout(() => {
          if (res.destroyed) return;
          res.write(first.subarray(first.length - 8));
          if (mode === 'abort') return;
          setTimeout(() => {
            if (res.destroyed) return;
            res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: '流式' } }] })}\n\n`);
            res.end('data: [DONE]\n\n');
          }, 15);
        }, 15);
      });
    });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const url = `http://127.0.0.1:${server.address().port}/v1`;
    try {
      const seen = [];
      const out = await runOpenAiApi('你好', {
        url,
        model: 'stream-model',
        onDelta: (delta, acc) => seen.push([delta, acc]),
      });
      assert.equal(out, '中文流式');
      assert.deepEqual(seen, [['中文', '中文'], ['流式', '中文流式']]);
      assert.equal(seenBodies[0].headers.accept, 'text/event-stream');
      assert.equal(seenBodies[0].body.stream, true);

      mode = 'json';
      const jsonSeen = [];
      const jsonOut = await runOpenAiApi('你好', {
        url,
        model: 'stream-model',
        onDelta: (delta, acc) => jsonSeen.push([delta, acc]),
      });
      assert.equal(jsonOut, '整段回复');
      assert.deepEqual(jsonSeen, [['整段回复', '整段回复']]);

      mode = 'abort';
      const ctrl = new AbortController();
      const abortSeen = [];
      await assert.rejects(
        runOpenAiApi('你好', {
          url,
          model: 'stream-model',
          signal: ctrl.signal,
          onDelta: (delta) => {
            abortSeen.push(delta);
            ctrl.abort();
          },
        }),
        (err) => err?.name === 'AbortError',
      );
      assert.deepEqual(abortSeen, ['中文']);
    } finally {
      await new Promise((r) => server.close(r));
    }
  });

  await test('runJournalModel streams Claude stream-json and falls back to json on old CLI flags', async () => {
    const cliDir = path.join(dir, 'stream-clis');
    fs.mkdirSync(cliDir, { recursive: true });
    const fakeClaudeStream = writeMockNodeBin(cliDir, 'claude-stream', `
      const args = process.argv.slice(2);
      if (!args.includes('stream-json') || !args.includes('--include-partial-messages')) process.exit(2);
      const write = (obj) => process.stdout.write(JSON.stringify(obj) + '\\n');
      write({ type: 'stream_event', event: { delta: { type: 'text_delta', text: '第一' } } });
      setTimeout(() => {
        write({ type: 'stream_event', event: { delta: { type: 'text_delta', text: '段' } } });
        write({ type: 'result', is_error: false, result: '第一段' });
      }, 15);
    `);
    const seen = [];
    const out = await runJournalModel('总结', { autoLogProvider: 'claude', autoLogPath: fakeClaudeStream, autoLogModel: 'haiku' }, {
      onDelta: (delta, acc) => seen.push([delta, acc]),
    });
    assert.equal(out, '第一段');
    assert.deepEqual(seen, [['第一', '第一'], ['段', '第一段']]);

    const fakeClaudeOld = writeMockNodeBin(cliDir, 'claude-old', `
      const args = process.argv.slice(2);
      if (args.includes('--include-partial-messages')) {
        console.error('error: unknown option --include-partial-messages');
        process.exit(1);
      }
      console.log(JSON.stringify({ is_error: false, result: '兼容旧版' }));
    `);
    const oldSeen = [];
    const oldOut = await runJournalModel('总结', { autoLogProvider: 'claude', autoLogPath: fakeClaudeOld, autoLogModel: 'haiku' }, {
      onDelta: (delta, acc) => oldSeen.push([delta, acc]),
    });
    assert.equal(oldOut, '兼容旧版');
    assert.deepEqual(oldSeen, [['兼容旧版', '兼容旧版']]);
  });

  await test('runJournalModel streams agy step_update deltas via stdin stream-json', async () => {
    const cliDir = path.join(dir, 'agy-stream');
    fs.mkdirSync(cliDir, { recursive: true });
    const fakeAgyStream = writeMockNodeBin(cliDir, 'agy-stream', `
      const args = process.argv.slice(2);
      if (!args.includes('stream-json') || !args.includes('--input-format')) process.exit(2);
      let input = '';
      process.stdin.on('data', (d) => input += d);
      process.stdin.on('end', () => {
        if (!input.includes('请流式总结')) process.exit(3);
        const write = (obj) => process.stdout.write(JSON.stringify(obj) + '\\n');
        write({ event: 'step_update', step_update: { step_type: 'agent_response', text_delta: 'Ag' } });
        setTimeout(() => {
          write({ event: 'step_update', step_update: { step_type: 'agent_response', text_delta: 'y!' } });
          write({ event: 'result', result: { status: 'SUCCESS', response: 'Agy!' } });
        }, 15);
      });
    `);
    const seen = [];
    const out = await runJournalModel('请流式总结', { autoLogProvider: 'agy', autoLogPath: fakeAgyStream, autoLogModel: 'gemini-3.8-flash-low' }, {
      onDelta: (delta, acc) => seen.push([delta, acc]),
    });
    assert.equal(out, 'Agy!');
    assert.deepEqual(seen, [['Ag', 'Ag'], ['y!', 'Agy!']]);
  });

  await test('streaming failover switches only before first delta and never on abort or mid-stream failure', async () => {
    const cliDir = path.join(dir, 'failover-stream');
    fs.mkdirSync(cliDir, { recursive: true });
    const quotaBin = writeMockNodeBin(cliDir, 'quota-primary', `
      console.error('rate limit exceeded');
      process.exit(1);
    `);
    const partialFailBin = writeMockNodeBin(cliDir, 'partial-primary', `
      process.stdout.write(JSON.stringify({ type: 'stream_event', event: { delta: { type: 'text_delta', text: '半截' } } }) + '\\n');
      setTimeout(() => {
        process.stdout.write(JSON.stringify({ type: 'result', is_error: true, result: 'mid-stream rate limit' }) + '\\n');
      }, 10);
    `);
    const slowBin = writeMockNodeBin(cliDir, 'slow-primary', `
      process.stdout.write(JSON.stringify({ type: 'stream_event', event: { delta: { type: 'text_delta', text: '开端' } } }) + '\\n');
      setTimeout(() => {}, 10000);
    `);
    let backupHits = 0;
    const backupMarker = path.join(cliDir, 'backup-hit.txt');
    const backupBin = writeMockNodeBin(cliDir, 'backup-claude', `
      const fs = require('fs');
      fs.appendFileSync(${JSON.stringify(backupMarker)}, '1');
      process.stdout.write(JSON.stringify({ type: 'stream_event', event: { delta: { type: 'text_delta', text: '备用回答' } } }) + '\\n');
      process.stdout.write(JSON.stringify({ type: 'result', is_error: false, result: '备用回答' }) + '\\n');
    `);
    const readBackupHits = () => fs.existsSync(backupMarker) ? fs.readFileSync(backupMarker, 'utf8').length : 0;

    resetJournalFailoverState();
    const okSeen = [];
    const okOut = await runJournalModel('正文', {
      autoLogProvider: 'codex', autoLogPath: quotaBin, autoLogFailover: true, autoLogBackupProvider: 'claude',
      delegate: { claude: { path: backupBin } },
    }, { onDelta: (d) => okSeen.push(d) });
    assert.equal(okOut, '备用回答');
    assert.deepEqual(okSeen, ['备用回答']);
    backupHits = readBackupHits();
    assert.equal(backupHits, 1);

    resetJournalFailoverState();
    const midSeen = [];
    await assert.rejects(
      runJournalModel('正文', {
        autoLogProvider: 'claude', autoLogPath: partialFailBin, autoLogFailover: true, autoLogBackupProvider: 'agy',
        delegate: { antigravity: { path: backupBin } },
      }, { onDelta: (d) => midSeen.push(d) }),
      /mid-stream rate limit/,
    );
    assert.deepEqual(midSeen, ['半截']);
    assert.equal(readBackupHits(), backupHits, 'must not failover after emitting a partial delta');

    resetJournalFailoverState();
    const ctrl = new AbortController();
    const abortSeen = [];
    await assert.rejects(
      runJournalModel('正文', {
        autoLogProvider: 'claude', autoLogPath: slowBin, autoLogFailover: true, autoLogBackupProvider: 'agy',
        delegate: { antigravity: { path: backupBin } },
      }, {
        signal: ctrl.signal,
        onDelta: (d) => { abortSeen.push(d); ctrl.abort(); },
      }),
      (err) => err?.name === 'AbortError',
    );
    assert.deepEqual(abortSeen, ['开端']);
    assert.equal(readBackupHits(), backupHits, 'must not failover after caller abort');
    resetJournalFailoverState();
  });

  await test('Dreaming exposes supportsStreaming and modelStream matching the injected model runner', async () => {
    const cliDir = path.join(dir, 'dream-stream');
    fs.mkdirSync(cliDir, { recursive: true });
    const fakeClaude = writeMockNodeBin(cliDir, 'claude-dream', `
      process.stdout.write(JSON.stringify({ type: 'stream_event', event: { delta: { type: 'text_delta', text: '梦' } } }) + '\\n');
      process.stdout.write(JSON.stringify({ type: 'stream_event', event: { delta: { type: 'text_delta', text: '境' } } }) + '\\n');
      process.stdout.write(JSON.stringify({ type: 'result', is_error: false, result: '梦境' }) + '\\n');
    `);
    const fakePlugin = {
      app: { vault: { getAbstractFileByPath: () => null } },
      settings: { dream: {} },
    };
    const defaultDream = new Dreaming(fakePlugin);
    assert.equal(defaultDream.supportsStreaming, true);
    assert.equal(typeof defaultDream.modelStream, 'function');
    const seen = [];
    const out = await defaultDream.modelStream(
      '总结',
      { autoLogProvider: 'claude', autoLogPath: fakeClaude },
      { onDelta: (d, acc) => seen.push([d, acc]) },
    );
    assert.equal(out, '梦境');
    assert.deepEqual(seen, [['梦', '梦'], ['境', '梦境']]);

    const customDream = new Dreaming(fakePlugin, async () => '静态');
    assert.equal(customDream.supportsStreaming, false);
    assert.equal(await customDream.modelStream('总结', {}), '静态');
  });

  await test('streaming preserves split multibyte UTF-8 stdout, rejects nonzero Claude exits, stops same-chunk deltas on abort, and cancels consent waits', async () => {
    const http = await import('node:http');
    const cliDir = path.join(dir, 'hardened-stream');
    fs.mkdirSync(cliDir, { recursive: true });

    // 1. Split multibyte UTF-8 Chinese char across raw Buffer writes in Claude stdout
    const splitUtf8Bin = writeMockNodeBin(cliDir, 'claude-utf8-split', `
      const line = JSON.stringify({ type: 'stream_event', event: { delta: { type: 'text_delta', text: '汉' } } }) + '\\n';
      const buf = Buffer.from(line, 'utf8');
      const idx = buf.indexOf(Buffer.from('汉', 'utf8'));
      process.stdout.write(buf.subarray(0, idx + 1));
      setTimeout(() => {
        process.stdout.write(buf.subarray(idx + 1));
        process.stdout.write(JSON.stringify({ type: 'result', is_error: false, result: '汉' }) + '\\n');
      }, 15);
    `);
    const utf8Seen = [];
    const utf8Out = await runJournalModel('测试', { autoLogProvider: 'claude', autoLogPath: splitUtf8Bin }, {
      onDelta: (d) => utf8Seen.push(d),
    });
    assert.equal(utf8Out, '汉');
    assert.deepEqual(utf8Seen, ['汉']);
    assert.ok(!utf8Seen.join('').includes('\uFFFD'));

    // 2. Nonzero Claude exit after partial delta without result rejects and does not failover
    const backupMarker = path.join(cliDir, 'nonzero-backup.txt');
    const nonzeroBin = writeMockNodeBin(cliDir, 'claude-nonzero', `
      process.stdout.write(JSON.stringify({ type: 'stream_event', event: { delta: { type: 'text_delta', text: '截断' } } }) + '\\n');
      setTimeout(() => {
        console.error('claude crashed mid-stream');
        process.exit(1);
      }, 10);
    `);
    const backupBin = writeMockNodeBin(cliDir, 'nonzero-backup', `
      require('fs').writeFileSync(${JSON.stringify(backupMarker)}, 'hit');
      console.log(JSON.stringify({ status: 'SUCCESS', response: 'backup' }));
    `);
    resetJournalFailoverState();
    const nonzeroSeen = [];
    await assert.rejects(
      runJournalModel('测试', {
        autoLogProvider: 'claude', autoLogPath: nonzeroBin, autoLogFailover: true, autoLogBackupProvider: 'agy',
        delegate: { antigravity: { path: backupBin } },
      }, { onDelta: (d) => nonzeroSeen.push(d) }),
      /claude crashed mid-stream/,
    );
    assert.deepEqual(nonzeroSeen, ['截断']);
    assert.equal(fs.existsSync(backupMarker), false, 'nonzero mid-stream exit must not failover');

    // 3. Same-chunk deltas A and B: aborting inside A prevents B delivery (Claude stream-json + OpenAI SSE)
    const twoDeltaClaudeBin = writeMockNodeBin(cliDir, 'claude-two-deltas', `
      const lines = [
        JSON.stringify({ type: 'stream_event', event: { delta: { type: 'text_delta', text: 'A' } } }),
        JSON.stringify({ type: 'stream_event', event: { delta: { type: 'text_delta', text: 'B' } } }),
        JSON.stringify({ type: 'result', is_error: false, result: 'AB' }),
      ].join('\\n') + '\\n';
      process.stdout.write(lines);
    `);
    const claudeCtrl = new AbortController();
    const claudeAbortSeen = [];
    await assert.rejects(
      runJournalModel('测试', { autoLogProvider: 'claude', autoLogPath: twoDeltaClaudeBin }, {
        signal: claudeCtrl.signal,
        onDelta: (d) => {
          claudeAbortSeen.push(d);
          if (d === 'A') claudeCtrl.abort();
        },
      }),
      (err) => err?.name === 'AbortError',
    );
    assert.deepEqual(claudeAbortSeen, ['A']);

    const server = http.createServer((_req, res) => {
      res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
      res.writeHead(200);
      res.end(
        `data: ${JSON.stringify({ choices: [{ delta: { content: 'A' } }] })}\n\n`
        + `data: ${JSON.stringify({ choices: [{ delta: { content: 'B' } }] })}\n\n`
        + 'data: [DONE]\n\n',
      );
    });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    try {
      const sseCtrl = new AbortController();
      const sseAbortSeen = [];
      await assert.rejects(
        runOpenAiApi('测试', {
          url: `http://127.0.0.1:${server.address().port}/v1`,
          model: 'm',
          signal: sseCtrl.signal,
          onDelta: (d) => {
            sseAbortSeen.push(d);
            if (d === 'A') sseCtrl.abort();
          },
        }),
        (err) => err?.name === 'AbortError',
      );
      assert.deepEqual(sseAbortSeen, ['A']);
    } finally {
      await new Promise((r) => server.close(r));
    }

    // 4. Aborting while automatic API consent dialog stays pending rejects immediately
    resetJournalFailoverState();
    const consentCtrl = new AbortController();
    setJournalApiConsent(() => new Promise(() => {}));
    try {
      const pending = runJournalModel('测试', {
        autoLogProvider: 'api', autoLogApiConfirm: true, autoLogModel: 'm',
        autoLogApiUrl: 'http://127.0.0.1:9/v1',
      }, { automatic: true, signal: consentCtrl.signal });
      setTimeout(() => consentCtrl.abort(), 20);
      await assert.rejects(pending, (err) => err?.name === 'AbortError');
    } finally {
      setJournalApiConsent(null);
      resetJournalFailoverState();
    }
  });
} finally { fs.rmSync(dir, {recursive:true,force:true}); }
