import fsp from 'node:fs/promises';
import path from 'node:path';
import { CliError, EXIT } from '../errors.js';
import { flagBool, flagString } from '../args.js';
import { normalizeRelative } from '../paths.js';

export async function run(ctx) {
  const sub = ctx.command.split('.')[1];
  switch (sub) {
    case 'get':
    case 'read':
      return get(ctx);
    case 'new':
    case 'create':
      return create(ctx);
    case 'put':
    case 'save':
      return put(ctx);
    case 'rm':
    case 'delete':
      return remove(ctx);
    case 'mv':
    case 'move':
      return move(ctx);
    case 'rename':
      return rename(ctx);
    case 'mkdir':
      return mkdir(ctx);
    case 'lock':
      return lockState(ctx);
    case 'unlock':
      return unlock(ctx);
    default:
      throw new CliError(`doc 没有子命令 ${sub}`, {
        exitCode: EXIT.USAGE,
        hint: '可用：doc get / new / put / rm / mv / rename / mkdir / lock / unlock'
      });
  }
}

function readDocPath(ctx) {
  const raw = ctx.args[0];
  if (!raw) {
    throw new CliError('缺少文档路径', {
      exitCode: EXIT.USAGE,
      hint: '路径相对知识库根目录，例如「指南/入门.md」。'
    });
  }
  return normalizeRelative(raw, '文档路径');
}

async function get(ctx) {
  const docPath = readDocPath(ctx);
  const pathname = await ctx.consolePath('/doc');
  const doc = await ctx.getClient().request('GET', pathname + ctx.query({ path: docPath }));

  if (flagBool(ctx.flags, 'meta')) {
    const meta = { path: doc.path, name: doc.name, title: doc.title, size: doc.size, modifiedAt: doc.modifiedAt };
    ctx.emit(meta, (data) =>
      [
        `路径：${data.path}`,
        `标题：${data.title ?? ''}`,
        `大小：${data.size} 字节`,
        `更新：${data.modifiedAt ?? ''}`
      ].join('\n')
    );
    return 0;
  }

  const out = flagString(ctx.flags, 'out');
  if (out) {
    const file = path.resolve(ctx.cwd, out);
    await fsp.mkdir(path.dirname(file), { recursive: true });
    await fsp.writeFile(file, doc.content ?? '', 'utf8');
    ctx.emit({ ...doc, content: undefined, out: file }, (data) => `已写入 ${data.out}（${data.size} 字节）`);
    return 0;
  }

  if (ctx.json) {
    ctx.emit(doc);
    return 0;
  }
  if (ctx.verbose) ctx.log(`${doc.path}（${doc.size} 字节）`);
  ctx.stdout.write(doc.content ?? '');
  return 0;
}

async function create(ctx) {
  const docPath = readDocPath(ctx);
  const content = await readContentInput(ctx, { required: false });
  if (ctx.dryRun) {
    ctx.emit({ dryRun: true, path: docPath, wouldCreate: true, bytes: byteLength(content) }, (data) => {
      return `将新建 ${data.path}（${data.bytes} 字节）；本次未执行。`;
    });
    return 0;
  }
  const pathname = await ctx.consolePath('/doc');
  const created = await ctx.getClient().request('POST', pathname, {
    json: { path: docPath, content }
  });
  ctx.emit(created, (data) => `已创建 ${data.path}`);
  return 0;
}

