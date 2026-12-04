import fs from 'node:fs/promises';
import path from 'node:path';

/** 源目录里直接忽略的目录：版本库、依赖、编辑器缓存。 */
export const SKIP_DIRS = new Set([
  '.git', '.svn', '.hg', 'node_modules', '.idea', '.vscode', '.obsidian', '__pycache__', '.Trash'
]);

/** 系统/临时文件。 */
export const SKIP_FILES = new Set(['.DS_Store', 'Thumbs.db', 'desktop.ini', '.minidocs.json']);

export const DOC_EXTENSIONS = new Set(['.md', '.markdown']);

export const IMAGE_EXTENSIONS = new Set([
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg', '.avif', '.bmp', '.ico'
]);

/** 服务端名称规则的前置检查：与其让整批导入逐条失败，不如在本地就说清楚。 */
const ILLEGAL_NAME = /[\\/:*?"<>|]/;
const CONTROL_CHAR = /[\u0000-\u001f\u007f]/;
const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;

export function classifyFile(name) {
  const lower = name.toLowerCase();
  for (const ext of DOC_EXTENSIONS) {
    if (lower.endsWith(ext)) return 'doc';
  }
  for (const ext of IMAGE_EXTENSIONS) {
    if (lower.endsWith(ext)) return 'image';
  }
  return 'other';
}

export function isZip(name) {
  return name.toLowerCase().endsWith('.zip');
}

/**
 * 上传时的 MIME 类型。服务端的图片校验会看 part 的 Content-Type，
 * 不显式给就会变成 application/octet-stream 而被拒。
 */
const MIME_TYPES = {
  '.md': 'text/markdown; charset=utf-8',
  '.markdown': 'text/markdown; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.avif': 'image/avif',
  '.bmp': 'image/bmp',
  '.ico': 'image/x-icon'
};

export function mimeTypeFor(name) {
  const lower = String(name).toLowerCase();
  const index = lower.lastIndexOf('.');
  return index < 0 ? 'application/octet-stream' : MIME_TYPES[lower.slice(index)] ?? 'application/octet-stream';
}

/** 返回不合法的原因；合法返回空串。 */
export function nameProblem(name) {
  if (!name) return '名称为空';
  if (name.startsWith('.')) return '以 . 开头的隐藏文件';
  if (name.length > 120) return '名称超过 120 个字符';
  if (ILLEGAL_NAME.test(name)) return '名称包含非法字符 / \\ : * ? " < > |';
  if (CONTROL_CHAR.test(name)) return '名称包含控制字符';
  if (name.endsWith('.') || name.endsWith(' ')) return '名称以点或空格结尾';
  if (WINDOWS_RESERVED.test(name)) return '使用了系统保留名';
  return '';
}

/**
 * 遍历源目录。返回的文件 `rel` 相对传入目录本身（不含最外层目录名），
 * 最外层目录是否保留由 import 决定。
 *
 * 只收 Markdown 与图片：服务端对其它类型本来也是「跳过」，在本地先筛掉可以少传
 * 一堆二进制。跳过的条目带原因返回，方便用户核对是不是误伤。
 */
export async function walkDirectory(root) {
  const files = [];
  const skipped = [];
  const stack = [{ abs: root, rel: '' }];

  while (stack.length > 0) {
    const current = stack.pop();
    let entries;
    try {
      entries = await fs.readdir(current.abs, { withFileTypes: true });
    } catch (error) {
      skipped.push({ path: current.rel || '.', reason: `目录不可读：${error.message}` });
      continue;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name, 'zh'));

    for (const entry of entries) {
      const rel = current.rel ? `${current.rel}/${entry.name}` : entry.name;
      const abs = path.join(current.abs, entry.name);

      if (entry.isSymbolicLink()) {
        skipped.push({ path: rel, reason: '符号链接（可能指向目录外，未跟随）' });
        continue;
      }
      if (entry.isDirectory()) {
        if (SKIP_DIRS.has(entry.name)) {
          skipped.push({ path: `${rel}/`, reason: '系统目录' });
          continue;
        }
        stack.push({ abs, rel });
        continue;
      }
      if (!entry.isFile()) {
        skipped.push({ path: rel, reason: '不是普通文件' });
        continue;
      }
      if (SKIP_FILES.has(entry.name)) {
        skipped.push({ path: rel, reason: '系统文件' });
        continue;
      }
      const problem = nameProblem(entry.name);
      if (problem) {
        skipped.push({ path: rel, reason: problem });
        continue;
      }
      const kind = classifyFile(entry.name);
      if (kind === 'other') {
        skipped.push({
          path: rel,
          reason: isZip(entry.name) ? '压缩包请单独作为 import 参数传入' : '不支持的文件类型（只导入 .md 与图片）'
        });
        continue;
      }
      const stat = await fs.stat(abs);
      files.push({ abs, name: entry.name, rel, size: stat.size, kind });
    }
  }

  files.sort((a, b) => a.rel.localeCompare(b.rel, 'zh'));
  skipped.sort((a, b) => a.path.localeCompare(b.path, 'zh'));
  return { files, skipped };
}

/**
 * 按「条目数」和「原始体积」切批。两个上限任一触顶就开新批；
 * 单文件超过体积上限时仍然独占一批，交给服务端按类型上限裁决。
 */
export function planBatches(items, { maxFiles = 500, maxBytes = 30 * 1024 * 1024 } = {}) {
  const batches = [];
  let current = [];
  let bytes = 0;

  const flush = () => {
    if (current.length > 0) {
      batches.push({ items: current, bytes });
      current = [];
      bytes = 0;
    }
  };

  for (const item of items) {
    if (current.length > 0 && (current.length >= maxFiles || bytes + item.size > maxBytes)) {
      flush();
    }
    current.push(item);
    bytes += item.size;
  }
  flush();
  return batches;
}
