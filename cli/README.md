# minidocs（旧版 CLI）

> **已并入统一 CLI**：本目录是 0.2.0 独立 CLI，仅保留源码与测试，不再推荐安装。
> 新版本请使用 `npm install -g minidocs-cli`，命令统一为 `minidocs app ...`，
> 技能为 `minidocs-app`。详见 <https://github.com/cosolar/minidocs-cli>。
>
> 新旧命令对照：`minidocs login` → `minidocs app login`；
> `minidocs kb ...` → `minidocs app kb ...`；`minidocs doc ...` → `minidocs app doc ...`；
> `minidocs import ...` → `minidocs app import ...`。
>
> 以下内容为旧版说明，仅作历史参考。

包名 `minidocs-cli`，安装后的命令是 `minidocs`（旧版）。

MiniDocs 极简智库的命令行：建库与属性、建目录、读写文档、批量导入、站内检索。
面向 **Agent 与脚本**：把容易错的流程固化成确定性命令，而不是每次照文档拼 `curl`。

- 零依赖，Node.js ≥ 18.17；可从 GitHub Release 安装，也可在仓库内直接跑
- 所有命令支持 `--json`，输出结构与退出码固定
- 凭据只存本地用户目录，不进仓库

## 为什么要有 CLI

| 问题 | 直接调 API | 用 CLI |
| --- | --- | --- |
| 改文档 | 加锁 → 读基线 → 保存 → 解锁，少一步 403/412 | `doc put` 内部完成，失败也会释放锁 |
| 中文路径 | 自己 URL 编码、拼 `org/slug` | 传原文，CLI 编码 |
| 认证 | 每次拼 Header、管 base URL | `login` 一次，之后自动带 |
| 批量导入 | 自己分批、重试、核对、还原子目录 | `import` 内置分批、退避重试、失败清单 |
| 破坏性操作 | 容易误删 | `--dry-run`、`--yes`、非交互默认拒绝 |

接口契约仍以 HTTP API 为准；CLI 只是薄封装，不改变服务端行为。

## 安装（旧版）

```bash
# 仓库内直接运行
node cli/bin/minidocs-cli.js --help

# 或链接到全局，得到 minidocs 命令
cd cli && npm link

# 旧版 GitHub Release（仅历史）
npm i -g https://github.com/cosolar/minidocs/releases/download/cli-v0.2.0/minidocs-cli.tgz
minidocs --version
```

国内下载慢时，给 GitHub 链接加代理前缀：

```bash
npm i -g https://ghproxy.net/https://github.com/cosolar/minidocs/releases/download/cli-v0.2.0/minidocs-cli.tgz
```

> 旧版通过 GitHub Release 分发；npm 上的 `minidocs-cli` 现已是统一 CLI，
> 请勿再按本节安装旧包。

## 三步上手

```bash
# 1. 保存地址与令牌（令牌在「管理台 → 账号设置 → 访问令牌」创建，权限选读写）
minidocs login --base https://docs.example.com --token mdt_xxx

# 2. 建库并设为默认
minidocs kb create 产品手册 --visibility org --use

# 3. 把本地目录导进去（保留「资料」这层目录）
minidocs import ./资料 --target 迁移
minidocs tree
```

本地开发的后端地址是 `http://localhost:9098/minidocs` —— **要带 `/minidocs`**；
官方镜像部署通常是 `https://docs.example.com`，没有这层前缀。

## 配置

| 平台 | 默认位置 |
| --- | --- |
| Windows | `%APPDATA%\minidocs\config.json` |
| Linux / macOS | `$XDG_CONFIG_HOME/minidocs/config.json`，缺省 `~/.config/minidocs/config.json` |

- 用 `MINIDOCS_CONF` 可以整份改路径（CI / 临时验证）。
- 优先级：**命令行参数 > 环境变量 > 配置文件**。
- 环境变量：`MINIDOCS_BASE`、`MINIDOCS_TOKEN`、`MINIDOCS_ORG`、`MINIDOCS_KB`。
- 令牌以明文存本地（POSIX 下 `600`）；Windows 没有等价 `chmod`，依赖用户目录 ACL。
- 回复或日志里只显示令牌前缀；`logout` 清令牌，`logout --all` 连地址一起删。

> CLI 不支持用户名 + 密码登录：登录需要人机验证，脚本操作一律用访问令牌。

## 命令

```
认证       login / logout / whoami
组织       org list / org members / org use <slug>
知识库     kb list / create / show / update / cover / maintain / member / use / rm
目录树     tree [--depth n] [--refresh]
文档       doc get / new / put / rm / mv / rename / mkdir / lock / unlock
检索       search <关键词> [--kb slug]
批量导入   import <目录|zip|文件...> [--target 子目录]
图片       asset upload <图片> [--doc 文档路径]
调试       api <GET|POST|PUT|DELETE> </api/...>
```

全局参数：`--base`、`--token`、`--org`、`--kb`、`--json`、`--yes`、`--dry-run`、
`--verbose`、`--quiet`、`--timeout <毫秒>`。完整说明见 `minidocs --help`。

几个常用例子：

```bash
minidocs doc get 指南/入门.md                    # 原文打到 stdout，可直接管道
cat 入门.md | minidocs doc put 指南/入门.md --stdin
minidocs doc put 指南/入门.md --file ./入门.md --create
minidocs doc rm 旧目录 --dry-run                 # 先看影响范围
minidocs doc rm a.md b.md --yes                  # 多项走批量接口（≤200）
minidocs doc mv 指南/入门.md --to 归档 --mkdir   # 目标目录不存在时自动建
minidocs asset upload ./cover.png --doc 指南/入门.md
```