async function put(ctx) {
  const docPath = readDocPath(ctx);
  const content = await readContentInput(ctx, { required: true });
  const pathname = await ctx.consolePath('/doc');
  const client = ctx.getClient();

  let current = null;
  let missing = false;
  try {
    current = await client.request('GET', pathname + ctx.query({ path: docPath }));
  } catch (error) {
    if (error instanceof CliError && error.exitCode === EXIT.NOT_FOUND) {
      missing = true;
    } else {
      throw error;
    }
  }

  if (missing) {
    if (!flagBool(ctx.flags, 'create')) {
      throw new CliError(`文档不存在：${docPath}`, {
        exitCode: EXIT.NOT_FOUND,
        hint: '要新建请加 --create（或直接用 doc new）。'
      });
    }
    if (ctx.dryRun) {
      ctx.emit({ dryRun: true, path: docPath, wouldCreate: true, bytes: byteLength(content) }, (data) => {
        return `将新建 ${data.path}（${data.bytes} 字节）；本次未执行。`;
      });
      return 0;
    }
    const created = await client.request('POST', pathname, { json: { path: docPath, content } });
    ctx.emit(created, (data) => `已创建 ${data.path}`);
    return 0;
  }

  const unchanged = (current.content ?? '') === content;
  if (unchanged && !flagBool(ctx.flags, 'force')) {
    ctx.emit(
      { path: docPath, changed: false, size: current.size, modifiedAt: current.modifiedAt },
      () => `${docPath} 内容未变化，跳过写入。`
    );
    return 0;
  }

  if (ctx.dryRun) {
    ctx.emit(
      {
        dryRun: true,
        path: docPath,
        changed: !unchanged,
        bytes: byteLength(content),
        baseSize: current.size,
        baseMtime: current.modifiedAt
      },
      (data) => `将保存 ${data.path}（${data.bytes} 字节，基线 ${data.baseSize}）；本次未执行。`
    );
    return 0;
  }

  const lockPath = await ctx.consolePath('/lock');
  await client.request('POST', lockPath + ctx.query({ path: docPath }));
  try {
    // 加锁之后再读一次：从第一次读到拿到锁之间可能已经有人写过
    const latest = await client.request('GET', pathname + ctx.query({ path: docPath }));
    if ((latest.content ?? '') === content && !flagBool(ctx.flags, 'force')) {
      ctx.emit(
        { path: docPath, changed: false, size: latest.size, modifiedAt: latest.modifiedAt },
        () => `${docPath} 内容未变化，跳过写入。`
      );
      return 0;
    }
    const saved = await client.request('PUT', pathname, {
      json: {
        path: docPath,
        content,
        baseSize: latest.size,
        baseMtime: latest.modifiedAt
      }
    });
    ctx.emit(saved, (data) => `已保存 ${data.path}（${data.size} 字节）`);
    return 0;
  } finally {
    await client
      .request('DELETE', lockPath + ctx.query({ path: docPath }))
      .catch((error) => ctx.warn(`释放编辑锁失败：${error.message}`));
  }
}

async function remove(ctx) {
  if (ctx.args.length === 0) {
    throw new CliError('缺少文档路径', {
      exitCode: EXIT.USAGE,
      hint: '用法：doc rm <路径> [更多路径…]；目录会连同其下全部内容一起删除。'
    });
  }
  const paths = ctx.args.map((raw) => normalizeRelative(raw, '文档路径'));
  if (paths.length > 200) {
    throw new CliError(`一次最多删除 200 项，当前 ${paths.length} 项`, {
      exitCode: EXIT.USAGE,
      hint: '分批执行，或先用 import 的清单确认范围。'
    });
  }

  const preview = paths.length === 1 ? paths[0] : `${paths.length} 项`;
  if (ctx.dryRun) {
    ctx.emit({ dryRun: true, paths, wouldDelete: paths.length }, (data) => {
      return `将删除 ${preview}（目录会连带内容）；本次未执行。`;
    });
    return 0;
  }

  const confirmed = await ctx.confirm(
    `确认删除 ${preview}？目录会连同其下全部内容一起删除`
  );
  if (!confirmed) {
    ctx.emit({ cancelled: true, paths }, () => '已取消，没有删除任何内容。');
    return 0;
  }

  if (paths.length === 1) {
    const pathname = await ctx.consolePath('/doc');
    await ctx.getClient().request('DELETE', pathname + ctx.query({ path: paths[0] }));
    ctx.emit({ deleted: paths, count: 1 }, () => `已删除 ${paths[0]}`);
    return 0;
  }

  const pathname = await ctx.consolePath('/doc/batch-delete');
  const count = await ctx.getClient().request('POST', pathname, { json: { paths } });
  ctx.emit({ deleted: paths, count }, (data) => `已删除 ${data.count ?? data.deleted.length} 项。`);
  return 0;
}

