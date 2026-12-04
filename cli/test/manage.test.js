import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { main } from '../src/main.js';
import { captureStream, emptyStdin, fail, ok, startServer } from './helpers.js';

const CONF = path.join(os.tmpdir(), 'minidocs-cli-test-missing-config.json');

function run(argv) {
  const out = captureStream();
  const err = captureStream();
  return main(argv, {
    stdin: emptyStdin(),
    stdout: out,
    stderr: err,
    env: { MINIDOCS_CONF: CONF },
    cwd: process.cwd()
  }).then((code) => ({ code, out: out.text, err: err.text }));
}

function baseArgs(server) {
  return ['--base', server.base, '--token', 'mdt_test', '--org', 'u-admin', '--kb', 'demo'];
}

const TREE = [
  { name: '指南', type: 'dir', children: [{ name: '入门.md', type: 'doc' }] }
];

function routes() {
  return [
    {
      method: 'POST',
      path: '/api/console/u-admin/kbs/demo/doc/batch-delete',
      handler: (call) => {
        const body = JSON.parse(call.body.toString('utf8'));
        return { json: ok(body.paths.length) };
      }
    },
    { method: 'DELETE', path: '/api/console/u-admin/kbs/demo/doc', handler: () => ({ json: ok(null) }) },
    {
      method: 'POST',
      path: '/api/console/u-admin/kbs/demo/dir',
      handler: (call) => {
        const body = JSON.parse(call.body.toString('utf8'));
        if (body.path === '已有') return fail(40901, '目录已存在', 409);
        return { json: ok({ path: body.path, name: body.path }) };
      }
    },
    {
      method: 'GET',
      path: '/api/console/u-admin/kbs/demo/tree',
      handler: () => ({ json: ok(TREE) })
    },
    {
      method: 'POST',
      path: '/api/console/u-admin/kbs/demo/tree/refresh',
      handler: () => ({ json: ok(TREE) })
    },
    {
      method: 'GET',
      path: '/api/console/u-admin/kbs/demo/lock',
      handler: () => ({
        json: ok({
          path: '指南/入门.md',
          locked: true,
          holder: 'zhangsan',
          nickname: '张三',
          mine: false,
          expiresAt: '2026-12-04T10:00:00'
        })
      })
    },
    { method: 'DELETE', path: '/api/console/u-admin/kbs/demo/lock', handler: () => ({ json: ok(null) }) },
    {
      method: 'GET',
      path: '/api/console/u-admin/kbs/demo',
      handler: () => ({ json: ok({ id: 42, slug: 'demo', name: '演示库' }) })
    },
    {
      method: 'GET',
      path: '/api/search',
      handler: () => ({
        json: ok({
          list: [
            {
              kbId: '42',
              kbName: '演示库',
              path: '指南/安装.md',
              title: '安装',
              snippet: '从头安装 MiniDocs'
            }
          ],
          total: 1,
          page: 1,
          size: 20
        })
      })
    },
    {
      method: 'GET',
      path: '/api/console/u-admin/members',
      handler: () => ({
        json: ok([{ userId: 7, username: 'zhangsan', displayName: '张三', role: 'EDITOR' }])
      })
    }
  ];
}

test('doc rm 多路径走批量删除接口', async () => {
  const server = await startServer(routes());
  try {
    const result = await run(['doc', 'rm', 'a.md', 'b.md', ...baseArgs(server), '--yes']);
    assert.equal(result.code, 0, result.err);
    const body = JSON.parse(
      server.last('POST', '/api/console/u-admin/kbs/demo/doc/batch-delete').body.toString('utf8')
    );
    assert.deepEqual(body, { paths: ['a.md', 'b.md'] });
    assert.equal(server.find('DELETE', '/api/console/u-admin/kbs/demo/doc').length, 0);
    assert.match(result.out, /已删除 2 项/);
  } finally {
    await server.close();
  }
});

