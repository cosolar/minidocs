import fsp from 'node:fs/promises';
import path from 'node:path';
import { CliError, EXIT } from '../errors.js';
import { flagBool, flagString } from '../args.js';

/**
 * 原始接口逃生门：新接口先在 CLI 里用 api 调通，再决定要不要做成正式命令。
 * 只接受 /api/ 开头的路径，避免被当成任意 URL 代理。
 */
export async function run(ctx) {
  const [rawMethod, pathname] = ctx.args;
  const method = String(rawMethod ?? '').toUpperCase();
  if (!['GET', 'POST', 'PUT', 'DELETE', 'PATCH'].includes(method)) {
    throw new CliError('需要 HTTP 方法', {
      exitCode: EXIT.USAGE,
      hint: '用法：minidocs api <GET|POST|PUT|DELETE> </api/...> [--data <JSON> | --file <文件>]'
    });
  }
  if (!pathname || !pathname.startsWith('/api/')) {
    throw new CliError('路径必须以 /api/ 开头', {
      exitCode: EXIT.USAGE,
      hint: '例如：minidocs api GET /api/me'
    });
  }

  const file = flagString(ctx.flags, 'file');
  const data = flagString(ctx.flags, 'data');
  let json;
  if (file) {
    const text = await fsp.readFile(path.resolve(ctx.cwd, file), 'utf8');
    try {
      json = JSON.parse(text);
    } catch (error) {
      throw new CliError(`--file 不是合法 JSON：${error.message}`, { exitCode: EXIT.USAGE });
    }
  } else if (data !== undefined) {
    try {
      json = JSON.parse(data);
    } catch (error) {
      throw new CliError(`--data 不是合法 JSON：${error.message}`, {
        exitCode: EXIT.USAGE,
        hint: '整个 JSON 用单引号包住，例如 --data \'{"name":"x"}\''
      });
    }
  }

  const client = ctx.getClient();
  const response = await client.request(method, pathname, {
    json,
    raw: true,
    retries: method === 'GET' || flagBool(ctx.flags, 'retry') ? Math.max(1, ctx.retries) : 0
  });

  if (ctx.json) {
    ctx.emit(response.body);
    return 0;
  }
  const body = typeof response.body === 'string' ? response.body : JSON.stringify(response.body, null, 2);
  ctx.info(`HTTP ${response.status}`);
  ctx.info(body);
  return 0;
}
