import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { main } from '../src/main.js';
import { captureStream, emptyStdin, fail, ok, startServer, textStdin } from './helpers.js';

const CONF = path.join(os.tmpdir(), 'minidocs-cli-test-missing-config.json');

function run(argv, { stdin = emptyStdin(), cwd = process.cwd(), env = {} } = {}) {
  const out = captureStream();
  const err = captureStream();
  return main(argv, { stdin, stdout: out, stderr: err, env: { ...env, MINIDOCS_CONF: CONF }, cwd }).then(
    (code) => ({ code, out: out.text, err: err.text })
  );
}

function baseArgs(server) {
  return ['--base', server.base, '--token', 'mdt_test', '--org', 'u-admin', '--kb', 'demo'];
}

function docRoutes({ content = '# 旧内容', putStatus = 200 } = {}) {
  const meta = () => ({ size: Buffer.byteLength(content, 'utf8'), modifiedAt: '2026-12-04T08:28:49.8503962' });
  return [
    {
      method: 'GET',
      path: '/api/console/u-admin/kbs/demo/doc',
      handler: (call, url) => {
        if (url.searchParams.get('path') === '新建/不存在.md') return fail(40400, '文件不存在', 404);
        return { json: ok({ path: '指南/入门.md', name: '入门.md', title: '入门', content, ...meta() }) };
      }
    },
    {
      method: 'POST',
      path: '/api/console/u-admin/kbs/demo/lock',
      handler: () => ({ json: ok({ path: '指南/入门.md', locked: true, mine: true, ttlSeconds: 60 }) })
    },
    { method: 'DELETE', path: '/api/console/u-admin/kbs/demo/lock', handler: () => ({ json: ok(null) }) },
    {
      method: 'PUT',
      path: '/api/console/u-admin/kbs/demo/doc',
      handler: (call) => {
        if (putStatus !== 200) return fail(41200, '内容已被其他人修改', 412);
        const body = JSON.parse(call.body.toString('utf8'));
        return {
          json: ok({ path: body.path, name: '入门.md', size: Buffer.byteLength(body.content), modifiedAt: '2026-12-04T09:00:00' })
        };
      }
    },
    {
      method: 'POST',
      path: '/api/console/u-admin/kbs/demo/doc',
      handler: (call) => {
        const body = JSON.parse(call.body.toString('utf8'));
        return { json: ok({ path: body.path, name: '入门.md' }) };
      }
    },
    { method: 'DELETE', path: '/api/console/u-admin/kbs/demo/doc', handler: () => ({ json: ok(null) }) },
    {
      method: 'POST',
      path: '/api/console/u-admin/kbs/demo/doc/move',
      handler: (call) => {
        const body = JSON.parse(call.body.toString('utf8'));
        return { json: ok({ path: `${body.targetDir}/入门.md`, name: '入门.md' }) };
      }
    },
    {
      method: 'POST',
      path: '/api/console/u-admin/kbs/demo/doc/rename',
      handler: (call) => {
        const body = JSON.parse(call.body.toString('utf8'));
        return { json: ok({ path: `指南/${body.name}`, name: body.name }) };
      }
    },
    {
      method: 'GET',
      path: '/api/console/u-admin/kbs/demo/tree',
      handler: () => ({
        json: ok([
          {
            name: '指南',
            path: '指南',
            type: 'dir',
            children: [
              { name: '入门.md', path: '指南/入门.md', type: 'doc', size: 12 },
              { name: '图.png', path: '指南/图.png', type: 'image', size: 100 }
            ]
          }
        ])
      })
    }
  ];
}

test('doc get 把原文原样写到 stdout', async () => {
  const server = await startServer(docRoutes());
  try {
    const result = await run(['doc', 'get', '指南/入门.md', ...baseArgs(server)]);
    assert.equal(result.code, 0);
    assert.equal(result.out, '# 旧内容');
    assert.equal(server.calls[0].query.path, '指南/入门.md');
  } finally {
    await server.close();
  }
});

test('doc put 走「加锁 → 读基线 → 保存 → 解锁」', async () => {
  const server = await startServer(docRoutes());
  try {
    const result = await run(['doc', 'put', '指南/入门.md', '--content', '# 新内容', ...baseArgs(server), '--json']);
    assert.equal(result.code, 0, result.err);

    const sequence = server.calls.map((call) => `${call.method} ${call.path.split('/demo/')[1]}`);
    assert.deepEqual(sequence, [
      'GET doc',
      'POST lock',
      'GET doc',
      'PUT doc',
      'DELETE lock'
    ]);

    const put = server.last('PUT', '/api/console/u-admin/kbs/demo/doc');
    const body = JSON.parse(put.body.toString('utf8'));
    assert.equal(body.content, '# 新内容');
    assert.equal(body.baseSize, Buffer.byteLength('# 旧内容', 'utf8'));
    assert.equal(body.baseMtime, '2026-12-04T08:28:49.8503962');

    const payload = JSON.parse(result.out);
    assert.equal(payload.ok, true);
    assert.equal(payload.data.path, '指南/入门.md');
  } finally {
    await server.close();
  }
});