async function move(ctx) {
  const docPath = readDocPath(ctx);
  const rawTarget = flagString(ctx.flags, 'to', '');
  if (ctx.flags.to === undefined || ctx.flags.to === true) {
    throw new CliError('缺少目标目录', {
      exitCode: EXIT.USAGE,
      hint: '用法：minidocs doc mv <路径> --to <目标目录>；移动到根目录用 --to /'
    });
  }
  const targetDir = normalizeRelative(rawTarget, '目标目录');
  if (ctx.dryRun) {
    ctx.emit({ dryRun: true, path: docPath, targetDir: targetDir || '(根目录)' }, (data) => {
      return `将把 ${data.path} 移动到 ${data.targetDir}；本次未执行。`;
    });
    return 0;
  }
  const pathname = await ctx.consolePath('/doc/move');
  let moved;
  try {
    moved = await ctx.getClient().request('POST', pathname, { json: { path: docPath, targetDir } });
  } catch (error) {
    const missingDir =
      error instanceof CliError &&
      error.apiCode === 40400 &&
      String(error.message).includes('目标目录不存在');
    if (!missingDir || !targetDir) throw error;
    if (!flagBool(ctx.flags, 'mkdir')) {
      throw new CliError(error.message, {
        exitCode: error.exitCode,
        apiCode: error.apiCode,
        httpStatus: error.httpStatus,
        hint: '目标目录不存在；加 --mkdir 让 CLI 自动创建，或先把目录建好。'
      });
    }

    // 目标目录不存在时按需创建（父级由服务端自动补），再移动
    await ctx.getClient().request('POST', await ctx.consolePath('/dir'), { json: { path: targetDir } });
    moved = await ctx.getClient().request('POST', pathname, { json: { path: docPath, targetDir } });
  }
  ctx.emit(moved, (data) => `已移动到 ${data.path}`);
  return 0;
}

async function rename(ctx) {
  const docPath = readDocPath(ctx);
  const name = flagString(ctx.flags, 'name');
  if (!name) {
    throw new CliError('缺少新名字', {
      exitCode: EXIT.USAGE,
      hint: '用法：minidocs doc rename <路径> --name <新名字>'
    });
  }
  if (ctx.dryRun) {
    ctx.emit({ dryRun: true, path: docPath, name }, (data) => {
      return `将把 ${data.path} 改名为 ${data.name}；本次未执行。`;
    });
    return 0;
  }
  const pathname = await ctx.consolePath('/doc/rename');
  const renamed = await ctx.getClient().request('POST', pathname, { json: { path: docPath, name } });
  ctx.emit(renamed, (data) => `已重命名为 ${data.path}`);
  return 0;
}

/** 建目录：服务端会补父级；已存在视作成功（mkdir -p 语义），便于脚本重复执行。 */
async function mkdir(ctx) {
  if (ctx.args.length === 0) {
    throw new CliError('缺少目录路径', {
      exitCode: EXIT.USAGE,
      hint: '用法：doc mkdir <目录> [更多目录…]，例如 doc mkdir 指南/入门'
    });
  }
  const dirs = ctx.args.map((raw) => normalizeRelative(raw, '目录路径'));
  if (ctx.dryRun) {
    ctx.emit({ dryRun: true, dirs, wouldCreate: dirs.length }, (data) => {
      return `将创建 ${data.dirs.length} 个目录：${data.dirs.join('、')}；本次未执行。`;
    });
    return 0;
  }

  const pathname = await ctx.consolePath('/dir');
  const created = [];
  const existed = [];
  for (const dir of dirs) {
    try {
      await ctx.getClient().request('POST', pathname, { json: { path: dir } });
      created.push(dir);
    } catch (error) {
      const already = error instanceof CliError && (error.apiCode === 40901 || /已存在/.test(error.message));
      if (!already) throw error;
      existed.push(dir);
    }
  }

  ctx.emit({ created, existed }, (data) => {
    const lines = [];
    if (data.created.length) lines.push(`已创建：${data.created.join('、')}`);
    if (data.existed.length) lines.push(`已存在，跳过：${data.existed.join('、')}`);
    return lines.join('\n');
  });
  return 0;
}