test('doc rm 单路径仍用单项接口', async () => {
  const server = await startServer(routes());
  try {
    const result = await run(['doc', 'rm', 'a.md', ...baseArgs(server), '--yes']);
    assert.equal(result.code, 0, result.err);
    assert.equal(server.find('DELETE', '/api/console/u-admin/kbs/demo/doc').length, 1);
    assert.equal(server.find('POST', '/api/console/u-admin/kbs/demo/doc/batch-delete').length, 0);
  } finally {
    await server.close();
  }
});

test('doc mkdir 已存在视作成功，继续处理后面的目录', async () => {
  const server = await startServer(routes());
  try {
    const result = await run(['doc', 'mkdir', '已有', '指南/入门', ...baseArgs(server)]);
    assert.equal(result.code, 0, result.err);
    assert.match(result.out, /已创建：指南\/入门/);
    assert.match(result.out, /已存在，跳过：已有/);
  } finally {
    await server.close();
  }
});

test('tree --refresh 先重建缓存再取树', async () => {
  const server = await startServer(routes());
  try {
    const result = await run(['tree', ...baseArgs(server), '--refresh']);
    assert.equal(result.code, 0, result.err);
    assert.equal(server.find('POST', '/api/console/u-admin/kbs/demo/tree/refresh').length, 1);
    assert.equal(server.find('GET', '/api/console/u-admin/kbs/demo/tree').length, 0);
    assert.match(result.out, /指南\//);
  } finally {
    await server.close();
  }
});

test('doc lock 显示持有者，doc unlock 释放', async () => {
  const server = await startServer(routes());
  try {
    const state = await run(['doc', 'lock', '指南/入门.md', ...baseArgs(server)]);
    assert.equal(state.code, 0, state.err);
    assert.match(state.out, /张三/);
    assert.match(state.out, /自动过期/);

    const unlocked = await run(['doc', 'unlock', '指南/入门.md', ...baseArgs(server)]);
    assert.equal(unlocked.code, 0, unlocked.err);
    assert.equal(server.find('DELETE', '/api/console/u-admin/kbs/demo/lock').length, 1);
  } finally {
    await server.close();
  }
});

test('doc unlock 没有锁时只提示，不发 DELETE', async () => {
  const list = routes().filter(
    (route) => !(route.method === 'GET' && route.path.endsWith('/lock'))
  );
  list.push({
    method: 'GET',
    path: '/api/console/u-admin/kbs/demo/lock',
    handler: () => ({ json: ok({ path: '指南/入门.md', locked: false }) })
  });
  const server = await startServer(list);
  try {
    const result = await run(['doc', 'unlock', '指南/入门.md', ...baseArgs(server)]);
    assert.equal(result.code, 0, result.err);
    assert.match(result.out, /没有编辑锁/);
    assert.equal(server.find('DELETE', '/api/console/u-admin/kbs/demo/lock').length, 0);
  } finally {
    await server.close();
  }
});

test('search --kb 先换 kbId，再把关键词与分页传给 /api/search', async () => {
  const server = await startServer(routes());
  try {
    const result = await run(['search', '安装', ...baseArgs(server), '--size', '10']);
    assert.equal(result.code, 0, result.err);
    const call = server.last('GET', '/api/search');
    assert.equal(call.query.q, '安装');
    assert.equal(call.query.kbId, '42');
    assert.equal(call.query.size, '10');
    assert.match(result.out, /指南\/安装.md/);
    assert.match(result.out, /共 1 条/);
  } finally {
    await server.close();
  }
});

test('org members 输出 ID 与用户名', async () => {
  const server = await startServer(routes());
  try {
    const result = await run(['org', 'members', ...baseArgs(server)]);
    assert.equal(result.code, 0, result.err);
    assert.match(result.out, /USERNAME/);
    assert.match(result.out, /zhangsan/);
  } finally {
    await server.close();
  }
});
