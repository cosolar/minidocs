import test from 'node:test';
import assert from 'node:assert/strict';
import { ApiClient } from '../src/http.js';
import { CliError, EXIT } from '../src/errors.js';
import { fail, ok, startServer } from './helpers.js';

test('业务码 0 时只返回 data', async () => {
  const server = await startServer([{ method: 'GET', path: '/api/me', handler: () => ({ json: ok({ id: 1 }) }) }]);
  try {
    const client = new ApiClient({ base: server.base, token: 'mdt_test' });
    const data = await client.request('GET', '/api/me');
    assert.deepEqual(data, { id: 1 });
    assert.equal(server.calls[0].headers.authorization, 'Bearer mdt_test');
  } finally {
    await server.close();
  }
});

test('40100 映射成认证失败，并带出提示', async () => {
  const server = await startServer([
    { method: 'GET', path: '/api/me', handler: () => fail(40100, '访问令牌无效', 401) }
  ]);
  try {
    const client = new ApiClient({ base: server.base, token: 'mdt_bad' });
    await assert.rejects(
      () => client.request('GET', '/api/me'),
      (error) => {
        assert.ok(error instanceof CliError);
        assert.equal(error.exitCode, EXIT.AUTH);
        assert.equal(error.apiCode, 40100);
        assert.match(error.hint, /login/);
        return true;
      }
    );
  } finally {
    await server.close();
  }
});

test('429 / 5xx 会重试，4xx 不会', async () => {
  let attempts = 0;
  const server = await startServer([
    {
      method: 'GET',
      path: '/api/flaky',
      handler: () => {
        attempts++;
        if (attempts < 3) return { status: 503, json: { code: 50000, message: 'busy' } };
        return { json: ok({ attempts }) };
      }
    },
    { method: 'GET', path: '/api/bad', handler: () => fail(40000, '参数不合法', 400) }
  ]);
  try {
    const client = new ApiClient({ base: server.base, token: 'mdt_test', retries: 2, backoffMs: [1, 1] });
    const data = await client.request('GET', '/api/flaky');
    assert.equal(data.attempts, 3);

    const before = server.calls.length;
    await assert.rejects(() => client.request('GET', '/api/bad'), /参数不合法/);
    assert.equal(server.calls.length, before + 1);
  } finally {
    await server.close();
  }
});

test('地址少 context-path 时返回 HTML，给出可读提示', async () => {
  const server = await startServer([
    { method: 'GET', path: '/api/me', handler: () => ({ status: 200, raw: '<!doctype html><html></html>' }) }
  ]);
  try {
    const client = new ApiClient({ base: server.base, token: 'mdt_test' });
    await assert.rejects(
      () => client.request('GET', '/api/me'),
      (error) => {
        assert.equal(error.exitCode, EXIT.NETWORK);
        assert.match(error.hint, /context-path/);
        return true;
      }
    );
  } finally {
    await server.close();
  }
});

test('连接失败映射成网络错误', async () => {
  const client = new ApiClient({ base: 'http://127.0.0.1:1', token: 'mdt_test', timeoutMs: 1000 });
  await assert.rejects(
    () => client.request('GET', '/api/me'),
    (error) => {
      assert.equal(error.exitCode, EXIT.NETWORK);
      return true;
    }
  );
});
