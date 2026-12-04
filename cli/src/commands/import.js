import fsp from 'node:fs/promises';
import path from 'node:path';
import { CliError, EXIT } from '../errors.js';
import { flagBool, flagNumber, flagString } from '../args.js';
import { basename, fileDirDepth, joinRelative, normalizeRelative } from '../paths.js';
import { classifyFile, isZip, mimeTypeFor, planBatches, walkDirectory } from '../scan.js';

const DEFAULT_BATCH_FILES = 500;
const DEFAULT_BATCH_BYTES = 30 * 1024 * 1024;
const IMPORT_TIMEOUT_MS = 10 * 60 * 1000;

export async function run(ctx) {
  const inputs = ctx.args;
  if (inputs.length === 0) {
    throw new CliError('缺少要导入的目录或文件', {
      exitCode: EXIT.USAGE,
      hint: '用法：minidocs import <目录|zip|文件...> [--target 子目录] [--dry-run]'
    });
  }

  const org = await ctx.requireOrg();
  const kb = await ctx.requireKb();
  const target = normalizeRelative(flagString(ctx.flags, 'target', ''), '目标目录');
  const keepRoot = !flagBool(ctx.flags, 'flatten');
  const maxDepth = flagNumber(ctx.flags, 'max-depth', 6);
  const maxFiles = Math.max(1, flagNumber(ctx.flags, 'batch-size', DEFAULT_BATCH_FILES));
  const maxBatchBytes = Math.max(1024, flagNumber(ctx.flags, 'max-bytes', DEFAULT_BATCH_BYTES));

  const items = [];
  const sources = [];
  const clientSkipped = [];
  const clientFailed = [];

  for (const input of inputs) {
    const abs = path.resolve(ctx.cwd, input);
    let stat;
    try {
      stat = await fsp.stat(abs);
    } catch (error) {
      throw new CliError(`找不到输入：${input}`, { exitCode: EXIT.USAGE, hint: error.message });
    }

    if (stat.isDirectory()) {
      const rootName = basename(abs);
      const walked = await walkDirectory(abs);
      for (const skipped of walked.skipped) {
        clientSkipped.push({ path: joinRelative(rootName, skipped.path), reason: skipped.reason });
      }
      for (const file of walked.files) {
        const rel = keepRoot ? joinRelative(rootName, file.rel) : file.rel;
        items.push({ ...file, rel, source: input });
      }
      sources.push({ input, type: 'dir', files: walked.files.length, root: keepRoot ? rootName : null });
      if (walked.files.length === 0) ctx.warn(`目录里没有可导入的 Markdown 或图片：${input}`);
      continue;
    }

    if (!stat.isFile()) {
      clientFailed.push({ path: input, reason: '不是普通文件或目录' });
      continue;
    }

    const name = basename(abs);
    if (isZip(name)) {
      items.push({ abs, name, rel: name, size: stat.size, kind: 'zip', source: input });
      sources.push({ input, type: 'zip', files: 1, root: name });
      if (!keepRoot) ctx.warn('--flatten 对 zip 无效：压缩包总是按自身结构解压');
      continue;
    }

    const kind = classifyFile(name);
    if (kind === 'other') {
      throw new CliError(`不支持的文件类型：${name}`, {
        exitCode: EXIT.USAGE,
        hint: '只支持 .md / .markdown、图片，或 .zip 压缩包。'
      });
    }
    items.push({ abs, name, rel: name, size: stat.size, kind, source: input });
    sources.push({ input, type: 'file', files: 1, root: null });
  }

  // 深度超限在本地先拦下来：服务端会逐条失败，错误散在 messages 里，很难和源目录对上
  const usable = [];
  for (const item of items) {
    if (item.kind === 'zip') {
      usable.push(item);
      continue;
    }
    const depth = fileDirDepth(joinRelative(target, item.rel));
    if (depth > maxDepth) {
      clientFailed.push({ path: item.rel, reason: `目录层级 ${depth} 层，超过上限 ${maxDepth}` });
      continue;
    }
    usable.push(item);
  }

  const batches = planBatches(usable, { maxFiles, maxBytes: maxBatchBytes });
  const totalBytes = usable.reduce((sum, item) => sum + (item.size ?? 0), 0);

  if (ctx.dryRun) {
    const preview = {
      dryRun: true,
      org,
      kb,
      target: target || '(根目录)',
      sources,
      totals: {
        files: usable.length,
        bytes: totalBytes,
        batches: batches.length,
        clientSkipped: clientSkipped.length,
        clientFailed: clientFailed.length
      },
      batches: batches.map((batch, index) => ({
        index: index + 1,
        files: batch.items.length,
        bytes: batch.bytes
      })),
      clientSkippedSamples: clientSkipped.slice(0, 50),
      clientFailed
    };
    ctx.emit(preview, () => renderPlan(preview, sources, clientSkipped, clientFailed));
    return 0;
  }

  if (usable.length === 0) {
    const empty = {
      org,
      kb,
      target: target || '',
      sources,
      totals: { files: 0, bytes: 0, imported: 0, skipped: 0, failed: 0, clientFailed: clientFailed.length },
      batches: [],
      messages: [],
      clientSkipped: clientSkipped.slice(0, 100),
      clientFailed
    };
    ctx.emit(empty, () => renderSummary(empty, clientSkipped));
    return clientFailed.length > 0 ? EXIT.PARTIAL : 0;
  }

  const importPath = `/api/console/${encodeURIComponent(org)}/kbs/${encodeURIComponent(kb)}/import`;
  // 大包解压需要时间，默认给 10 分钟；用户显式 --timeout 时尊重用户的设置
  const importTimeout = ctx.flags.timeout !== undefined ? ctx.timeoutMs : IMPORT_TIMEOUT_MS;
  const client = ctx.clientFor({
    retries: ctx.flags.retries !== undefined ? ctx.retries : 3,
    timeoutMs: Math.max(ctx.timeoutMs, importTimeout)
  });

  const totals = { files: 0, bytes: 0, imported: 0, skipped: 0, failed: 0, clientFailed: clientFailed.length };
  const messages = [];
  const batchResults = [];
  let fatal = null;

  for (let index = 0; index < batches.length; index++) {
    const batch = batches[index];
    // 单批只带本批文件；paths 与 files 必须同序，用来还原各自所在的子目录
    const form = new FormData();
    for (const item of batch.items) {
      const buffer = await fsp.readFile(item.abs);
      form.append('files', new Blob([buffer], { type: mimeTypeFor(item.name) }), basename(item.rel));
    }
    if (batch.items.some((item) => item.kind !== 'zip')) {
      form.append('paths', JSON.stringify(batch.items.map((item) => item.rel)));
    }
    if (target) form.append('targetDir', target);

    try {
      const result = await client.request('POST', importPath, { form });
      const imported = Number(result?.imported ?? 0);
      const skipped = Number(result?.skipped ?? 0);
      const failed = Number(result?.failed ?? 0);
      const batchMessages = Array.isArray(result?.messages) ? result.messages : [];

      totals.files += batch.items.length;
      totals.bytes += batch.bytes;
      totals.imported += imported;
      totals.skipped += skipped;
      totals.failed += failed;
      messages.push(...batchMessages);

      batchResults.push({
        index: index + 1,
        files: batch.items.length,
        bytes: batch.bytes,
        imported,
        skipped,
        failed,
        messages: batchMessages
      });
      ctx.log(
        `[${index + 1}/${batches.length}] ${batch.items.length} 个文件 / ${formatBytes(batch.bytes)} → ` +
          `导入 ${imported}，跳过 ${skipped}，失败 ${failed}`
      );
    } catch (error) {
      if (!(error instanceof CliError)) throw error;
      totals.files += batch.items.length;
      totals.bytes += batch.bytes;
      totals.failed += batch.items.length;
      const reason = `第 ${index + 1} 批整体失败：${error.message}`;
      messages.push(reason);
      batchResults.push({
        index: index + 1,
        files: batch.items.length,
        bytes: batch.bytes,
        imported: 0,
        skipped: 0,
        failed: batch.items.length,
        messages: [reason],
        error: {
          message: error.message,
          apiCode: error.apiCode,
          httpStatus: error.httpStatus,
          hint: error.hint
        }
      });
      ctx.warn(reason);

      // 认证 / 权限 / 库不存在：后续批次没有意义，直接停
      if ([EXIT.AUTH, EXIT.FORBIDDEN, EXIT.NOT_FOUND].includes(error.exitCode)) {
        fatal = error;
        break;
      }
    }
  }

  const summary = {
    org,
    kb,
    target: target || '',
    sources,
    totals,
    batches: batchResults,
    messages: messages.slice(0, 500),
    clientSkipped: clientSkipped.slice(0, 100),
    clientSkippedCount: clientSkipped.length,
    clientFailed
  };

  ctx.emit(summary, (data) => renderSummary(data, clientSkipped));

  if (fatal) {
    throw new CliError(`导入中止：${fatal.message}`, {
      exitCode: fatal.exitCode,
      apiCode: fatal.apiCode,
      httpStatus: fatal.httpStatus,
      hint: fatal.hint,
      details: { totals }
    });
  }
  return totals.failed > 0 || clientFailed.length > 0 ? EXIT.PARTIAL : 0;
}

