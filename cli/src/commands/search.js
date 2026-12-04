import { CliError, EXIT } from '../errors.js';
import { flagNumber, flagString } from '../args.js';
import { truncateDisplay } from '../paths.js';

/**
 * 全文检索。改文档前先搜一下路径，比在树里逐层翻更省事；
 * `--kb` 只做「把 slug 换成 kbId」这一件事，搜索本身是服务端决定可见范围。
 */
export async function run(ctx) {
  const query = ctx.args.join(' ').trim();
  if (!query) {
    throw new CliError('缺少搜索关键词', {
      exitCode: EXIT.USAGE,
      hint: '用法：minidocs search <关键词> [--kb <slug>] [--page 1] [--size 20]'
    });
  }

  let kbId;
  const kbSlug = flagString(ctx.flags, 'kb', '');
  if (kbSlug) {
    const org = await ctx.requireOrg();
    const detail = await ctx.getClient().request(
      'GET',
      `/api/console/${encodeURIComponent(org)}/kbs/${encodeURIComponent(kbSlug)}`
    );
    kbId = detail?.id;
    if (!kbId) {
      throw new CliError(`知识库 ${kbSlug} 没有返回 id，无法限定搜索范围`, { exitCode: EXIT.ERROR });
    }
  }

  const page = flagNumber(ctx.flags, 'page', 1);
  const size = flagNumber(ctx.flags, 'size', 20);
  const result = await ctx.getClient().request(
    'GET',
    `/api/search${ctx.query({ q: query, kbId, page, size })}`
  );

  ctx.emit(result, (data) => {
    const rows = Array.isArray(data?.list) ? data.list : [];
    if (rows.length === 0) {
      return (
        `没有找到与「${query}」匹配的文档。\n` +
        '注意：/api/search 按门户可见范围执行（令牌不会扩大范围），未发布库的文档不会出现在结果里；' +
        '定位这类库请用 tree 或 doc get。'
      );
    }
    const lines = [];
    for (const hit of rows) {
      lines.push(`${hit.kbName ?? hit.kbId}  ${hit.path}`);
      if (hit.title) lines.push(`  ${hit.title}`);
      if (hit.snippet) lines.push(`  ${truncateDisplay(String(hit.snippet).replace(/\s+/g, ' ').trim(), 120)}`);
    }
    lines.push('');
    lines.push(`共 ${data?.total ?? rows.length} 条（第 ${data?.page ?? page} 页，每页 ${data?.size ?? size}）`);
    return lines.join('\n');
  });
  return 0;
}
