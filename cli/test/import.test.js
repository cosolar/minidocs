import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { main } from '../src/main.js';
import { captureStream, emptyStdin, ok, parseMultipart, startServer } from './helpers.js';

const CONF = path.join(os.tmpdir(), 'minidocs-cli-test-missing-config.json');

function run(argv, { cwd, env = {} } = {}) {
  const out = captureStream();
  const err = captureStream();
  return main(argv, { stdin: emptyStdin(), stdout: out, stderr: err, env: { ...env, MINIDOCS_CONF: CONF }, cwd }).then(
    (code) => ({ code, out: out.text, err: err.text })
  );
}

function baseArgs(server) {
  return ['--base', server.base, '--token', 'mdt_test', '--org', 'u-admin', '--kb', 'demo'];
}

async function makeSource() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'minidocs-import-'));
  const source = path.join(root, '资料');
  await fs.mkdir(path.join(source, 'sub'), { recursive: true });
  await fs.mkdir(path.join(source, '.git'), { recursive: true });
  await fs.writeFile(path.join(source, 'a.md'), '# a');
  await fs.writeFile(path.join(source, 'b.md'), '# b');
  await fs.writeFile(path.join(source, 'sub', 'c.md'), '# c');
  await fs.writeFile(path.join(source, '图.png'), 'png');
  await fs.writeFile(path.join(source, 'notes.txt'), 'x');
  await fs.writeFile(path.join(source, '.git', 'config'), 'x');
  return { root, source };
}

function importRoute(behaviour = {}) {
  return {
    method: 'POST',
    path: '/api/console/u-admin/kbs/demo/import',
    handler: (call) => {
      const parsed = parseMultipart(call.body, call.headers['content-type']);
      const count = parsed.files.length;
      if (behaviour.failAll) {
        return {
          json: ok({ imported: 0, skipped: 0, failed: count, messages: behaviour.messages ?? ['导入失败：x.md - 测试失败'] })
        };
      }
      return { json: ok({ imported: count, skipped: 0, failed: 0, messages: [] }) };
    }
  };
}

test('--target 没有值时直接报参数错误，不静默导到根目录', async () => {
  const result = await run(['import', './资料', '--target']);
  assert.equal(result.code, 2);
  assert.match(result.err, /--target 需要一个值/);
});

