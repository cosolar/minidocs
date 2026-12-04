import { CliError, EXIT } from './errors.js';

/** 本地路径 → 接口里的相对路径（一律正斜杠）。 */
export function toPosix(input) {
  return String(input).replace(/\\/g, '/');
}

/**
 * 归一化知识库内相对路径：去掉首尾斜杠与 `./`，拒绝 `..`、盘符与非法字符。
 * 空串表示知识库根目录。
 */
export function normalizeRelative(input, label = '路径') {
  if (input === undefined || input === null) return '';
  let value = toPosix(input).trim();
  value = value.replace(/^\.\/+/, '').replace(/^\/+/, '').replace(/\/+$/, '');
  if (value === '' || value === '.') return '';
  const segments = value.split('/');
  for (const segment of segments) {
    if (segment === '' || segment === '.' || segment === '..') {
      throw new CliError(`${label}不合法：${input}`, {
        exitCode: EXIT.USAGE,
        hint: '路径必须是知识库内的相对路径，不能包含 .. 或空目录段。'
      });
    }
    if (/[:*?"<>|]/.test(segment) || /[\u0000-\u001f]/.test(segment)) {
      throw new CliError(`${label}包含非法字符：${input}`, {
        exitCode: EXIT.USAGE,
        hint: '名称不能包含 : * ? " < > | 或控制字符。'
      });
    }
  }
  return segments.join('/');
}

/** 用 / 拼接若干相对路径，自动忽略空段。 */
export function joinRelative(...parts) {
  return parts
    .filter((part) => part !== undefined && part !== null && String(part).trim() !== '')
    .map((part) => toPosix(part).replace(/^\/+|\/+$/g, ''))
    .filter(Boolean)
    .join('/');
}

export function basename(relative) {
  const normalized = toPosix(relative).replace(/\/+$/, '');
  const index = normalized.lastIndexOf('/');
  return index < 0 ? normalized : normalized.slice(index + 1);
}

export function dirname(relative) {
  const normalized = toPosix(relative).replace(/\/+$/, '');
  const index = normalized.lastIndexOf('/');
  return index < 0 ? '' : normalized.slice(0, index);
}

/** 文件所在的目录层级（不含文件名），与服务端 checkDepth 的口径一致。 */
export function fileDirDepth(relative) {
  const normalized = normalizeRelative(relative);
  if (!normalized) return 0;
  return normalized.split('/').length - 1;
}

/** 文档引用 `assets/xxx.png` 时需要的相对前缀：根目录文档为空，子目录按层数补 ../。 */
export function assetPrefixForDoc(docPath) {
  const depth = fileDirDepth(docPath);
  return depth > 0 ? '../'.repeat(depth) : '';
}

/**
 * 终端表格用的显示宽度：CJK / 全角字符按 2 列算，否则中文列会全部错位。
 */
export function displayWidth(text) {
  let width = 0;
  for (const char of String(text)) {
    const code = char.codePointAt(0);
    const wide =
      (code >= 0x1100 && code <= 0x115f) ||
      (code >= 0x2e80 && code <= 0xa4cf) ||
      (code >= 0xac00 && code <= 0xd7a3) ||
      (code >= 0xf900 && code <= 0xfaff) ||
      (code >= 0xfe10 && code <= 0xfe19) ||
      (code >= 0xfe30 && code <= 0xfe6f) ||
      (code >= 0xff00 && code <= 0xff60) ||
      (code >= 0xffe0 && code <= 0xffe6) ||
      (code >= 0x1f300 && code <= 0x1f64f) ||
      (code >= 0x1f900 && code <= 0x1f9ff) ||
      (code >= 0x20000 && code <= 0x3fffd);
    width += wide ? 2 : 1;
  }
  return width;
}

export function padDisplay(text, width) {
  const value = String(text ?? '');
  return value + ' '.repeat(Math.max(0, width - displayWidth(value)));
}

/** 按显示宽度截断，超出用 … 收尾；不会把一个全角字符切一半。 */
export function truncateDisplay(text, width) {
  const value = String(text ?? '');
  if (displayWidth(value) <= width) return value;
  let result = '';
  let used = 0;
  for (const char of value) {
    const charWidth = displayWidth(char);
    if (used + charWidth > Math.max(0, width - 1)) break;
    result += char;
    used += charWidth;
  }
  return result + '…';
}
