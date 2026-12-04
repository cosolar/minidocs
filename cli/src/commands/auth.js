import { CliError, EXIT } from '../errors.js';
import { ApiClient } from '../http.js';
import { flagBool, flagString } from '../args.js';
import { clearConfig, maskToken, normalizeBase, normalizeToken, saveConfig } from '../config.js';

function pickDefaultOrg(me) {
  const tenants = Array.isArray(me?.tenants) ? me.tenants : [];
  if (tenants.length === 0) return '';
  const remembered = me.lastTenantSlug && tenants.find((item) => item.slug === me.lastTenantSlug);
  return remembered ? me.lastTenantSlug : tenants[0].slug;
}

function tenantLine(tenant) {
  return `${tenant.slug}  ${tenant.name}  (${tenant.role})`;
}

export async function login(ctx) {
  const rawBase = flagString(ctx.flags, 'base') || ctx.env.MINIDOCS_BASE || ctx.settings.base;
  if (!rawBase) {
    throw new CliError('缺少访问地址', {
      exitCode: EXIT.USAGE,
      hint:
        '用法：minidocs login --base https://docs.example.com --token mdt_xxx\n' +
        '本地开发是 http://localhost:9098/minidocs（要带 /minidocs）。'
    });
  }
  const base = normalizeBase(rawBase);

  const noVerify = flagBool(ctx.flags, 'no-verify');
  let token = normalizeToken(flagString(ctx.flags, 'token') || ctx.env.MINIDOCS_TOKEN || '');
  if (!token && !noVerify) {
    token = normalizeToken(await ctx.readSecret('访问令牌（mdt_ 开头，输入不回显）'));
  }
  if (!token) {
    throw new CliError('没有提供访问令牌', {
      exitCode: EXIT.USAGE,
      hint:
        '在「管理台 → 账号设置 → 访问令牌」新建一个「读写」令牌；' +
        '令牌只在创建时显示一次。'
    });
  }

  let me = null;
  if (!noVerify) {
    const client = new ApiClient({ base, token, timeoutMs: ctx.timeoutMs, retries: 0 });
    me = await client.request('GET', '/api/me');
  }

  const explicitOrg = flagString(ctx.flags, 'org');
  if (explicitOrg && me && !(me.tenants ?? []).some((item) => item.slug === explicitOrg)) {
    throw new CliError(`不是 ${explicitOrg} 的成员`, {
      exitCode: EXIT.NOT_FOUND,
      hint: `可用组织：${(me.tenants ?? []).map((item) => item.slug).join('、') || '无'}`
    });
  }
  const org = explicitOrg || pickDefaultOrg(me) || ctx.settings.org || '';
  const file = await saveConfig({ base, token, org: org || null }, { configPath: ctx.settings.file });

  const user = me?.user;
  ctx.emit(
    {
      base,
      token: maskToken(token),
      verified: Boolean(me),
      user: user ? { id: user.id, username: user.username, displayName: user.displayName } : null,
      org: org || null,
      tenants: (me?.tenants ?? []).map((item) => ({
        slug: item.slug,
        name: item.name,
        role: item.role
      })),
      configFile: file
    },
    (data) => {
      const lines = [`已保存配置：${data.configFile}`, `地址：${data.base}`];
      if (data.user) lines.push(`账号：${data.user.displayName || data.user.username}（${data.user.username}）`);
      lines.push(`令牌：${data.token}（只显示前缀）`);
      if (!data.verified) lines.push('未校验：--no-verify 跳过了连通性检查');
      if (data.tenants.length) {
        lines.push('组织：');
        for (const item of data.tenants) {
          const mark = item.slug === data.org ? '*' : ' ';
          lines.push(`  ${mark} ${item.slug}  ${item.name}  (${item.role})`);
        }
      }
      return lines.join('\n');
    }
  );
  return 0;
}

export async function logout(ctx) {
  const all = flagBool(ctx.flags, 'all');
  const file = await clearConfig({ configPath: ctx.settings.file, all });
  ctx.emit({ cleared: all ? 'all' : 'token', configFile: file }, (data) => {
    return data.cleared === 'all'
      ? `已删除配置文件：${data.configFile}`
      : `已清除令牌与默认组织/知识库：${data.configFile}`;
  });
  return 0;
}

export async function whoami(ctx) {
  const me = await ctx.loadMe();
  const current = ctx.org || pickDefaultOrg(me);
  const user = me?.user ?? {};
  const tenants = Array.isArray(me?.tenants) ? me.tenants : [];

  ctx.emit(
    { user, org: current || null, tenants },
    () => {
      const lines = [
        `${user.displayName || user.username || '(未知账号)'}  @${user.username ?? ''}`,
        `地址：${ctx.base}`
      ];
      if (tenants.length === 0) {
        lines.push('组织：无');
      } else {
        lines.push('组织：');
        for (const tenant of tenants) {
          lines.push(`  ${tenant.slug === current ? '*' : ' '} ${tenantLine(tenant)}`);
        }
      }
      if (ctx.kb) lines.push(`默认知识库：${ctx.kb}`);
      return lines.join('\n');
    }
  );
  return 0;
}
