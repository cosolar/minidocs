/**
 * 极简参数解析：不引依赖，规则只有三条。
 *
 * 1. `--key value` 与 `--key=value` 等价；布尔参数（见 BOOLEAN_FLAGS）永远不吃下一个参数。
 * 2. `--` 之后全部当位置参数，用来传以 `-` 开头的文档路径。
 * 3. 未知的 `--xxx` 直接报错（而不是忽略）——`--targt` 这种笔误如果被吞掉，
 *    导入就会落到知识库根目录，事后很难发现。
 */

export const BOOLEAN_FLAGS = new Set([
  'json', 'yes', 'dry-run', 'force', 'raw', 'meta', 'quiet', 'verbose', 'help', 'version',
  'stdin', 'flatten', 'no-verify', 'create', 'verify', 'all', 'use', 'retry', 'no-color', 'mkdir',
  'refresh', 'clear-description', 'clear-tags'
]);

/** 所有命令认识的长参数（拼错即报错）。新增命令时记得补这里。 */
export const KNOWN_FLAGS = new Set([
  ...BOOLEAN_FLAGS,
  'base', 'token', 'org', 'kb', 'out', 'file', 'content', 'name', 'to', 'target',
  'description', 'visibility', 'tags', 'source-type', 'page', 'size', 'keyword', 'depth',
  'batch-size', 'max-bytes', 'max-depth', 'retries', 'timeout', 'data', 'form', 'doc', 'role'
]);

const GROUPS = new Set(['org', 'kb', 'doc', 'asset']);

function normalizeKey(key) {
  return key.replace(/[A-Z]/g, (ch) => '-' + ch.toLowerCase());
}

function coerce(value) {
  if (value === 'true') return true;
  if (value === 'false') return false;
  return value;
}

/**
 * @param {string[]} argv
 * @returns {{flags: Record<string, string|boolean>, positionals: string[], errors: string[]}}
 */
export function parseArgv(argv) {
  const flags = {};
  const positionals = [];
  const errors = [];
  let endOfFlags = false;

  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];

    if (endOfFlags) {
      positionals.push(token);
      continue;
    }
    if (token === '--') {
      endOfFlags = true;
      continue;
    }
    if (token === '-h') {
      flags.help = true;
      continue;
    }
    if (token === '-V') {
      flags.version = true;
      continue;
    }
    if (token === '-y') {
      flags.yes = true;
      continue;
    }
    if (token === '-j') {
      flags.json = true;
      continue;
    }

    if (token.startsWith('--')) {
      const body = token.slice(2);
      if (!body) {
        errors.push('参数 -- 之后应跟内容');
        continue;
      }
      const eq = body.indexOf('=');
      const key = normalizeKey(eq >= 0 ? body.slice(0, eq) : body);
      if (!KNOWN_FLAGS.has(key)) {
        errors.push(`未知参数 --${key}`);
        continue;
      }
      if (eq >= 0) {
        flags[key] = coerce(body.slice(eq + 1));
        continue;
      }
      if (BOOLEAN_FLAGS.has(key)) {
        flags[key] = true;
        continue;
      }
      const next = argv[i + 1];
      // 值允许以单个 - 开头（例如 --content 的 Markdown 列表），但不吞下一个长参数
      if (next !== undefined && !next.startsWith('--') && !['-h', '-V', '-y', '-j'].includes(next)) {
        flags[key] = next;
        i++;
      } else {
        flags[key] = true;
      }
      continue;
    }

    if (token.startsWith('-') && token.length > 1) {
      errors.push(`未知参数 ${token}`);
      continue;
    }
    positionals.push(token);
  }

  return { flags, positionals, errors };
}

/**
 * `doc put a.md` → command 'doc.put'，args ['a.md']；
 * `import ./资料` → command 'import'，args ['./资料']。
 */
export function resolveCommand(positionals) {
  if (positionals.length === 0) {
    return { command: 'help', args: [] };
  }
  const [first, second, ...rest] = positionals;
  if (GROUPS.has(first)) {
    return { command: `${first}.${second ?? 'help'}`, args: rest };
  }
  return { command: first, args: positionals.slice(1) };
}

export function flagString(flags, key, fallback = undefined) {
  const value = flags[key];
  return typeof value === 'string' && value.length > 0 ? value : fallback;
}

export function flagBool(flags, key) {
  const value = flags[key];
  if (value === undefined) return false;
  if (typeof value === 'boolean') return value;
  return !['false', '0', ''].includes(String(value).toLowerCase());
}

export function flagNumber(flags, key, fallback) {
  const value = flags[key];
  if (value === undefined || value === true || value === false) return fallback;
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return parsed;
}
