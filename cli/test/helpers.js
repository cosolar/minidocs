import http from 'node:http';
import { Readable } from 'node:stream';

/**
 * 测试用的假 MiniDocs 服务：按路由表返回 {code,message,data}。
 * 同时记录每次请求，用来断言「加锁 → 读 → 写 → 解锁」这类顺序约束。
 */
export async function startServer(routes = []) {
  const calls = [];
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = Buffer.concat(chunks);
    const call = {
      method: req.method,
      path: url.pathname,
      query: Object.fromEntries(url.searchParams),
      headers: req.headers,
      body
    };
    calls.push(call);

    const route = routes.find(
      (item) => item.method === req.method && (typeof item.path === 'string' ? item.path === url.pathname : item.path.test(url.pathname))
    );

    let result;
    try {
      result = route ? await route.handler(call, url) : { status: 404, json: { code: 40400, message: 'not found', data: null } };
    } catch (error) {
      result = { status: 500, json: { code: 50000, message: error.message, data: null } };
    }

    if (result.raw !== undefined) {
      res.writeHead(result.status ?? 200, result.headers ?? { 'content-type': 'text/html; charset=utf-8' });
      res.end(result.raw);
      return;
    }
    res.writeHead(result.status ?? 200, { 'content-type': 'application/json', ...(result.headers ?? {}) });
    res.end(JSON.stringify(result.json ?? ok(null)));
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  return {
    base,
    calls,
    close: () => new Promise((resolve) => server.close(resolve)),
    find: (method, path) => calls.filter((call) => call.method === method && call.path === path),
    last: (method, path) => {
      const matched = calls.filter((call) => call.method === method && call.path === path);
      return matched[matched.length - 1];
    }
  };
}

export function ok(data) {
  return { code: 0, message: 'ok', data };
}

export function fail(code, message, status = 400) {
  return { status, json: { code, message, data: null } };
}

/** 内存输出流，兼容 ctx 里的 write / isTTY 判断。 */
export function captureStream({ isTTY = false } = {}) {
  let text = '';
  return {
    isTTY,
    write(chunk) {
      text += String(chunk);
      return true;
    },
    get text() {
      return text;
    }
  };
}

export function emptyStdin() {
  const stream = Readable.from([]);
  stream.isTTY = false;
  return stream;
}

export function textStdin(text) {
  const stream = Readable.from([Buffer.from(text, 'utf8')]);
  stream.isTTY = false;
  return stream;
}

/**
 * 解析 multipart/form-data：只实现测试需要的最小路径。
 * @returns {{fields: Record<string,string[]>, files: {field:string,name:string,content:Buffer}[]}}
 */
export function parseMultipart(body, contentType) {
  const match = /boundary=(.+)$/.exec(contentType || '');
  if (!match) return { fields: {}, files: [] };
  const boundary = `--${match[1]}`;
  const parts = body.toString('binary').split(boundary).slice(1, -1);
  const fields = {};
  const files = [];

  for (const part of parts) {
    const trimmed = part.replace(/^\r\n/, '').replace(/\r\n$/, '');
    const separator = trimmed.indexOf('\r\n\r\n');
    if (separator < 0) continue;
    const headerText = trimmed.slice(0, separator);
    const content = Buffer.from(trimmed.slice(separator + 4), 'binary');
    const nameMatch = /name="([^"]*)"/.exec(headerText);
    const fileMatch = /filename="([^"]*)"/.exec(headerText);
    const field = nameMatch ? nameMatch[1] : '';
    if (fileMatch) {
      // 头里的 filename 是 UTF-8 原始字节，binary 串只是中间态
      const filename = Buffer.from(fileMatch[1], 'binary').toString('utf8');
      files.push({ field, name: filename, content });
    } else {
      fields[field] = fields[field] ?? [];
      fields[field].push(content.toString('utf8'));
    }
  }
  return { fields, files };
}
