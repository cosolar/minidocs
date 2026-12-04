import fsp from 'node:fs/promises';
import path from 'node:path';
import { CliError, EXIT } from '../errors.js';
import { flagBool, flagNumber, flagString } from '../args.js';
import { saveConfig } from '../config.js';
import { displayWidth, padDisplay, truncateDisplay } from '../paths.js';
import { classifyFile, mimeTypeFor } from '../scan.js';

const VISIBILITIES = new Set(['public', 'org', 'private']);
const MAINTAIN_SCOPES = new Set(['owner_only', 'members', 'org_all']);
const ROSTER_ROLES = new Set(['editor', 'viewer']);

export async function run(ctx) {
  const sub = ctx.command.split('.')[1];
  switch (sub) {
    case 'list':
    case 'ls':
      return list(ctx);
    case 'create':
      return create(ctx);
    case 'show':
      return show(ctx);
    case 'update':
    case 'edit':
      return update(ctx);
    case 'cover':
      return cover(ctx);
    case 'maintain':
      return maintain(ctx);
    case 'member':
    case 'members':
      return member(ctx);
    case 'use':
      return use(ctx);
    case 'rm':
    case 'delete':
      return remove(ctx);
    default:
      throw new CliError(`kb 没有子命令 ${sub}`, {
        exitCode: EXIT.USAGE,
        hint: '可用：kb list / create / show / update / cover / maintain / member / use / rm'
      });
  }
}

async function list(ctx) {
  const org = await ctx.requireOrg();
  const page = flagNumber(ctx.flags, 'page', 1);
  const size = flagNumber(ctx.flags, 'size', 50);
  const keyword = flagString(ctx.flags, 'keyword', '');
  const visibility = flagString(ctx.flags, 'visibility', '');
  const query = ctx.query({ page, size, keyword, visibility });
  const result = await ctx.getClient().request(
    'GET',
    `/api/console/${encodeURIComponent(org)}/kbs${query}`
  );
  const rows = Array.isArray(result?.list) ? result.list : [];

  ctx.emit(result, (data) => {
    if (rows.length === 0) return `组织 ${org} 下没有可见的知识库。`;
    const slugWidth = Math.min(30, Math.max(8, ...rows.map((row) => displayWidth(row.slug))));
    const nameWidth = Math.min(28, Math.max(8, ...rows.map((row) => displayWidth(row.name))));
    const lines = [
      `${padDisplay('SLUG', slugWidth)}  ${padDisplay('NAME', nameWidth)}  VIS      DOCS  UPDATED`,
      '-'.repeat(slugWidth + nameWidth + 32)
    ];
    for (const row of rows) {
      lines.push(
        `${padDisplay(truncateDisplay(row.slug, slugWidth), slugWidth)}  ` +
          `${padDisplay(truncateDisplay(row.name, nameWidth), nameWidth)}  ` +
          `${String(row.visibility ?? '').padEnd(8)} ${String(row.docCount ?? 0).padStart(4)}  ${row.updatedText ?? ''}`
      );
    }
    lines.push('');
    lines.push(`共 ${data?.total ?? rows.length} 个（第 ${data?.page ?? page} 页，每页 ${data?.size ?? size}）`);
    return lines.join('\n');
  });
  return 0;
}

