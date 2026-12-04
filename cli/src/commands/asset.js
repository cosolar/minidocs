import fsp from 'node:fs/promises';
import path from 'node:path';
import { CliError, EXIT } from '../errors.js';
import { flagString } from '../args.js';
import { assetPrefixForDoc, basename, fileDirDepth, normalizeRelative } from '../paths.js';
import { classifyFile, mimeTypeFor } from '../scan.js';

export async function run(ctx) {
  const sub = ctx.command.split('.')[1];
  if (sub !== 'upload' && sub !== 'up') {
    throw new CliError(`asset 没有子命令 ${sub}`, {
      exitCode: EXIT.USAGE,
      hint: '可用：minidocs asset upload <图片> [--doc 文档路径]'
    });
  }

  const input = ctx.args[0];
  if (!input) {
    throw new CliError('缺少图片文件', {
      exitCode: EXIT.USAGE,
      hint: '用法：minidocs asset upload ./cover.png [--doc 指南/入门.md]'
    });
  }
  const abs = path.resolve(ctx.cwd, input);
  let stat;
  try {
    stat = await fsp.stat(abs);
  } catch (error) {
    throw new CliError(`找不到图片：${input}`, { exitCode: EXIT.USAGE, hint: error.message });
  }
  if (!stat.isFile()) {
    throw new CliError(`不是文件：${input}`, { exitCode: EXIT.USAGE });
  }
  const name = basename(abs);
  if (classifyFile(name) !== 'image') {
    throw new CliError(`不是支持的图片类型：${name}`, {
      exitCode: EXIT.USAGE,
      hint: '支持 png / jpg / jpeg / gif / webp / svg / avif / bmp / ico。'
    });
  }

  if (ctx.dryRun) {
    ctx.emit({ dryRun: true, file: abs, size: stat.size }, (data) => {
      return `将上传 ${data.file}（${data.size} 字节）；本次未执行。`;
    });
    return 0;
  }

  const pathname = await ctx.consolePath('/upload');
  const form = new FormData();
  form.append('file', new Blob([await fsp.readFile(abs)], { type: mimeTypeFor(name) }), name);
  const result = await ctx.getClient().request('POST', pathname, { form });
  const stored = result?.path ?? '';

  const docPathRaw = flagString(ctx.flags, 'doc');
  const docPath = docPathRaw ? normalizeRelative(docPathRaw, '文档路径') : '';
  const prefix = docPath ? assetPrefixForDoc(docPath) : '';
  const markdown = `![](${prefix}${stored})`;

  ctx.emit(
    {
      path: stored,
      size: stat.size,
      markdown,
      doc: docPath || null,
      note: docPath
        ? `文档在 ${fileDirDepth(docPath)} 层目录下，引用前缀 ${prefix || '(无)'}`
        : '未指定 --doc，按根目录文档给出引用路径'
    },
    (data) => {
      return `已上传：${data.path}\nMarkdown：${data.markdown}\n${data.note}`;
    }
  );
  return 0;
}