test('目录导入保留最外层目录，paths 与 files 同序', async () => {
  const { root, source } = await makeSource();
  const server = await startServer([importRoute()]);
  try {
    const result = await run(
      ['import', './资料', '--target', '迁移', '--batch-size', '2', '--json', ...baseArgs(server)],
      { cwd: root }
    );
    assert.equal(result.code, 0, result.err);

    assert.equal(server.calls.length, 2, '4 个可导入文件，每批 2 个应分两批');

    let allPaths = [];
    for (const call of server.calls) {
      const parsed = parseMultipart(call.body, call.headers['content-type']);
      assert.equal(parsed.fields.targetDir[0], '迁移');
      const paths = JSON.parse(parsed.fields.paths[0]);
      assert.equal(paths.length, parsed.files.length, 'paths 必须和 files 一一对应');
      for (const item of paths) assert.ok(item.startsWith('资料/'), `应保留外层目录：${item}`);
      for (let i = 0; i < parsed.files.length; i++) {
        assert.equal(paths[i].split('/').pop(), parsed.files[i].name, '第 ' + i + ' 个文件名要对上');
      }
      allPaths = allPaths.concat(paths);
    }
    allPaths.sort();
    assert.deepEqual(allPaths, ['资料/a.md', '资料/b.md', '资料/sub/c.md', '资料/图.png']);

    const payload = JSON.parse(result.out);
    assert.equal(payload.data.totals.imported, 4);
    assert.ok(payload.data.clientSkipped.some((item) => item.path === '资料/notes.txt'));
    assert.ok(payload.data.clientSkipped.some((item) => item.path.startsWith('资料/.git')));
    assert.equal(payload.data.totals.clientFailed, 0);
  } finally {
    await server.close();
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('--flatten 把目录内容直接铺进目标目录', async () => {
  const { root } = await makeSource();
  const server = await startServer([importRoute()]);
  try {
    const result = await run(
      ['import', './资料', '--target', '迁移', '--flatten', '--json', ...baseArgs(server)],
      { cwd: root }
    );
    assert.equal(result.code, 0, result.err);
    const parsed = parseMultipart(server.calls[0].body, server.calls[0].headers['content-type']);
    const paths = JSON.parse(parsed.fields.paths[0]);
    assert.ok(paths.every((item) => !item.startsWith('资料/')));
    assert.ok(paths.includes('sub/c.md'));
  } finally {
    await server.close();
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('--batch-size 控制单批条目数', async () => {
  const { root } = await makeSource();
  const server = await startServer([importRoute()]);
  try {
    const result = await run(
      ['import', './资料', '--batch-size', '3', '--json', ...baseArgs(server)],
      { cwd: root }
    );
    assert.equal(result.code, 0, result.err);
    assert.equal(server.calls.length, 2);
    const sizes = server.calls.map(
      (call) => parseMultipart(call.body, call.headers['content-type']).files.length
    );
    assert.deepEqual(sizes, [3, 1]);
  } finally {
    await server.close();
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('--dry-run 不发导入请求', async () => {
  const { root } = await makeSource();
  const server = await startServer([importRoute()]);
  try {
    const result = await run(
      ['import', './资料', '--target', '迁移', '--dry-run', '--json', ...baseArgs(server)],
      { cwd: root }
    );
    assert.equal(result.code, 0, result.err);
    assert.equal(server.calls.length, 0);
    const payload = JSON.parse(result.out);
    assert.equal(payload.data.dryRun, true);
    assert.equal(payload.data.totals.files, 4);
  } finally {
    await server.close();
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('服务端有失败时退出码 10，并保留失败清单', async () => {
  const { root } = await makeSource();
  const server = await startServer([importRoute({ failAll: true, messages: ['导入失败：a.md - 演示失败'] })]);
  try {
    const result = await run(['import', './资料', '--json', ...baseArgs(server)], { cwd: root });
    assert.equal(result.code, 10);
    const payload = JSON.parse(result.out);
    assert.equal(payload.data.totals.failed, 4);
    assert.ok(payload.data.messages.some((message) => message.includes('演示失败')));
  } finally {
    await server.close();
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('层级超过上限在本地拦下，不浪费请求', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'minidocs-deep-'));
  const deep = path.join(root, '资料', 'a', 'b', 'c', 'd', 'e', 'f');
  await fs.mkdir(deep, { recursive: true });
  await fs.writeFile(path.join(deep, 'g.md'), '# deep');
  const server = await startServer([importRoute()]);
  try {
    const result = await run(['import', './资料', '--json', ...baseArgs(server)], { cwd: root });
    assert.equal(result.code, 10);
    assert.equal(server.calls.length, 0);
    const payload = JSON.parse(result.out);
    assert.equal(payload.data.totals.clientFailed, 1);
    assert.match(payload.data.clientFailed[0].reason, /超过上限/);
  } finally {
    await server.close();
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('直接上传 zip 时不带 paths', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'minidocs-zip-'));
  await fs.writeFile(path.join(root, 'pack.zip'), 'PK');
  const server = await startServer([importRoute()]);
  try {
    const result = await run(['import', './pack.zip', '--target', '迁移', ...baseArgs(server)], { cwd: root });
    assert.equal(result.code, 0, result.err);
    const parsed = parseMultipart(server.calls[0].body, server.calls[0].headers['content-type']);
    assert.equal(parsed.fields.paths, undefined);
    assert.equal(parsed.fields.targetDir[0], '迁移');
  } finally {
    await server.close();
    await fs.rm(root, { recursive: true, force: true });
  }
});
