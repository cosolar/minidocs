import { CliError, EXIT } from '../errors.js';
import { saveConfig } from '../config.js';
import { displayWidth, padDisplay, truncateDisplay } from '../paths.js';

export async function run(ctx) {
  const sub = ctx.command.split('.')[1];
  if (sub === 'list' || sub === 'ls') return list(ctx);
  if (sub === 'use') return use(ctx);
  if (sub === 'members') return members(ctx);
  throw new CliError(`org 没有子命令 ${sub}`, {
    exitCode: EXIT.USAGE,
    hint: '可用：minidocs org list / org members / org use <slug>'
  });
}

async function list(ctx) {
  const me = await ctx.loadMe();
  const tenants = Array.isArray(me?.tenants) ? me.tenants : [];
  const current = ctx.org || (me?.lastTenantSlug ?? tenants[0]?.slug ?? '');

  ctx.emit({ org: current || null, tenants }, (data) => {
    if (data.tenants.length === 0) return '没有加入任何组织。';
    const slugWidth = Math.max(8, ...data.tenants.map((tenant) => displayWidth(tenant.slug)));
    const nameWidth = Math.max(8, ...data.tenants.map((tenant) => displayWidth(tenant.name)));
    const lines = [
      `  ${padDisplay('SLUG', slugWidth)}  ${padDisplay('NAME', nameWidth)}  ROLE`
    ];
    for (const tenant of data.tenants) {
      const mark = tenant.slug === data.org ? '*' : ' ';
      lines.push(
        `${mark} ${padDisplay(truncateDisplay(tenant.slug, slugWidth), slugWidth)}  ` +
          `${padDisplay(truncateDisplay(tenant.name, nameWidth), nameWidth)}  ${tenant.role}`
      );
    }
    return lines.join('\n');
  });
  return 0;
}

/**
 * 组织成员表。kb member 授权只收 userId，这里同时给出 ID 与用户名，
 * 让「想授权给谁」能落到一个确定的 ID 上。
 */
async function members(ctx) {
  const org = await ctx.requireOrg();
  const rows = await ctx.getClient().request(
    'GET',
    `/api/console/${encodeURIComponent(org)}/members`
  );
  const list = Array.isArray(rows) ? rows : [];
  ctx.emit(list, (data) => {
    if (data.length === 0) return `${org} 还没有成员。`;
    const idWidth = Math.max(2, ...data.map((row) => String(row.userId ?? '').length));
    const usernameWidth = Math.min(24, Math.max(8, ...data.map((row) => displayWidth(row.username ?? ''))));
    const nameWidth = Math.min(20, Math.max(4, ...data.map((row) => displayWidth(row.displayName ?? ''))));
    const lines = [
      `${padDisplay('ID', idWidth)}  ${padDisplay('USERNAME', usernameWidth)}  ` +
        `${padDisplay('NAME', nameWidth)}  ROLE`,
      '-'.repeat(idWidth + usernameWidth + nameWidth + 18)
    ];
    for (const row of data) {
      lines.push(
        `${padDisplay(String(row.userId ?? ''), idWidth)}  ` +
          `${padDisplay(truncateDisplay(row.username ?? '', usernameWidth), usernameWidth)}  ` +
          `${padDisplay(truncateDisplay(row.displayName ?? '', nameWidth), nameWidth)}  ${row.role ?? ''}`
      );
    }
    return lines.join('\n');
  });
  return 0;
}

async function use(ctx) {
  const slug = ctx.args[0];
  if (!slug) {
    throw new CliError('缺少组织 slug', {
      exitCode: EXIT.USAGE,
      hint: '用法：minidocs org use <slug>；可用组织见 minidocs org list'
    });
  }
  const me = await ctx.loadMe();
  const tenants = Array.isArray(me?.tenants) ? me.tenants : [];
  const matched = tenants.find((item) => item.slug === slug);
  if (!matched) {
    throw new CliError(`不是 ${slug} 的成员`, {
      exitCode: EXIT.NOT_FOUND,
      hint: `可用组织：${tenants.map((item) => item.slug).join('、') || '无'}`
    });
  }
  // 默认知识库属于某个组织，换组织后必须清掉，否则下一条命令会 404
  const file = await saveConfig({ org: slug, kb: null }, { configPath: ctx.settings.file });
  ctx.org = slug;
  ctx.kb = '';

  ctx.emit({ org: slug, name: matched.name, configFile: file }, (data) => {
    return `默认组织：${data.org}（${data.name}）\n配置：${data.configFile}`;
  });
  return 0;
}