test('内容没变时跳过写入，也不占锁', async () => {
  const server = await startServer(docRoutes({ content: '# 一样' }));
  try {
    const result = await run(['doc', 'put', '指南/入门.md', '--content', '# 一样', ...baseArgs(server), '--json']);
    assert.equal(result.code, 0, result.err);
    assert.equal(JSON.parse(result.out).data.changed, false);
    assert.equal(server.find('POST', '/api/console/u-admin/kbs/demo/lock').length, 0);
    assert.equal(server.find('PUT', '/api/console/u-admin/kbs/demo/doc').length, 0);
  } finally {
    await server.close();
  }
});

test('基线过期返回 7，并且仍然释放锁', async () => {
  const server = await startServer(docRoutes({ putStatus: 412 }));
  try {
    const result = await run(['doc', 'put', '指南/入门.md', '--content', '# 新', ...baseArgs(server)]);
    assert.equal(result.code, 7);
    assert.match(result.err, /已被其他人修改/);
    assert.equal(server.find('DELETE', '/api/console/u-admin/kbs/demo/lock').length, 1);
  } finally {
    await server.close();
  }
});

test('--create 遇到不存在的文档走新建接口', async () => {
  const server = await startServer(docRoutes());
  try {
    const result = await run([
      'doc', 'put', '新建/不存在.md', '--content', '# 新篇', '--create', ...baseArgs(server), '--json'
    ]);
    assert.equal(result.code, 0, result.err);
    const created = server.last('POST', '/api/console/u-admin/kbs/demo/doc');
    assert.ok(created);
    const body = JSON.parse(created.body.toString('utf8'));
    assert.equal(body.path, '新建/不存在.md');
    assert.equal(body.content, '# 新篇');
    assert.equal(server.find('POST', '/api/console/u-admin/kbs/demo/lock').length, 0);
  } finally {
    await server.close();
  }
});

test('doc new --dry-run 不发创建请求', async () => {
  const server = await startServer(docRoutes());
  try {
    const result = await run(['doc', 'new', '新建/草稿.md', '--content', '# 草稿', '--dry-run', ...baseArgs(server), '--json']);
    assert.equal(result.code, 0, result.err);
    assert.equal(JSON.parse(result.out).data.wouldCreate, true);
    assert.equal(server.find('POST', '/api/console/u-admin/kbs/demo/doc').length, 0);
  } finally {
    await server.close();
  }
});

test('--stdin 从管道读正文', async () => {  const server = await startServer(docRoutes());
  try {
    const result = await run(['doc', 'put', '指南/入门.md', '--stdin', ...baseArgs(server)], {
      stdin: textStdin('# 管道内容')
    });
    assert.equal(result.code, 0, result.err);
    const body = JSON.parse(server.last('PUT', '/api/console/u-admin/kbs/demo/doc').body.toString('utf8'));
    assert.equal(body.content, '# 管道内容');
  } finally {
    await server.close();
  }
});

test('删除在非交互环境必须显式 --yes', async () => {
  const server = await startServer(docRoutes());
  try {
    const blocked = await run(['doc', 'rm', '指南/入门.md', ...baseArgs(server)]);
    assert.equal(blocked.code, 2);
    assert.match(blocked.err, /--yes/);
    assert.equal(server.find('DELETE', '/api/console/u-admin/kbs/demo/doc').length, 0);

    const allowed = await run(['doc', 'rm', '指南/入门.md', '--yes', ...baseArgs(server)]);
    assert.equal(allowed.code, 0, allowed.err);
    assert.equal(server.last('DELETE', '/api/console/u-admin/kbs/demo/doc').query.path, '指南/入门.md');
  } finally {
    await server.close();
  }
});

test('移动与重命名', async () => {
  const server = await startServer(docRoutes());
  try {
    const moved = await run(['doc', 'mv', '指南/入门.md', '--to', '归档', ...baseArgs(server)]);
    assert.equal(moved.code, 0, moved.err);
    assert.equal(
      JSON.parse(server.last('POST', '/api/console/u-admin/kbs/demo/doc/move').body.toString('utf8')).targetDir,
      '归档'
    );

    const renamed = await run(['doc', 'rename', '归档/入门.md', '--name', '新名字', ...baseArgs(server)]);
    assert.equal(renamed.code, 0, renamed.err);
    assert.equal(
      JSON.parse(server.last('POST', '/api/console/u-admin/kbs/demo/doc/rename').body.toString('utf8')).name,
      '新名字'
    );
  } finally {
    await server.close();
  }
});

test('tree 人类可读输出带目录斜杠与统计', async () => {
  const server = await startServer(docRoutes());
  try {
    const result = await run(['tree', ...baseArgs(server)]);
    assert.equal(result.code, 0, result.err);
    assert.match(result.out, /指南\//);
    assert.match(result.out, /入门\.md/);
    assert.match(result.out, /目录 1 个，文档 1 篇，图片 1 张/);
  } finally {
    await server.close();
  }
});
