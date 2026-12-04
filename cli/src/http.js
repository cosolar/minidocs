import { CliError, EXIT, exitCodeForApi, hintForApi } from './errors.js';

const RETRYABLE_STATUS = new Set([429, 500, 502, 503, 504]);
const DEFAULT_BACKOFF = [5000, 15000, 30000];

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function errorCodeOf(payload) {
  return payload && typeof payload.code === 'number' ? payload.code : 0;
}

/**
 * 薄 HTTP 客户端：只做 MiniDocs 的三件事 —— 拼地址、带令牌、把 {code,message,data} 拆开。
 *
 * 重试只针对「网络错误 / 429 / 5xx」，4xx 一律不重试：400/403/404/413 重试也不会成功，
 * 盲目重试只会放大错误。导入是同名覆盖语义，重试是幂等的。
 */
export class ApiClient {
  constructor({
    base,
    token,
    timeoutMs = 60000,
    retries = 0,
    backoffMs = DEFAULT_BACKOFF,
    verbose = false,
    log = () => {}
  }) {
    this.base = String(base || '').replace(/\/+$/, '');
    this.token = token || '';
    this.timeoutMs = timeoutMs;
    this.retries = retries;
    this.backoffMs = backoffMs;
    this.verbose = verbose;
    this.log = log;
  }

  url(pathname) {
    const suffix = pathname.startsWith('/') ? pathname : `/${pathname}`;
    return this.base + suffix;
  }

  /**
   * @param {string} method
   * @param {string} pathname 以 /api/... 开头
   * @param {{json?: unknown, form?: FormData, timeoutMs?: number, retries?: number, raw?: boolean}} [options]
   */
  async request(method, pathname, options = {}) {
    const url = this.url(pathname);
    const retries = options.retries ?? this.retries;
    const timeoutMs = options.timeoutMs ?? this.timeoutMs;
    let attempt = 0;

    for (;;) {
      const started = Date.now();
      let response;
      try {
        response = await this.#send(method, url, options, timeoutMs);
      } catch (error) {
        const isTimeout = error?.name === 'TimeoutError' || error?.name === 'AbortError';
        if (attempt < retries) {
          const delay = this.#backoff(attempt);
          this.log(`请求失败（${isTimeout ? '超时' : error.message}），${Math.round(delay / 1000)}s 后重试`);
          attempt++;
          await sleep(delay);
          continue;
        }
        throw new CliError(isTimeout ? `请求超时（${timeoutMs}ms）：${method} ${pathname}` : `连不上服务器：${error.message}`, {
          exitCode: EXIT.NETWORK,
          hint: '确认地址可达、网络正常；本地开发要带上 context-path（通常是 /minidocs）。'
        });
      }

      if (RETRYABLE_STATUS.has(response.status) && attempt < retries) {
        const retryAfter = Number(response.headers.get('retry-after'));
        const delay = Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : this.#backoff(attempt);
        await response.arrayBuffer().catch(() => {});
        this.log(`服务端返回 ${response.status}，${Math.round(delay / 1000)}s 后重试`);
        attempt++;
        await sleep(delay);
        continue;
      }

      const text = await response.text();
      const contentType = (response.headers.get('content-type') || '').toLowerCase();
      let payload = null;
      if (text) {
        try {
          payload = JSON.parse(text);
        } catch {
          payload = null;
        }
      }

      if (this.verbose) {
        const ms = Date.now() - started;
        this.log(`${method} ${pathname} → ${response.status} (${ms}ms)`);
      }

      if (payload && typeof payload === 'object' && typeof payload.code === 'number') {
        if (payload.code === 0) {
          return options.raw ? { status: response.status, body: payload } : payload.data;
        }
        throw new CliError(payload.message || `请求失败（业务码 ${payload.code}）`, {
          exitCode: exitCodeForApi(payload.code, response.status),
          apiCode: payload.code,
          httpStatus: response.status,
          hint: hintForApi(payload.code)
        });
      }

      if (contentType.includes('text/html')) {
        throw new CliError('接口返回了 HTML 页面，不是 JSON', {
          exitCode: EXIT.NETWORK,
          httpStatus: response.status,
          hint:
            '地址多半少了 context-path（官方镜像通常没有，本地开发是 http://localhost:9098/minidocs）；' +
            '也可能是路由打错，被前端单页应用兜底成了 200。'
        });
      }

      if (!response.ok) {
        const snippet = text.trim().slice(0, 300);
        throw new CliError(`HTTP ${response.status}${snippet ? `：${snippet}` : ''}`, {
          exitCode: exitCodeForApi(0, response.status),
          httpStatus: response.status,
          hint: response.status === 401 ? '令牌无效或已过期，重新 login。' : ''
        });
      }

      if (options.raw) {
        return { status: response.status, body: payload ?? text };
      }
      if (payload === null) {
        throw new CliError('响应不是合法 JSON', {
          exitCode: EXIT.NETWORK,
          httpStatus: response.status,
          hint: '确认地址指向 MiniDocs 后端（GET /api/portal/site 应返回 JSON）。'
        });
      }
      return payload.data;
    }
  }

  #backoff(attempt) {
    const list = this.backoffMs && this.backoffMs.length ? this.backoffMs : DEFAULT_BACKOFF;
    return list[Math.min(attempt, list.length - 1)];
  }

  async #send(method, url, options, timeoutMs) {
    const headers = { Accept: 'application/json' };
    if (this.token) headers.Authorization = `Bearer ${this.token}`;
    let body;
    if (options.form) {
      body = options.form; // 不手写 Content-Type，交给 fetch 生成 boundary
    } else if (options.json !== undefined) {
      headers['Content-Type'] = 'application/json';
      body = JSON.stringify(options.json);
    }
    const init = { method, headers, body, signal: AbortSignal.timeout(timeoutMs) };
    return fetch(url, init);
  }
}
