import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { main } from '../src/main.js';
import { captureStream, emptyStdin, ok, startServer } from './helpers.js';

function run(argv, env) {
  const out = captureStream();
  const err = captureStream();
  return main(argv, { stdin: emptyStdin(), stdout: out, stderr: err, env }).then((code) => ({
    code,
    out: out.text,
    err: err.text
  }));
}

function meRoute() {
  return {
    method: 'GET',
    path: '/api/me',
    handler: () => ({
      json: ok({
        user: { id: 1, username: 'admin', displayName: '管理员' },
        tenants: [
          { slug: 'u-admin', name: '个人组织', role: 'OWNER' },
          { slug: 'team-a', name: '团队 A', role: 'EDITOR' }
        ],
        lastTenantSlug: 'team-a'
      })
    })
  };
}

test('login 校验令牌后保存地址、令牌与默认组织', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'minidocs-login-'));
  const conf = path.join(dir, 'config.json');
  const server = await startServer([meRoute()]);
  try {
    const result = await run(
      ['login', '--base', server.base + '/', '--token', 'mdt_test_token', '--json'],
      { MINIDOCS_CONF: conf }
    );
    assert.equal(result.code, 0, result.err);

    const saved = JSON.parse(await fs.readFile(conf, 'utf8'));
    assert.equal(saved.base, server.base);
    assert.equal(saved.token, 'mdt_test_token');
    assert.equal(saved.org, 'team-a', '应优先用上次所在组织');

    const payload = JSON.parse(result.out);
    assert.equal(payload.data.verified, true);
    assert.equal(payload.data.org, 'team-a');
    assert.ok(!result.out.includes('mdt_test_token'), '输出里不能出现完整令牌');

    const who = await run(['whoami', '--json'], { MINIDOCS_CONF: conf });
    assert.equal(who.code, 0, who.err);
    assert.equal(JSON.parse(who.out).data.org, 'team-a');
  } finally {
    await server.close();
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('login 指定的组织不是成员时失败，且不写配置', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'minidocs-login-'));
  const conf = path.join(dir, 'config.json');
  const server = await startServer([meRoute()]);
  try {
    const result = await run(
      ['login', '--base', server.base, '--token', 'mdt_test_token', '--org', 'nope', '--json'],
      { MINIDOCS_CONF: conf }
    );
    assert.equal(result.code, 5);
    assert.match(result.out, /不是 nope 的成员/);
    await assert.rejects(() => fs.access(conf), '失败时不应留下配置文件');
  } finally {
    await server.close();
    await fs.rm(dir, { recursive: true, force: true });
  }
});