async function create(ctx) {
  const name = ctx.args[0];
  if (!name) {
    throw new CliError('缺少知识库名称', {
      exitCode: EXIT.USAGE,
      hint: '用法：minidocs kb create <名称> [--visibility public|org|private] [--use]'
    });
  }
  const visibility = flagString(ctx.flags, 'visibility', 'private');
  if (!VISIBILITIES.has(visibility)) {
    throw new CliError(`可见性只能是 public / org / private：${visibility}`, { exitCode: EXIT.USAGE });
  }
  const tagsRaw = flagString(ctx.flags, 'tags', '');
  const tags = tagsRaw
    ? tagsRaw.split(/[,，、]/).map((item) => item.trim()).filter(Boolean)
    : [];

  const body = {
    name,
    visibility,
    description: flagString(ctx.flags, 'description', ''),
    sourceType: 'local'
  };
  if (tags.length) body.tags = tags;

  const org = await ctx.requireOrg();
  const created = await ctx.getClient().request(
    'POST',
    `/api/console/${encodeURIComponent(org)}/kbs`,
    { json: body }
  );

  if (flagBool(ctx.flags, 'use') && created?.slug) {
    await saveConfig({ org, kb: created.slug }, { configPath: ctx.settings.file });
    ctx.kb = created.slug;
  }

  ctx.emit(created, (data) => {
    return [
      `已创建知识库：${data.name}`,
      `slug：${data.slug}`,
      `可见性：${data.visibility}${ctx.kb === data.slug ? '（已设为默认库）' : ''}`,
      `地址：/kb/${org}/${data.slug}`
    ].join('\n');
  });
  return 0;
}

async function show(ctx) {
  const org = await ctx.requireOrg();
  const slug = ctx.args[0] || (await ctx.requireKb());
  const detail = await ctx.getClient().request(
    'GET',
    `/api/console/${encodeURIComponent(org)}/kbs/${encodeURIComponent(slug)}`
  );

  ctx.emit(detail, (data) => {
    const lines = [
      `名称：${data.name}`,
      `slug：${data.slug}`,
      `组织：${data.tenantName ?? org}（${data.tenantSlug ?? org}）`,
      `可见性：${data.visibility}    维护档位：${data.maintainScope}`,
      ...(data.description ? [`描述：${data.description}`] : []),
      `文档数：${data.docCount ?? 0}    来源：${data.sourceType ?? 'local'}`,
      `创建人：${data.ownerName ?? ''}    更新：${data.updatedText ?? ''}`
    ];
    if (data.tags?.length) lines.push(`标签：${data.tags.join('、')}`);
    if (data.coverSrc) lines.push(`封面：${data.coverSrc}`);
    if (data.shareStatus && data.shareStatus !== 'none') lines.push(`分享：${data.shareStatus}`);
    lines.push(`我的权限：${(data.myPermissions ?? []).join(', ') || '（未计算）'}`);
    return lines.join('\n');
  });
  return 0;
}

async function use(ctx) {
  const slug = ctx.args[0];
  if (!slug) {
    throw new CliError('缺少知识库 slug', {
      exitCode: EXIT.USAGE,
      hint: '用法：minidocs kb use <slug>；可用库见 minidocs kb list'
    });
  }
  const org = await ctx.requireOrg();
  const detail = await ctx.getClient().request(
    'GET',
    `/api/console/${encodeURIComponent(org)}/kbs/${encodeURIComponent(slug)}`
  );
  const file = await saveConfig({ org, kb: slug }, { configPath: ctx.settings.file });
  ctx.kb = slug;

  ctx.emit({ org, kb: slug, name: detail?.name, configFile: file }, (data) => {
    return `默认知识库：${data.kb}（${data.name}）\n配置：${data.configFile}`;
  });
  return 0;
}

async function remove(ctx) {
  const org = await ctx.requireOrg();
  const slug = ctx.args[0] || (await ctx.requireKb());
  const detail = await ctx.getClient().request(
    'GET',
    `/api/console/${encodeURIComponent(org)}/kbs/${encodeURIComponent(slug)}`
  );

  if (ctx.dryRun) {
    ctx.emit({ dryRun: true, org, kb: slug, name: detail?.name, wouldDelete: true }, () => {
      return `将删除知识库 ${slug}（${detail?.name ?? ''}），含 ${detail?.docCount ?? 0} 篇文档；本次未执行。`;
    });
    return 0;
  }

  const confirmed = await ctx.confirm(
    `确认删除知识库 ${slug}（${detail?.name ?? ''}，${detail?.docCount ?? 0} 篇文档）？不可恢复`
  );
  if (!confirmed) {
    ctx.emit({ cancelled: true, org, kb: slug }, () => '已取消，没有删除任何内容。');
    return 0;
  }

  await ctx.getClient().request(
    'DELETE',
    `/api/console/${encodeURIComponent(org)}/kbs/${encodeURIComponent(slug)}`
  );
  if (ctx.settings.kb === slug) {
    await saveConfig({ kb: null }, { configPath: ctx.settings.file });
  }
  ctx.emit({ deleted: slug, org }, (data) => `已删除知识库 ${data.deleted}`);
  return 0;
}

