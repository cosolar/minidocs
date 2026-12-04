import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fsp from 'node:fs/promises';
import { main } from '../src/main.js';
import { captureStream, emptyStdin, ok, parseMultipart, startServer } from './helpers.js';

const CONF = path.join(os.tmpdir(), 'minidocs-cli-test-missing-config.json');
const DETAIL = {
  id: 42,
  slug: 'demo',
  name: '演示库',
  visibility: 'org',
  maintainScope: 'owner_only',
  tags: ['旧标签'],
  description: '旧描述',
  coverUrl: null,
  coverSrc: null
};

function run(argv, { cwd = process.cwd() } = {}) {
  const out = captureStream();
  const err = captureStream();
  return main(argv, {
    stdin: emptyStdin(),
    stdout: out,
    stderr: err,
    env: { MINIDOCS_CONF: CONF },
    cwd
  }).then((code) => ({ code, out: out.text, err: err.text }));
}

function baseArgs(server) {
  return ['--base', server.base, '--token', 'mdt_test', '--org', 'u-admin', '--kb', 'demo'];
}

function routes() {
  const detail = { ...DETAIL };
  return [
    {
      method: 'GET',
      path: '/api/console/u-admin/kbs/demo',
      handler: () => ({ json: ok(detail) })
    },
    {
      method: 'PUT',
      path: '/api/console/u-admin/kbs/demo',
      handler: (call) => ({ json: ok({ ...detail, ...JSON.parse(call.body.toString('utf8')) }) })
    },
    {
      method: 'PUT',
      path: '/api/console/u-admin/kbs/demo/cover',
      handler: (call) => {
        const body = JSON.parse(call.body.toString('utf8'));
        return { json: ok({ coverUrl: body.url }) };
      }
    },
    {
      method: 'POST',
      path: '/api/console/u-admin/kbs/demo/cover',
      handler: (call) => {
        const parsed = parseMultipart(call.body, call.headers['content-type']);
        assert.equal(parsed.files.length, 1);
        assert.equal(parsed.files[0].field, 'file');
        assert.equal(parsed.files[0].name, '封面.png');
        assert.ok(parsed.files[0].content.length > 0);
        return { json: ok({ coverUrl: 'k42-1.png' }) };
      }
    },
    {
      method: 'DELETE',
      path: '/api/console/u-admin/kbs/demo/cover',
      handler: () => ({ json: ok(null) })
    },
    {
      method: 'PUT',
      path: '/api/console/u-admin/kbs/demo/maintain',
      handler: (call) => ({ json: ok(JSON.parse(call.body.toString('utf8'))) })
    },
    {
      method: 'GET',
      path: '/api/console/u-admin/members',
      handler: () => ({
        json: ok([
          { userId: 7, username: 'zhangsan', displayName: '张三', role: 'EDITOR' },
          { userId: 8, username: 'lisi', displayName: '李四', role: 'VIEWER' }
        ])
      })
    },
    {
      method: 'GET',
      path: '/api/console/u-admin/kbs/demo/members',
      handler: () => ({
        json: ok([
          { userId: 7, username: 'zhangsan', displayName: '张三', role: 'EDITOR', orgMember: true }
        ])
      })
    },
    {
      method: 'PUT',
      path: '/api/console/u-admin/kbs/demo/members',
      handler: (call) => {
        const body = JSON.parse(call.body.toString('utf8'));
        return { json: ok({ userId: body.userId, role: body.role }) };
      }
    }
  ];
}

test('kb update 只发送给出的字段，清空用空串与空数组表达', async () => {
  const server = await startServer(routes());
  try {
    const result = await run([
      'kb',
      'update',
      ...baseArgs(server),
      '--name',
      '新名字',
      '--clear-description',
      '--tags',
      '指南,入门',
      '--visibility',
      'private'
    ]);
    assert.equal(result.code, 0, result.err);
    const body = JSON.parse(server.last('PUT', '/api/console/u-admin/kbs/demo').body.toString('utf8'));
    assert.deepEqual(body, {
      name: '新名字',
      description: '',
      tags: ['指南', '入门'],
      visibility: 'private'
    });
    assert.match(result.out, /已更新 demo/);
  } finally {
    await server.close();
  }
});

test('kb update 没给任何属性时按参数错误退出，不发请求', async () => {
  const server = await startServer(routes());
  try {
    const result = await run(['kb', 'update', ...baseArgs(server)]);
    assert.equal(result.code, 2);
    assert.equal(server.find('PUT', '/api/console/u-admin/kbs/demo').length, 0);
  } finally {
    await server.close();
  }
});

