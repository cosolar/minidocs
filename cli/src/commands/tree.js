import { flagBool, flagNumber } from '../args.js';

export async function run(ctx) {
  const pathname = await ctx.consolePath('/tree');
  // --refresh 先让服务端重建目录缓存：外部改动（Git 拉取、手工拷文件）不会触发自动失效
  const nodes = flagBool(ctx.flags, 'refresh')
    ? await ctx.getClient().request('POST', await ctx.consolePath('/tree/refresh'))
    : await ctx.getClient().request('GET', pathname);
  const depth = flagNumber(ctx.flags, 'depth', Number.POSITIVE_INFINITY);

  ctx.emit(nodes, (data) => {
    const list = Array.isArray(data) ? data : [];
    if (list.length === 0) return '（空知识库）';
    const lines = [];
    renderNodes(list, 0, depth, lines);
    const stats = countNodes(list);
    lines.push('');
    lines.push(`目录 ${stats.dirs} 个，文档 ${stats.docs} 篇，图片 ${stats.images} 张`);
    return lines.join('\n');
  });
  return 0;
}

function renderNodes(nodes, level, maxDepth, lines) {
  if (level >= maxDepth) return;
  for (const node of nodes) {
    const suffix = node.type === 'dir' ? '/' : '';
    lines.push(`${'  '.repeat(level)}${node.name}${suffix}`);
    if (node.type === 'dir' && Array.isArray(node.children) && node.children.length > 0) {
      renderNodes(node.children, level + 1, maxDepth, lines);
    }
  }
}

function countNodes(nodes) {
  const stats = { dirs: 0, docs: 0, images: 0 };
  for (const node of nodes) {
    if (node.type === 'dir') {
      stats.dirs++;
      const child = countNodes(node.children ?? []);
      stats.dirs += child.dirs;
      stats.docs += child.docs;
      stats.images += child.images;
    } else if (node.type === 'image') {
      stats.images++;
    } else {
      stats.docs++;
    }
  }
  return stats;
}