// ---------------------------------------------------------------- 属性与封面

/**
 * 改库属性：只发用户明确给出的字段。
 *
 * <p>服务端 {@code UpdateRequest} 的语义是「null = 不改」，但空串与空数组是有效的「清空」，
 * 所以不能按 truthy 过滤，必须逐个判断参数有没有出现。封面不在这里改：走 {@code kb cover}，
 * 那条路径会顺带删掉被替换的本地封面文件，直接改 coverUrl 会留下孤儿文件。</p>
 */
async function update(ctx) {
  const org = await ctx.requireOrg();
  const slug = ctx.args[0] || (await ctx.requireKb());
  const changes = {};

  if (ctx.flags.name !== undefined) {
    if (ctx.flags.name === true) {
      throw new CliError('--name 后面要跟新名称', { exitCode: EXIT.USAGE });
    }
    const name = String(ctx.flags.name).trim();
    if (!name) throw new CliError('知识库名称不能为空', { exitCode: EXIT.USAGE });
    changes.name = name;
  }

  if (flagBool(ctx.flags, 'clear-description') && ctx.flags.description !== undefined) {
    throw new CliError('--description 与 --clear-description 只能选一个', { exitCode: EXIT.USAGE });
  }
  if (flagBool(ctx.flags, 'clear-description')) {
    changes.description = '';
  } else if (ctx.flags.description !== undefined) {
    if (ctx.flags.description === true) {
      throw new CliError('--description 后面要跟描述；清空请用 --clear-description', {
        exitCode: EXIT.USAGE
      });
    }
    changes.description = String(ctx.flags.description);
  }

  if (flagBool(ctx.flags, 'clear-tags') && ctx.flags.tags !== undefined) {
    throw new CliError('--tags 与 --clear-tags 只能选一个', { exitCode: EXIT.USAGE });
  }
  if (flagBool(ctx.flags, 'clear-tags')) {
    changes.tags = [];
  } else if (ctx.flags.tags !== undefined) {
    if (ctx.flags.tags === true) {
      throw new CliError('--tags 后面要跟标签，例如 --tags 指南,入门', { exitCode: EXIT.USAGE });
    }
    changes.tags = splitTags(String(ctx.flags.tags));
  }

  if (ctx.flags.visibility !== undefined) {
    const visibility = String(ctx.flags.visibility);
    if (!VISIBILITIES.has(visibility)) {
      throw new CliError(`可见性只能是 public / org / private：${visibility}`, { exitCode: EXIT.USAGE });
    }
    changes.visibility = visibility;
  }

  if (Object.keys(changes).length === 0) {
    throw new CliError('没有要修改的属性', {
      exitCode: EXIT.USAGE,
      hint:
        '可用：--name、--description（或 --clear-description）、--tags（或 --clear-tags）、' +
        '--visibility；封面用 kb cover set。'
    });
  }

  const detail = await getDetail(ctx, org, slug);
  if (ctx.dryRun) {
    ctx.emit({ dryRun: true, org, kb: slug, name: detail?.name, changes }, (data) => {
      return `将更新 ${data.kb}（${data.name ?? ''}）：${describeChanges(data.changes)}；本次未执行。`;
    });
    return 0;
  }

  const updated = await ctx.getClient().request(
    'PUT',
    `/api/console/${encodeURIComponent(org)}/kbs/${encodeURIComponent(slug)}`,
    { json: changes }
  );
  ctx.emit(updated, (data) => `已更新 ${data.slug}：${describeChanges(changes)}`);
  return 0;
}

function splitTags(raw) {
  return raw
    .split(/[,，、]/)
    .map((item) => item.trim())
    .filter(Boolean);
}