test('kb update --dry-run 只读详情，不写库', async () => {
  const server = await startServer(routes());
  try {
    const result = await run(['kb', 'update', ...baseArgs(server), '--description', '新描述', '--dry-run']);
    assert.equal(result.code, 0, result.err);
    assert.equal(server.find('PUT', '/api/console/u-admin/kbs/demo').length, 0);
    assert.match(result.out, /本次未执行/);
  } finally {
    await server.close();
  }
});

test('kb cover set 外链走 PUT /cover', async () => {
  const server = await startServer(routes());
  try {
    const result = await run([
      'kb',
      'cover',
      'set',
      'https://example.com/a.png',
      ...baseArgs(server)
    ]);
    assert.equal(result.code, 0, result.err);
    const body = JSON.parse(server.last('PUT', '/api/console/u-admin/kbs/demo/cover').body.toString('utf8'));
    assert.deepEqual(body, { url: 'https://example.com/a.png' });
    assert.match(result.out, /封面已设为 https:\/\/example.com\/a.png/);
  } finally {
    await server.close();
  }
});

test('kb cover set 非 http(s) 外链明确拒绝，不当成本地文件', async () => {
  const server = await startServer(routes());
  try {
    const result = await run(['kb', 'cover', 'set', 'ftp://example.com/a.png', ...baseArgs(server)]);
    assert.equal(result.code, 2);
    assert.match(result.err, /只支持 http\/https/);
    assert.equal(server.find('PUT', '/api/console/u-admin/kbs/demo/cover').length, 0);
    assert.equal(server.find('POST', '/api/console/u-admin/kbs/demo/cover').length, 0);
  } finally {
    await server.close();
  }
});

test('kb cover set 本地图片走 multipart 上传', async () => {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'minidocs-cover-'));
  const file = path.join(dir, '封面.png');
  await fsp.writeFile(file, Buffer.from('89504e470d0a1a0a', 'hex'));
  const server = await startServer(routes());
  try {
    const result = await run(['kb', 'cover', 'set', file, ...baseArgs(server)]);
    assert.equal(result.code, 0, result.err);
    assert.equal(server.find('POST', '/api/console/u-admin/kbs/demo/cover').length, 1);
    assert.match(result.out, /k42-1.png/);
  } finally {
    await server.close();
    await fsp.rm(dir, { recursive: true, force: true });
  }
});

test('kb cover clear 删除封面', async () => {
  const server = await startServer(routes());
  try {
    const result = await run(['kb', 'cover', 'clear', ...baseArgs(server)]);
    assert.equal(result.code, 0, result.err);
    assert.equal(server.find('DELETE', '/api/console/u-admin/kbs/demo/cover').length, 1);
  } finally {
    await server.close();
  }
});

test('kb maintain 校验档位并写入', async () => {
  const server = await startServer(routes());
  try {
    const bad = await run(['kb', 'maintain', 'everyone', ...baseArgs(server)]);
    assert.equal(bad.code, 2);

    const result = await run(['kb', 'maintain', 'members', ...baseArgs(server)]);
    assert.equal(result.code, 0, result.err);
    const body = JSON.parse(server.last('PUT', '/api/console/u-admin/kbs/demo/maintain').body.toString('utf8'));
    assert.deepEqual(body, { maintainScope: 'members' });
  } finally {
    await server.close();
  }
});

test('kb member add 把用户名解析成 userId，角色转大写', async () => {
  const server = await startServer(routes());
  try {
    const result = await run([
      'kb',
      'member',
      'add',
      '张三',
      '--role',
      'editor',
      ...baseArgs(server)
    ]);
    assert.equal(result.code, 0, result.err);
    const body = JSON.parse(server.last('PUT', '/api/console/u-admin/kbs/demo/members').body.toString('utf8'));
    assert.deepEqual(body, { userId: 7, role: 'EDITOR' });
  } finally {
    await server.close();
  }
});

test('kb member remove 用 role=null 表达撤销', async () => {
  const server = await startServer(routes());
  try {
    const result = await run(['kb', 'member', 'remove', '7', ...baseArgs(server)]);
    assert.equal(result.code, 0, result.err);
    const body = JSON.parse(server.last('PUT', '/api/console/u-admin/kbs/demo/members').body.toString('utf8'));
    assert.deepEqual(body, { userId: 7, role: null });
  } finally {
    await server.close();
  }
});

test('kb member list 输出名单表头', async () => {
  const server = await startServer(routes());
  try {
    const result = await run(['kb', 'member', 'list', ...baseArgs(server)]);
    assert.equal(result.code, 0, result.err);
    assert.match(result.out, /USERNAME/);
    assert.match(result.out, /zhangsan/);
  } finally {
    await server.close();
  }
});