/** 查编辑锁：诊断 40902 用，看是谁占着、什么时候过期。 */
async function lockState(ctx) {
  const docPath = readDocPath(ctx);
  const pathname = await ctx.consolePath('/lock');
  const state = await ctx.getClient().request('GET', pathname + ctx.query({ path: docPath }));

  ctx.emit(state, (data) => {
    if (!data.locked) return `${docPath} 当前没有编辑锁。`;
    const who = data.nickname ? `${data.nickname}（${data.holder}）` : data.holder;
    const mine = data.mine ? '，就是当前令牌' : '';
    return `${docPath} 被 ${who} 锁定${mine}；${data.expiresAt ?? ''} 自动过期。`;
  });
  return 0;
}

async function unlock(ctx) {
  const docPath = readDocPath(ctx);
  const pathname = await ctx.consolePath('/lock');
  // 先查再删：没有锁时 DELETE 也会成功，但输出「已释放」会让人误以为打断了一次编辑。
  const state = await ctx.getClient().request('GET', pathname + ctx.query({ path: docPath }));
  if (!state?.locked) {
    ctx.emit({ path: docPath, locked: false, unlocked: false }, () => `${docPath} 没有编辑锁，无需释放。`);
    return 0;
  }
  await ctx.getClient().request('DELETE', pathname + ctx.query({ path: docPath }));
  ctx.emit({ path: docPath, locked: false, unlocked: true, holder: state.holder ?? null },
    () => `已释放 ${docPath} 的编辑锁。`);
  return 0;
}

/** 正文来源：--file / --content / --stdin / 管道，四选一。 */
async function readContentInput(ctx, { required }) {
  const file = flagString(ctx.flags, 'file');
  const inline = ctx.flags.content;
  const useStdin = flagBool(ctx.flags, 'stdin');
  const sources = [file ? '--file' : '', inline !== undefined ? '--content' : '', useStdin ? '--stdin' : ''].filter(Boolean);

  if (sources.length > 1) {
    throw new CliError(`正文来源只能选一个：${sources.join('、')}`, { exitCode: EXIT.USAGE });
  }
  if (file) {
    const resolved = path.resolve(ctx.cwd, file);
    try {
      const text = await fsp.readFile(resolved, 'utf8');
      return stripBom(text, ctx);
    } catch (error) {
      throw new CliError(`读不到文件：${resolved}`, {
        exitCode: EXIT.USAGE,
        hint: error.message
      });
    }
  }
  if (inline !== undefined) {
    if (inline === true) {
      throw new CliError('--content 后面要跟文本', {
        exitCode: EXIT.USAGE,
        hint: '文本较长时用 --file，或从管道传入并加 --stdin。'
      });
    }
    return String(inline);
  }
  if (useStdin || !ctx.stdin.isTTY) {
    const chunks = [];
    for await (const chunk of ctx.stdin) chunks.push(Buffer.from(chunk));
    return stripBom(Buffer.concat(chunks).toString('utf8'), ctx);
  }
  if (required) {
    throw new CliError('没有提供正文', {
      exitCode: EXIT.USAGE,
      hint: '用 --file <文件>、--content <文本>，或从管道输入（cat a.md | minidocs doc put ... --stdin）。'
    });
  }
  return undefined;
}

/** UTF-8 BOM 写进知识库会变成正文里的一个不可见字符，读入时就剥掉。 */
function stripBom(text, ctx) {
  if (text.charCodeAt(0) === 0xfeff) {
    ctx.warn('已去掉文件开头的 UTF-8 BOM');
    return text.slice(1);
  }
  return text;
}

function byteLength(text) {
  return Buffer.byteLength(text ?? '', 'utf8');
}
