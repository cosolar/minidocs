import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { CliError, EXIT } from './errors.js';

/**
 * 配置文件位置（凭据只落这里，绝不进仓库）：
 * - Windows: %APPDATA%\minidocs\config.json
 * - 其它:   $XDG_CONFIG_HOME/minidocs/config.json，缺省 ~/.config/minidocs/config.json
 * 可用 MINIDOCS_CONF 整份改路径（CI 与临时验证用）。
 */
export function defaultConfigPath(env = process.env, platform = process.platform) {
  if (env.MINIDOCS_CONF) return path.resolve(env.MINIDOCS_CONF);
  if (platform === 'win32') {
    const appData = env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
    return path.join(appData, 'minidocs', 'config.json');
  }
  const base = env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config');
  return path.join(base, 'minidocs', 'config.json');
}

/** 早期文档里写过的 POSIX 路径；只读兜底，不往这里写。 */
export function legacyConfigPath(env = process.env) {
  const base = env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config');
  return path.join(base, 'minidocs', 'config.json');
}

export function normalizeBase(raw) {
  if (!raw || typeof raw !== 'string' || !raw.trim()) return '';
  let value = raw.trim();
  if (!/^https?:\/\//i.test(value)) {
    throw new CliError(`访问地址必须以 http:// 或 https:// 开头：${raw}`, {
      exitCode: EXIT.USAGE,
      hint: '例如 https://docs.example.com 或 http://localhost:9098/minidocs'
    });
  }
  value = value.replace(/\/+$/, '');
  // 粘贴接口地址是最常见的误操作：去掉末尾的 /api 与 /api/xxx
  value = value.replace(/\/api(\/.*)?$/i, '');
  return value.replace(/\/+$/, '');
}

export function normalizeToken(raw) {
  if (!raw || typeof raw !== 'string') return '';
  let value = raw.trim();
  if (/^bearer\s+/i.test(value)) value = value.replace(/^bearer\s+/i, '');
  return value;
}

export function maskToken(token) {
  if (!token) return '';
  if (token.length <= 12) return token.slice(0, 4) + '…';
  return `${token.slice(0, 12)}…`;
}

function readJsonFile(file) {
  try {
    const text = fs.readFileSync(file, 'utf8');
    const data = JSON.parse(text);
    return data && typeof data === 'object' ? data : null;
  } catch {
    return null;
  }
}

/**
 * 合并优先级：命令行 > 环境变量 > 配置文件。
 * 返回里带 `file`（真正读到的文件）与 `sources`，报错时能说清「这个值是哪来的」。
 */
export function resolveSettings({ flags = {}, env = process.env, configPath = defaultConfigPath(env) } = {}) {
  let file = configPath;
  let stored = readJsonFile(file);
  let exists = stored !== null;

  if (!exists) {
    const legacy = legacyConfigPath(env);
    if (legacy !== path.resolve(file)) {
      const legacyData = readJsonFile(legacy);
      if (legacyData && (legacyData.base || legacyData.token)) {
        stored = legacyData;
        exists = true;
        file = legacy;
      }
    }
  }

  const fromFile = stored || {};
  const pick = (flagKey, envKey, fileKey) => {
    const flagValue = flags[flagKey];
    if (typeof flagValue === 'string' && flagValue.trim()) {
      return { value: flagValue.trim(), source: 'flag' };
    }
    const envValue = env[envKey];
    if (envValue && String(envValue).trim()) {
      return { value: String(envValue).trim(), source: 'env' };
    }
    const fileValue = fromFile[fileKey];
    if (typeof fileValue === 'string' && fileValue.trim()) {
      return { value: fileValue.trim(), source: 'config' };
    }
    return { value: '', source: 'none' };
  };

  const base = pick('base', 'MINIDOCS_BASE', 'base');
  const token = pick('token', 'MINIDOCS_TOKEN', 'token');
  const org = pick('org', 'MINIDOCS_ORG', 'org');
  const kb = pick('kb', 'MINIDOCS_KB', 'kb');

  return {
    file,
    exists,
    base: base.value ? normalizeBase(base.value) : '',
    token: token.value ? normalizeToken(token.value) : '',
    org: org.value,
    kb: kb.value,
    sources: {
      base: base.source,
      token: token.source,
      org: org.source,
      kb: kb.source
    }
  };
}

async function ensureDir(dir) {
  await fsp.mkdir(dir, { recursive: true, mode: 0o700 });
  try {
    await fsp.chmod(dir, 0o700);
  } catch {
    // Windows 上 chmod 基本无效；凭据文件靠用户目录的 ACL 保护
  }
}

/**
 * 合并写入：只改传入的键，`undefined` 表示不动，`null` 表示删除该键。
 * 先写临时文件再改名，避免写一半掉电留下坏 JSON。
 */
export async function saveConfig(patch, { configPath = defaultConfigPath(process.env) } = {}) {
  const file = configPath;
  const current = readJsonFile(file) || {};
  const next = { ...current };
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) continue;
    if (value === null || value === '') delete next[key];
    else next[key] = value;
  }
  next.updatedAt = new Date().toISOString();

  await ensureDir(path.dirname(file));
  const temp = `${file}.${process.pid}.tmp`;
  await fsp.writeFile(temp, JSON.stringify(next, null, 2) + '\n', { mode: 0o600 });
  try {
    await fsp.rename(temp, file);
  } catch (error) {
    await fsp.rm(temp, { force: true });
    throw new CliError(`写入配置失败：${error.message}`, {
      exitCode: EXIT.ERROR,
      hint: `确认目录可写：${path.dirname(file)}`
    });
  }
  try {
    await fsp.chmod(file, 0o600);
  } catch {
    // 同上
  }
  return file;
}

export async function clearConfig({ configPath = defaultConfigPath(process.env), all = false } = {}) {
  if (all) {
    await fsp.rm(configPath, { force: true });
    return configPath;
  }
  return saveConfig({ token: null, org: null, kb: null }, { configPath });
}