function describeChanges(changes) {
  const parts = [];
  if ('name' in changes) parts.push(`名称 → ${changes.name}`);
  if ('description' in changes) {
    parts.push(changes.description === '' ? '描述已清空' : `描述 → ${changes.description}`);
  }
  if ('tags' in changes) {
    parts.push(changes.tags.length === 0 ? '标签已清空' : `标签 → ${changes.tags.join('、')}`);
  }
  if ('visibility' in changes) parts.push(`可见性 → ${changes.visibility}`);
  return parts.join('；');
}

/**
 * 封面：文件走上传，http(s) 地址走外链，clear 走删除。
 *
 * <p>不做「直接改 coverUrl 字段」的捷径：上传与清空接口会同时处理旧的本地封面文件，
 * 绕过它们会在 platform/covers 下留孤儿文件。</p>
 */
async function cover(ctx) {
  const action = ctx.args[0];
  if (!['set', 'clear', 'show'].includes(action)) {
    throw new CliError('kb cover 需要 set / clear / show', {
      exitCode: EXIT.USAGE,
      hint:
        '用法：kb cover set <图片文件|https://地址>、kb cover clear、kb cover show；' +
        '库用 --kb 指定或先用 kb use。'
    });
  }
  const org = await ctx.requireOrg();
  const slug = await ctx.requireKb();
  const base = `/api/console/${encodeURIComponent(org)}/kbs/${encodeURIComponent(slug)}/cover`;

  if (action === 'show') {
    const detail = await getDetail(ctx, org, slug);
    ctx.emit(
      { kb: slug, coverUrl: detail?.coverUrl ?? null, coverSrc: detail?.coverSrc ?? null },
      (data) => (data.coverUrl ? `封面：${data.coverSrc ?? data.coverUrl}` : '这个库还没有封面。')
    );
    return 0;
  }

  if (action === 'clear') {
    if (ctx.dryRun) {
      ctx.emit({ dryRun: true, kb: slug, wouldClearCover: true }, () => `将清空 ${slug} 的封面；本次未执行。`);
      return 0;
    }
    await ctx.getClient().request('DELETE', base);
    ctx.emit({ kb: slug, coverUrl: null }, () => `已清空 ${slug} 的封面。`);
    return 0;
  }

  const source = ctx.args[1];
  if (!source) {
    throw new CliError('缺少封面来源', {
      exitCode: EXIT.USAGE,
      hint: '用法：kb cover set <图片文件|https://地址>'
    });
  }

  // 像 URL 但不是 http(s) 时直接说清楚。否则会被当成本地路径，
  // 报「读不到封面文件 D:\...\ftp:\example.com\a.png」，把真正的原因藏起来。
  const looksLikeUrl = /^[a-z][a-z0-9+.-]*:\/\//i.test(source) || /^data:/i.test(source);
  const external = /^https?:\/\//i.test(source);
  if (looksLikeUrl && !external) {
    throw new CliError(`封面外链只支持 http/https：${source}`, {
      exitCode: EXIT.USAGE,
      hint: '本地图片直接给文件路径；外链请用 https:// 或 http:// 开头的地址。'
    });
  }
  if (ctx.dryRun) {
    ctx.emit(
      { dryRun: true, kb: slug, source, mode: external ? 'url' : 'upload' },
      (data) => `将把 ${data.kb} 的封面设为 ${data.source}（${data.mode === 'url' ? '外链' : '上传'}）；本次未执行。`
    );
    return 0;
  }

  if (external) {
    const result = await ctx.getClient().request('PUT', base, { json: { url: source } });
    ctx.emit({ kb: slug, coverUrl: result?.coverUrl ?? source }, (data) => `封面已设为 ${data.coverUrl}`);
    return 0;
  }

  const file = path.resolve(ctx.cwd, source);
  const info = await statFile(file, source);
  if (classifyFile(info.name) !== 'image') {
    throw new CliError(`不是支持的图片格式：${info.name}`, {
      exitCode: EXIT.USAGE,
      hint: '支持 png / jpg / jpeg / gif / webp / svg / avif / bmp / ico。'
    });
  }
  const buffer = await fsp.readFile(file);
  const form = new FormData();
  form.append('file', new Blob([buffer], { type: mimeTypeFor(info.name) }), info.name);
  const result = await ctx.getClient().request('POST', base, { form });
  ctx.emit({ kb: slug, coverUrl: result?.coverUrl ?? null }, (data) => `封面已上传：${data.coverUrl ?? ''}`);
  return 0;
}