知识库属性与维护名单：

```bash
minidocs kb update --name 产品手册 --tags 手册,产品 --visibility org
minidocs kb update --clear-description --clear-tags   # 清空用专门的开关，不靠空字符串
minidocs kb cover set ./cover.png                     # 本地图片：上传
minidocs kb cover set https://example.com/a.png       # http(s)：外链
minidocs kb cover clear
minidocs kb maintain members                          # owner_only / members / org_all
minidocs kb member add zhangsan --role editor         # 用户名自动解析成 userId
minidocs kb member list
```

`kb cover` 刻意不直接改 `coverUrl` 字段：上传/清空接口会同时处理旧的本地封面文件，
绕过它们会在 `platform/covers` 下留孤儿文件。

`search` 走服务端 `/api/search`，**按门户可见范围执行**：令牌不会扩大范围，
未发布知识库的文档不会出现在结果里。定位这类库请用 `tree` / `doc get`。

`doc put` 的语义：

1. 先读一次判断内容是否变化；没变就跳过（`--force` 可强制写）。
2. 内容变了才加锁 → 重新读基线 → 保存 → 释放锁（异常也会释放）。
3. 基线过期返回 `41200`，退出码 `7`；**不会强推旧内容**，重新执行即可。

## 导入语义

- **目录会保留最外层目录名**，和「把目录打成 zip 再上传」一致：
  `import ./资料 --target 迁移` → `迁移/资料/...`；加 `--flatten` 则直接铺进 `迁移/`。
- 目录导入在本地只收 `.md` / `.markdown` / 图片；`.git`、`node_modules`、编辑器缓存、
  隐藏文件和不支持的类型会被跳过并列出原因。
- `.zip` 原样上传，由服务端解压；压缩包内部结构原样保留。
  目录里夹着的 `.zip` 不会自动展开，会出现在跳过清单里 —— 需要的话作为单独参数传。
- 同名文件直接覆盖；单个文件失败不会让整批失败，失败项会汇总。
- 默认每批 **500 个 / 30 MB**，可用 `--batch-size`、`--max-bytes` 调整；
  单批上限仍由服务端决定（默认 5000 条 / 50 MB / 解压后 200 MB）。
- 目录层级最多 6 层，超出的条目在本地就拦下，不浪费请求。
- 网络错误、429、5xx 自动退避重试（5s / 15s / 30s，默认 3 次）；4xx 不重试。
- 有失败时退出码 `10`，`--json` 里带 `messages` 与失败批次。

`--dry-run` 只统计文件数、体积、批次数和跳过项，不发任何写请求。

## 输出与退出码

默认输出给人看；`--json` 输出单份 JSON：

```json
{
  "ok": true,
  "command": "import",
  "data": { "totals": { "imported": 12, "failed": 0 } },
  "warnings": []
}
```

失败时仍然是 JSON，且退出码非 0：

```json
{
  "ok": false,
  "command": "doc.put",
  "error": {
    "message": "内容已被其他人修改",
    "exitCode": 7,
    "apiCode": 41200,
    "httpStatus": 412,
    "hint": "内容已被别人改过：重新读取后再写，不要强推旧内容。"
  }
}
```

| 退出码 | 含义 |
| --- | --- |
| 0 | 成功 |
| 1 | 未分类错误 |
| 2 | 参数/路径不合法 |
| 3 | 未认证、令牌无效或过期 |
| 4 | 无权限（含只读令牌做写操作） |
| 5 | 资源不存在（越权也是 404） |
| 6 | 冲突（同名、被锁） |
| 7 | 保存基线过期 |
| 8 | 内容过大 |
| 9 | 网络或服务端错误 |
| 10 | 导入部分失败 |

## 与 Skill 的关系

`.agent/skills/minidocs-app/SKILL.md` 说明「什么时候、按什么顺序做什么」，统一 CLI 负责把其中
机械的部分（锁与基线、编码、分批、重试）变成命令。两者配合使用：

- 有 CLI：优先用命令，少读一遍注意事项；
- 没有 CLI 或要调新接口：按 Skill 里的 HTTP 步骤走，或先用 `minidocs api` 探路。

## 开发与测试

```bash
cd cli
node --test          # 67 项，内置假 HTTP 服务，不依赖真实后端
```

测试不依赖真实后端；端到端验证应复制一份 `data/` 到 `.verify/` 再启动，不要拿真实库试写。

## 边界

- 不做账号密码/验证码登录、不管理分享、组织成员增删、主题与站点治理；
  知识库维护名单（`kb member`）属于内容协作，已支持。
- 目录导入不会创建空目录（接口只收文件）；空目录用 `doc mkdir`。
- zip 内部哪些文件算“可导入”由服务端决定；目录导入由 CLI 预先筛选。
- 服务端上限由站点管理员配置，CLI 的 500 个 / 30 MB 只是保守默认值。
- **没做**：分享管理（口令 / 有效期 / 门户范围）、云端库 Git 同步、库级隐藏规则与展示偏好。
  这些要么是公开暴露类操作，要么是低频站点配置，建议留在控制台；需要时再按同样方式补。
