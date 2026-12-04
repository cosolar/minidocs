import { parseArgv, resolveCommand } from './args.js';
import { createContext, VERSION } from './context.js';
import { CliError, EXIT } from './errors.js';
import { helpText } from './help.js';
import * as auth from './commands/auth.js';
import * as org from './commands/org.js';
import * as kb from './commands/kb.js';
import * as tree from './commands/tree.js';
import * as doc from './commands/doc.js';
import * as importCommand from './commands/import.js';
import * as asset from './commands/asset.js';
import * as api from './commands/api.js';
import * as search from './commands/search.js';

const HANDLERS = {
  login: auth.login,
  logout: auth.logout,
  whoami: auth.whoami,
  org: org.run,
  kb: kb.run,
  tree: tree.run,
  doc: doc.run,
  import: importCommand.run,
  asset: asset.run,
  api: api.run,
  search: search.run
};

/** 这些参数必须带值；`--target` 单独出现时如果按布尔吞掉，会把内容导到根目录。 */
const VALUE_REQUIRED = new Set([
  'base', 'token', 'org', 'kb', 'out', 'file', 'content', 'name', 'to', 'target',
  'description', 'visibility', 'tags', 'source-type', 'page', 'size', 'keyword', 'depth',
  'batch-size', 'max-bytes', 'max-depth', 'retries', 'timeout', 'data', 'form', 'doc', 'role'
]);

/**
 * 命令入口。io 可注入，测试里用来接管 stdin/stdout 与环境变量。
 * @returns {Promise<number>} 退出码
 */
export async function main(argv, io = {}) {
  const streams = {
    env: io.env ?? process.env,
    cwd: io.cwd ?? process.cwd(),
    stdin: io.stdin ?? process.stdin,
    stdout: io.stdout ?? process.stdout,
    stderr: io.stderr ?? process.stderr
  };
  const parsed = parseArgv(argv);

  if (parsed.flags.version) {
    streams.stdout.write(`minidocs ${VERSION}\n`);
    return EXIT.OK;
  }

  if (parsed.errors.length > 0) {
    for (const message of parsed.errors) streams.stderr.write(`错误: ${message}\n`);
    streams.stderr.write('执行 minidocs --help 查看用法。\n');
    return EXIT.USAGE;
  }

  const missingValues = [...VALUE_REQUIRED].filter((key) => parsed.flags[key] === true);
  if (missingValues.length > 0) {
    for (const key of missingValues) streams.stderr.write(`错误: 参数 --${key} 需要一个值\n`);
    streams.stderr.write('执行 minidocs --help 查看用法。\n');
    return EXIT.USAGE;
  }

  const { command, args } = resolveCommand(parsed.positionals);
  if (parsed.flags.help || command === 'help') {
    streams.stdout.write(helpText());
    return EXIT.OK;
  }

  const group = command.split('.')[0];
  const handler = HANDLERS[group];
  if (!handler) {
    if (parsed.flags.json) {
      streams.stdout.write(
        JSON.stringify(
          { ok: false, command, error: { message: `未知命令：${command}`, exitCode: EXIT.USAGE } },
          null,
          2
        ) + '\n'
      );
    } else {
      streams.stderr.write(`错误: 未知命令 ${command}\n执行 minidocs --help 查看用法。\n`);
    }
    return EXIT.USAGE;
  }

  const ctx = createContext({ command, args, flags: parsed.flags, ...streams });
  try {
    const code = await handler(ctx);
    return typeof code === 'number' ? code : EXIT.OK;
  } catch (error) {
    return report(ctx, error);
  }
}

function report(ctx, error) {
  if (error instanceof CliError) {
    if (ctx.json) {
      const payload = {
        ok: false,
        command: ctx.command,
        error: {
          message: error.message,
          exitCode: error.exitCode,
          apiCode: error.apiCode || undefined,
          httpStatus: error.httpStatus || undefined,
          hint: error.hint || undefined,
          details: error.details
        }
      };
      if (ctx.warnings.length) payload.warnings = ctx.warnings;
      ctx.stdout.write(JSON.stringify(payload, null, 2) + '\n');
    } else {
      ctx.stderr.write(`错误: ${error.message}\n`);
      if (error.hint) ctx.stderr.write(`提示: ${error.hint}\n`);
    }
    return error.exitCode;
  }

  if (ctx.verbose && error?.stack) {
    ctx.stderr.write(error.stack + '\n');
  } else {
    ctx.stderr.write(`错误: ${error?.message ?? String(error)}\n`);
  }
  return EXIT.ERROR;
}
