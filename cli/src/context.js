import readline from 'node:readline';
import { readFileSync } from 'node:fs';
import { ApiClient } from './http.js';
import { CliError, EXIT } from './errors.js';
import { flagBool, flagNumber, flagString } from './args.js';
import { resolveSettings } from './config.js';

/** 版本号从 package.json 读，避免和 bin 里再抄一份。 */
export const VERSION = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;

function write(stream, text) {
  stream.write(text.endsWith('\n') ? text : text + '\n');
}

export function createContext({
  command,
  args = [],
  flags = {},
  env = process.env,
  cwd = process.cwd(),
  stdin = process.stdin,
  stdout = process.stdout,
  stderr = process.stderr,
  settings
} = {}) {
  const resolved = settings ?? resolveSettings({ flags, env });
  const json = flagBool(flags, 'json');
  const quiet = flagBool(flags, 'quiet');
  const verbose = flagBool(flags, 'verbose');
  const warnings = [];

  const ctx = {
    command,
    args,
    flags,
    env,
    cwd,
    stdin,
    stdout,
    stderr,
    settings: resolved,
    base: resolved.base,
    token: resolved.token,
    org: flagString(flags, 'org', resolved.org),
    kb: flagString(flags, 'kb', resolved.kb),
    json,
    quiet,
    verbose,
    warnings,
    dryRun: flagBool(flags, 'dry-run'),
    assumeYes: flagBool(flags, 'yes'),
    retries: flagNumber(flags, 'retries', 0),
    timeoutMs: flagNumber(flags, 'timeout', 60000),
    client: null,
    meCache: null
  };

  ctx.log = (message) => {
    if (!quiet) write(stderr, `· ${message}`);
  };

  ctx.info = (message) => {
    if (!quiet) write(stdout, message);
  };

  ctx.warn = (message) => {
    warnings.push(message);
    if (!quiet) write(stderr, `提示: ${message}`);
  };

  ctx.emit = (data, render) => {
    if (json) {
      const envelope = { ok: true, command, data };
      if (warnings.length) envelope.warnings = warnings;
      write(stdout, JSON.stringify(envelope, null, 2));
      return;
    }
    if (render) {
      const text = render(data);
      if (text !== undefined && text !== null && text !== '') write(stdout, String(text));
    }
  };

  ctx.fail = (message, options) => {
    throw new CliError(message, options);
  };

  ctx.requireCredentials = () => {
    if (!ctx.base) {
      throw new CliError('还没有配置 MiniDocs 访问地址', {
        exitCode: EXIT.AUTH,
        hint:
          '先执行 minidocs login --base <地址> --token <mdt_令牌>；' +
          '也可以设置 MINIDOCS_BASE / MINIDOCS_TOKEN 环境变量。'
      });
    }
    if (!ctx.token) {
      throw new CliError('还没有配置访问令牌', {
        exitCode: EXIT.AUTH,
        hint:
          '在「管理台 → 账号设置 → 访问令牌」新建读写令牌，然后 minidocs login；' +
          '令牌原文只显示一次。'
      });
    }
    return ctx;
  };

  ctx.clientFor = ({ retries = 0, timeoutMs = ctx.timeoutMs, token = ctx.token, base = ctx.base } = {}) => {
    return new ApiClient({
      base,
      token,
      timeoutMs,
      retries,
      verbose,
      log: (message) => ctx.log(message)
    });
  };

  ctx.getClient = () => {
    ctx.requireCredentials();
    if (!ctx.client) {
      ctx.client = ctx.clientFor({ retries: 0 });
    }
    return ctx.client;
  };

  ctx.loadMe = async () => {
    if (!ctx.meCache) {
      ctx.meCache = await ctx.getClient().request('GET', '/api/me');
    }
    return ctx.meCache;
  };

  /**
   * 组织解析：显式 --org / 环境变量 / 配置里的默认组织直接用；都没有就问一次 /api/me，
   * 取「上次所在组织」或第一个。组织不缓存到配置，账号可能被加入新组织。
   */
  ctx.requireOrg = async () => {
    if (ctx.org) return ctx.org;
    const me = await ctx.loadMe();
    const tenants = Array.isArray(me?.tenants) ? me.tenants : [];
    if (tenants.length === 0) {
      throw new CliError('当前账号还没有加入任何组织', {
        exitCode: EXIT.NOT_FOUND,
        hint: '先登录网页版创建一个组织，或在管理台接受邀请。'
      });
    }
    const remembered = me.lastTenantSlug && tenants.find((item) => item.slug === me.lastTenantSlug);
    ctx.org = remembered ? me.lastTenantSlug : tenants[0].slug;
    return ctx.org;
  };

  ctx.requireKb = async () => {
    if (ctx.kb) return ctx.kb;
    throw new CliError('没有指定知识库', {
      exitCode: EXIT.USAGE,
      hint:
        '用 --kb <slug> 指定，或先 minidocs kb use <slug> 记住默认库；' +
        'minidocs kb list 可以查看有权限的库。'
    });
  };

  ctx.consolePath = async (suffix = '') => {
    const org = await ctx.requireOrg();
    const kb = await ctx.requireKb();
    return `/api/console/${encodeURIComponent(org)}/kbs/${encodeURIComponent(kb)}${suffix}`;
  };

  ctx.query = (params) => {
    const search = new URLSearchParams();
    for (const [key, value] of Object.entries(params)) {
      if (value === undefined || value === null || value === '') continue;
      search.set(key, String(value));
    }
    const text = search.toString();
    return text ? `?${text}` : '';
  };

  /** 破坏性操作确认：非交互环境下必须显式 --yes，不默认放行。 */
  ctx.confirm = async (question) => {
    if (ctx.assumeYes) return true;
    if (ctx.dryRun) return false;
    if (!stdin.isTTY) {
      throw new CliError('这是破坏性操作，非交互环境需要显式加 --yes', {
        exitCode: EXIT.USAGE,
        hint: '先加 --dry-run 看一眼会影响什么，再决定是否 --yes。'
      });
    }
    const answer = await new Promise((resolve) => {
      const rl = readline.createInterface({ input: stdin, output: stderr });
      rl.question(`${question} [y/N] `, (value) => {
        rl.close();
        resolve(value.trim().toLowerCase());
      });
    });
    return ['y', 'yes', '是'].includes(answer);
  };

  /** 读令牌：交互终端不回显；管道输入读到底。 */
  ctx.readSecret = async (label = 'Token') => {
    if (!stdin.isTTY) {
      const chunks = [];
      for await (const chunk of stdin) chunks.push(Buffer.from(chunk));
      return Buffer.concat(chunks).toString('utf8').trim();
    }
    return new Promise((resolve, reject) => {
      stderr.write(`${label}: `);
      const wasRaw = stdin.isRaw;
      if (typeof stdin.setRawMode === 'function') stdin.setRawMode(true);
      stdin.resume();
      stdin.setEncoding('utf8');
      let value = '';

      const cleanup = () => {
        stdin.removeListener('data', onData);
        if (typeof stdin.setRawMode === 'function') stdin.setRawMode(Boolean(wasRaw));
        stdin.pause();
      };
      const onData = (chunk) => {
        for (const char of chunk) {
          if (char === '\r' || char === '\n') {
            cleanup();
            stderr.write('\n');
            resolve(value.trim());
            return;
          }
          if (char === '\u0003') {
            cleanup();
            stderr.write('\n');
            reject(new CliError('已取消', { exitCode: 130 }));
            return;
          }
          if (char === '\u007f' || char === '\b') {
            value = value.slice(0, -1);
            continue;
          }
          value += char;
        }
      };
      stdin.on('data', onData);
    });
  };

  return ctx;
}