async function statFile(file, shown) {
  try {
    const info = await fsp.stat(file);
    if (!info.isFile()) throw new Error('不是文件');
    return { size: info.size, name: path.basename(file) };
  } catch (error) {
    throw new CliError(`读不到封面文件：${shown}`, {
      exitCode: EXIT.USAGE,
      hint: error.message
    });
  }
}

/** 维护档位：owner_only / members / org_all。 */
async function maintain(ctx) {
  const scope = ctx.args[0];
  if (!scope) {
    throw new CliError('缺少维护档位', {
      exitCode: EXIT.USAGE,
      hint: '用法：kb maintain owner_only|members|org_all；org_all 表示组织内所有成员都能维护。'
    });
  }
  const normalized = scope.toLowerCase();
  if (!MAINTAIN_SCOPES.has(normalized)) {
    throw new CliError(`维护档位只能是 owner_only / members / org_all：${scope}`, {
      exitCode: EXIT.USAGE
    });
  }
  const org = await ctx.requireOrg();
  const slug = await ctx.requireKb();
  const detail = await getDetail(ctx, org, slug);
  if (ctx.dryRun) {
    ctx.emit(
      { dryRun: true, kb: slug, from: detail?.maintainScope, to: normalized },
      (data) => `将把 ${data.kb} 的维护档位从 ${data.from ?? '?'} 改为 ${data.to}；本次未执行。`
    );
    return 0;
  }
  const result = await ctx.getClient().request(
    'PUT',
    `/api/console/${encodeURIComponent(org)}/kbs/${encodeURIComponent(slug)}/maintain`,
    { json: { maintainScope: normalized } }
  );
  ctx.emit({ kb: slug, maintainScope: result?.maintainScope ?? normalized }, (data) => {
    return `维护档位已改为 ${data.maintainScope}。`;
  });
  return 0;
}

/**
 * 维护名单。成员授权接口只收 userId，所以允许传用户名，由 CLI 用组织成员表解析；
 * 重名时不猜，直接报错让人用 ID。
 */
async function member(ctx) {
  const action = ctx.args[0] || 'list';
  const org = await ctx.requireOrg();
  const slug = await ctx.requireKb();
  const base = `/api/console/${encodeURIComponent(org)}/kbs/${encodeURIComponent(slug)}/members`;

  if (action === 'list') {
    const rows = await ctx.getClient().request('GET', base);
    ctx.emit(rows, (data) => renderRoster(Array.isArray(data) ? data : []));
    return 0;
  }

  if (!['add', 'remove'].includes(action)) {
    throw new CliError(`kb member 没有子命令 ${action}`, {
      exitCode: EXIT.USAGE,
      hint: '可用：kb member list / add <用户名|ID> --role editor|viewer / remove <用户名|ID>'
    });
  }

  const target = ctx.args[1];
  if (!target) {
    throw new CliError('缺少成员', {
      exitCode: EXIT.USAGE,
      hint: `用法：kb member ${action} <用户名|用户ID>${action === 'add' ? ' --role editor|viewer' : ''}`
    });
  }

  let role = null;
  if (action === 'add') {
    const raw = flagString(ctx.flags, 'role', '');
    if (!raw) {
      throw new CliError('缺少名单角色', {
        exitCode: EXIT.USAGE,
        hint: '用法：kb member add <用户名|用户ID> --role editor|viewer'
      });
    }
    role = raw.toLowerCase();
    if (!ROSTER_ROLES.has(role)) {
      throw new CliError(`名单角色只能是 editor / viewer：${raw}`, { exitCode: EXIT.USAGE });
    }
  }

  const user = await resolveOrgUser(ctx, org, target);
  if (ctx.dryRun) {
    ctx.emit(
      { dryRun: true, kb: slug, userId: user.userId, username: user.username, role },
      (data) => {
        return action === 'add'
          ? `将把 ${data.username}（${data.userId}）加入 ${data.kb} 名单，角色 ${data.role}；本次未执行。`
          : `将把 ${data.username}（${data.userId}）移出 ${data.kb} 名单；本次未执行。`;
      }
    );
    return 0;
  }

  const result = await ctx.getClient().request('PUT', base, {
    json: { userId: user.userId, role: role ? role.toUpperCase() : null }
  });
  ctx.emit(
    { kb: slug, ...user, role: result?.role ?? null },
    () =>
      action === 'add'
        ? `已把 ${user.username}（${user.userId}）加入名单，角色 ${role}。`
        : `已把 ${user.username}（${user.userId}）移出名单。`
  );
  return 0;
}

