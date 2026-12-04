/**
 * 退出码约定。
 *
 * 脚本/agent 需要「不看输出也能判断该不该重试」，所以把常见失败分成稳定的几档；
 * 和 HTTP 状态、业务码的映射集中在 exitCodeForApi()，命令实现里不再各自判断。
 */
export const EXIT = {
  OK: 0,
  ERROR: 1,
  USAGE: 2,
  AUTH: 3,
  FORBIDDEN: 4,
  NOT_FOUND: 5,
  CONFLICT: 6,
  STALE: 7,
  TOO_LARGE: 8,
  NETWORK: 9,
  PARTIAL: 10
};

export class CliError extends Error {
  /**
   * @param {string} message 给人看的一句话
   * @param {{exitCode?: number, apiCode?: number, httpStatus?: number, hint?: string, details?: unknown}} [options]
   */
  constructor(message, options = {}) {
    super(message);
    this.name = 'CliError';
    this.exitCode = options.exitCode ?? EXIT.ERROR;
    this.apiCode = options.apiCode ?? 0;
    this.httpStatus = options.httpStatus ?? 0;
    this.hint = options.hint ?? '';
    this.details = options.details;
  }
}

/** 业务码 → 退出码。未列出的业务码按通用失败处理。 */
export function exitCodeForApi(apiCode, httpStatus = 0) {
  if (apiCode >= 40000 && apiCode < 40100) return EXIT.USAGE;
  if (apiCode === 40100 || apiCode === 40101) return EXIT.AUTH;
  if (apiCode >= 40300 && apiCode < 40400) return EXIT.FORBIDDEN;
  if (apiCode === 40400 || apiCode === 41000) return EXIT.NOT_FOUND;
  if (apiCode >= 40900 && apiCode < 41000) return EXIT.CONFLICT;
  if (apiCode === 41200) return EXIT.STALE;
  if (apiCode === 41300) return EXIT.TOO_LARGE;
  if (apiCode >= 42900 && apiCode < 43000) return EXIT.NETWORK;
  if (apiCode >= 50000) return EXIT.NETWORK;
  if (httpStatus === 401) return EXIT.AUTH;
  if (httpStatus === 403) return EXIT.FORBIDDEN;
  if (httpStatus === 404) return EXIT.NOT_FOUND;
  if (httpStatus === 409) return EXIT.CONFLICT;
  if (httpStatus === 412) return EXIT.STALE;
  if (httpStatus === 413) return EXIT.TOO_LARGE;
  if (httpStatus === 429 || httpStatus >= 500) return EXIT.NETWORK;
  return EXIT.ERROR;
}

/** 常见业务码的下一步建议，直接贴在错误下面。 */
export function hintForApi(apiCode) {
  switch (apiCode) {
    case 40000:
    case 40001:
    case 40002:
    case 40003:
      return '检查路径、名称与文件类型；路径不要以 / 开头，目录层级最多 6 层。';
    case 40100:
      return '令牌无效或已吊销：重新执行 minidocs login 授权。';
    case 40300:
      return '当前令牌可能只有只读权限，换一枚「读写」令牌；或让库管理员授权。';
    case 40400:
      return '核对组织 slug、知识库 slug、文档路径；无权访问的资源也会返回 404。';
    case 40900:
      return '同名资源已存在：文档或目录换一个路径（覆盖已有文档用 doc put），知识库换一个名字。';
    case 40901:
      return '目标位置已有同名文件/目录：改用 doc put 覆盖，或换一个路径。';
    case 40902:
      return '文档正被他人编辑：等锁过期（60 秒）或让持有人释放后重试。';
    case 41200:
      return '内容已被别人改过：重新读取后再写，不要强推旧内容。';
    case 41300:
      return '内容超过服务端上限：压缩图片、拆分目录或缩小单批体积。';
    default:
      if (apiCode >= 42900 && apiCode < 43000) return '触发限流：等 60 秒再试，不要密集重试。';
      if (apiCode >= 50000) return '服务端异常：记录时间与请求，稍后重试或交给维护者。';
      return '';
  }
}