function renderPlan(preview, sources, clientSkipped, clientFailed) {
  const lines = [];
  for (const source of sources) {
    const type = source.type === 'dir' ? '目录' : source.type === 'zip' ? '压缩包' : '文件';
    lines.push(`源：${source.input}（${type}，${source.files} 个文件）`);
  }
  lines.push(`目标：${preview.target}`);
  lines.push(
    `计划：${preview.totals.files} 个文件 / ${formatBytes(preview.totals.bytes)} / ${preview.totals.batches} 批`
  );
  if (clientSkipped.length > 0) lines.push(`客户端跳过：${clientSkipped.length} 项（${reasonSummary(clientSkipped)}）`);
  if (clientFailed.length > 0) lines.push(`无法导入：${clientFailed.length} 项`);
  lines.push('本次为 --dry-run，没有写入任何内容。');
  return lines.join('\n');
}

function renderSummary(summary, clientSkipped) {
  const lines = [];
  lines.push(
    `完成：导入 ${summary.totals.imported}，服务端跳过 ${summary.totals.skipped}，` +
      `失败 ${summary.totals.failed}${summary.totals.clientFailed ? `，客户端拦截 ${summary.totals.clientFailed}` : ''}`
  );
  const clientTotal = summary.clientSkippedCount ?? clientSkipped.length;
  if (clientTotal > 0) lines.push(`客户端跳过 ${clientTotal} 项（${reasonSummary(clientSkipped)}）`);

  const failures = [];
  for (const batch of summary.batches) {
    for (const message of batch.messages ?? []) {
      if (message.includes('失败')) failures.push(message);
    }
  }
  if (summary.clientFailed?.length) {
    for (const item of summary.clientFailed.slice(0, 20)) failures.push(`${item.path} - ${item.reason}`);
  }
  if (failures.length > 0) {
    lines.push('');
    lines.push('失败清单（同名重导是幂等的，修正后可只重导这些）：');
    for (const message of failures.slice(0, 30)) lines.push(`  - ${message}`);
    if (failures.length > 30) lines.push(`  …… 其余 ${failures.length - 30} 条见 --json 输出`);
  }
  return lines.join('\n');
}

function reasonSummary(skipped) {
  const counts = new Map();
  for (const item of skipped) {
    const reason = item.reason.replace(/：.*$/, '');
    counts.set(reason, (counts.get(reason) ?? 0) + 1);
  }
  return [...counts.entries()].map(([reason, count]) => `${reason} ${count}`).join('，');
}

export function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  return `${value >= 10 || unit === 0 ? Math.round(value) : value.toFixed(1)} ${units[unit]}`;
}