function renderRoster(rows) {
  if (rows.length === 0) return '维护名单为空（组织管理员与创建者本来就能维护，不需要在名单里）。';
  const widths = {
    id: Math.max(2, ...rows.map((row) => String(row.userId ?? '').length)),
    username: Math.min(24, Math.max(8, ...rows.map((row) => displayWidth(row.username ?? '')))),
    name: Math.min(20, Math.max(4, ...rows.map((row) => displayWidth(row.displayName ?? ''))))
  };
  const lines = [
    `${padDisplay('ID', widths.id)}  ${padDisplay('USERNAME', widths.username)}  ` +
      `${padDisplay('NAME', widths.name)}  ROLE    IN_ORG`,
    '-'.repeat(widths.id + widths.username + widths.name + 22)
  ];
  for (const row of rows) {
    lines.push(
      `${padDisplay(String(row.userId ?? ''), widths.id)}  ` +
        `${padDisplay(truncateDisplay(row.username ?? '', widths.username), widths.username)}  ` +
        `${padDisplay(truncateDisplay(row.displayName ?? '', widths.name), widths.name)}  ` +
        `${String(row.role ?? '').padEnd(7)} ${row.orgMember === false ? '否' : '是'}`
    );
  }
  return lines.join('\n');
}

/** 用户名 → userId：先精确匹配 username，再匹配昵称；重名要求改用 ID。 */
async function resolveOrgUser(ctx, org, target) {
  if (/^\d+$/.test(target)) {
    return { userId: Number(target), username: `#${target}` };
  }
  const members = await ctx.getClient().request(
    'GET',
    `/api/console/${encodeURIComponent(org)}/members`
  );
  const list = Array.isArray(members) ? members : [];
  const lower = target.toLowerCase();
  const byUsername = list.filter((row) => String(row.username ?? '').toLowerCase() === lower);
  if (byUsername.length === 1) {
    return { userId: byUsername[0].userId, username: byUsername[0].username };
  }
  const byName = list.filter((row) => String(row.displayName ?? '').toLowerCase() === lower);
  if (byName.length === 1) {
    return { userId: byName[0].userId, username: byName[0].username };
  }
  if (byName.length > 1) {
    throw new CliError(`组织内有 ${byName.length} 个昵称为「${target}」的成员`, {
      exitCode: EXIT.USAGE,
      hint: `请改用用户 ID：${byName.map((row) => `${row.userId}(${row.username})`).join('、')}`
    });
  }
  throw new CliError(`组织 ${org} 里找不到成员：${target}`, {
    exitCode: EXIT.NOT_FOUND,
    hint: '用 minidocs org members 查看成员和 ID；名单只能授给本组织成员。'
  });
}

async function getDetail(ctx, org, slug) {
  return ctx.getClient().request(
    'GET',
    `/api/console/${encodeURIComponent(org)}/kbs/${encodeURIComponent(slug)}`
  );
}
