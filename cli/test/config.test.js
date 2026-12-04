import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { defaultConfigPath, maskToken, normalizeBase, normalizeToken, resolveSettings, saveConfig } from '../src/config.js';

async function tempDir() {
  return fs.mkdtemp(path.join(os.tmpdir(), 'minidocs-conf-'));
}

test('地址归一：去尾斜杠，误贴 /api 会被修掉', () => {
  assert.equal(normalizeBase('https://docs.example.com/'), 'https://docs.example.com');
  assert.equal(normalizeBase('http://localhost:9098/minidocs/'), 'http://localhost:9098/minidocs');
  assert.equal(normalizeBase('https://docs.example.com/minidocs/api/v1'), 'https://docs.example.com/minidocs');
  assert.throws(() => normalizeBase('docs.example.com'), /http/);
});

test('令牌归一与掩码', () => {
  assert.equal(normalizeToken('Bearer mdt_abc'), 'mdt_abc');
  assert.equal(maskToken('mdt_abcdefghijklmnop'), 'mdt_abcdefgh…');
});

test('配置路径：Windows 走 APPDATA，其它走 XDG', () => {
  const win = defaultConfigPath({ APPDATA: 'C:\\Users\\x\\AppData\\Roaming' }, 'win32');
  assert.equal(win, path.join('C:\\Users\\x\\AppData\\Roaming', 'minidocs', 'config.json'));
  const linux = defaultConfigPath({ XDG_CONFIG_HOME: '/home/x/.config' }, 'linux');
  assert.equal(linux, path.join('/home/x/.config', 'minidocs', 'config.json'));
});

test('优先级：命令行 > 环境变量 > 配置文件', async () => {
  const dir = await tempDir();
  const file = path.join(dir, 'config.json');
  try {
    await saveConfig({ base: 'https://file.example.com', token: 'mdt_file', org: 'u-file' }, { configPath: file });

    const fromFile = resolveSettings({ env: { MINIDOCS_CONF: file }, configPath: file });
    assert.equal(fromFile.base, 'https://file.example.com');
    assert.equal(fromFile.org, 'u-file');

    const fromEnv = resolveSettings({
      env: { MINIDOCS_CONF: file, MINIDOCS_BASE: 'https://env.example.com', MINIDOCS_TOKEN: 'mdt_env' },
      configPath: file
    });
    assert.equal(fromEnv.base, 'https://env.example.com');
    assert.equal(fromEnv.token, 'mdt_env');

    const fromFlag = resolveSettings({
      flags: { base: 'https://flag.example.com', token: 'mdt_flag' },
      env: { MINIDOCS_BASE: 'https://env.example.com' },
      configPath: file
    });
    assert.equal(fromFlag.base, 'https://flag.example.com');
    assert.equal(fromFlag.token, 'mdt_flag');
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('写配置是合并，不是覆盖；null 删除键', async () => {
  const dir = await tempDir();
  const file = path.join(dir, 'config.json');
  try {
    await saveConfig({ base: 'https://a.example.com', token: 'mdt_a', org: 'u-a' }, { configPath: file });
    await saveConfig({ kb: 'demo' }, { configPath: file });
    let data = JSON.parse(await fs.readFile(file, 'utf8'));
    assert.equal(data.base, 'https://a.example.com');
    assert.equal(data.kb, 'demo');

    await saveConfig({ token: null, kb: null }, { configPath: file });
    data = JSON.parse(await fs.readFile(file, 'utf8'));
    assert.equal(data.token, undefined);
    assert.equal(data.kb, undefined);
    assert.equal(data.base, 'https://a.example.com');
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('没有文件时不报错，返回空设置', () => {
  const settings = resolveSettings({ env: {}, configPath: path.join(os.tmpdir(), 'definitely-missing-minidocs.json') });
  assert.equal(settings.base, '');
  assert.equal(settings.token, '');
  assert.equal(settings.exists, false);
});
