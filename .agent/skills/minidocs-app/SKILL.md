---
name: minidocs-app
description: Manage a self-hosted MiniDocs deployment (github.com/cosolar/minidocs) with the `minidocs app` commands. Use when the user runs a standalone MiniDocs instance, mentions an mdt_ access token, MiniDocs organizations/tenants, a default knowledge base, app.json or MINIDOCS_APP_* variables, or asks to import Markdown folders, edit path-based documents, upload images, or search a MiniDocs portal. Not for Halo sites or the halo-plugin-minidocs plugin (use minidocs-halo).
license: MIT
compatibility: Requires Node.js >= 22 and minidocs-cli; needs a reachable self-hosted MiniDocs instance and an mdt_ read-write access token.
metadata:
  author: Cosolar
  version: "1.0.0"
  platform: app
  upstream: https://github.com/cosolar/minidocs
---

# MiniDocs 自建平台（app）

`minidocs app ...` 管理**独立部署的 MiniDocs**（不是 Halo 插件）。它按「组织 → 知识库 →
目录 / 文档」的模型工作：文档是知识库内以相对路径定位的 Markdown 文件，支持目录树、
批量导入、图片上传、编辑锁与乐观并发。

## 何时使用

- 目标是自建/独立部署的 MiniDocs，例如 `https://docs.example.com` 或本地 `http://localhost:9098/minidocs`。
- 用户使用 `mdt_` 开头的访问令牌。
- 需要操作组织（tenant）、默认知识库、目录树、按路径读写文档、批量导入文件夹。
- 需要全文检索、封面、维护名单、编辑锁或原始 API 调试。

**不适用**：Halo 站点、Halo Console、Halo PAT、Halo 插件导出的 ZIP。这种情况使用
`minidocs-halo` 技能。

## 前置检查

```bash
minidocs --version          # 确认 CLI 已安装（Node.js >= 22）
minidocs app --help         # 查看当前版本的 app 命令
minidocs app whoami         # 查看当前账号与组织
```

未安装时：

```bash
npm install -g minidocs-cli
```

## 认证与配置

```bash
# 远程实例
minidocs app login --base https://docs.example.com --token mdt_xxx

# 本地开发通常带 context-path
minidocs app login --base http://localhost:9098/minidocs --token mdt_xxx

# 指定默认组织
minidocs app login --base https://docs.example.com --token mdt_xxx --org my-org
```

- 令牌在「管理台 → 账号设置 → 访问令牌」创建，权限选**读写**；原文只显示一次。
- 配置写入独立的 `app.json`，与 Halo profile 完全隔离。
- 可用环境变量：`MINIDOCS_APP_BASE`、`MINIDOCS_APP_TOKEN`、`MINIDOCS_APP_ORG`、
  `MINIDOCS_APP_KB`、`MINIDOCS_APP_CONF`。
- 命令级临时覆盖：`--base`、`--token`、`--org`、`--kb`。

组织解析优先级：`--org` > 环境变量 > `app.json` > `/api/me` 的「上次组织」或第一个组织。
`app org use <slug>` 会记住默认组织，并清空默认知识库（知识库属于组织）。

## 核心概念

- **组织（tenant）**：命令必须先确定组织；没有 `--org` 时会自动解析。
- **知识库**：组织内的 `slug`；`app kb use <slug>` 记住默认库。
- **文档路径**：知识库内相对路径，例如 `指南/安装.md`；不要以 `/` 开头，层级最多 6 层。
- **目录**：不是真实文件，`app tree` 展示服务端目录树；`doc mkdir` 建目录。
- **并发**：`doc put` 自动完成「加锁 → 读基线 → 保存 → 解锁」；内容未变会跳过；
  冲突返回 412（退出码 7），不要强推旧内容。
- **可见性**：`public` / `org` / `private`；维护档位 `owner_only` / `members` / `org_all`。
- **检索范围**：`app search` 按门户可见范围执行，未发布知识库的文档搜不到。

## 核心工作流

### 1. 确认身份与当前库

```bash
minidocs app whoami
minidocs app org list
minidocs app org use my-org
minidocs app kb list
minidocs app kb use 产品手册
```

### 2. 创建 / 修改知识库

```bash
minidocs app kb create 产品手册 --visibility org --use
minidocs app kb show
minidocs app kb update --description "对外产品文档" --tags 手册,产品
minidocs app kb cover set ./cover.png
minidocs app kb maintain members
minidocs app kb member add zhangsan --role editor
```

- 可见性只能是 `public` / `org` / `private`。
- `kb update` 清空字段用 `--clear-description` / `--clear-tags`，不要传空字符串。
- 封面：本地图片上传，或 `https://` 外链；`kb cover clear` 清空。
- 维护名单只接受本组织成员；用户名重名时改用用户 ID。

### 3. 查看目录与读取文档

```bash
minidocs app tree
minidocs app tree --depth 2
minidocs app tree --refresh          # 外部改动后重建缓存
minidocs app doc get 指南/安装.md
minidocs app doc get 指南/安装.md --meta
minidocs app doc get 指南/安装.md --out ./安装.md
```

### 4. 新建 / 更新文档

```bash
# 新建
minidocs app doc new 指南/安装.md --file ./安装.md

# 更新（自动加锁 + 基线校验；内容没变会跳过）
minidocs app doc put 指南/安装.md --file ./安装.md

# 内联或管道
minidocs app doc put 指南/安装.md --content "# 新内容"
cat 安装.md | minidocs app doc put 指南/安装.md --stdin

# 不存在时自动创建
minidocs app doc put 指南/新文档.md --file ./新文档.md --create
```

修改他人正在编辑的文档可能返回 409（锁）；内容被别人改过会返回 412（退出码 7）。
遇到 412 应重新 `doc get` 后再写入，不要用旧内容覆盖。

### 5. 目录与移动

```bash
minidocs app doc mkdir 指南 归档
minidocs app doc mv 指南/安装.md --to 归档 --mkdir
minidocs app doc rename 指南/安装.md --name 快速安装.md
minidocs app doc rm 归档/旧文档.md --yes
```

删除目录会连带其下全部内容；先 `--dry-run` 查看影响范围。

### 6. 批量导入

```bash
# 先预览文件数、体积、跳过项
minidocs app import ./资料 --target 迁移 --dry-run

# 确认后导入
minidocs app import ./资料 --target 迁移

# 不保留最外层目录
minidocs app import ./资料 --target 迁移 --flatten
```

- 只导入 `.md` / `.markdown` 与图片，ZIP 会按自身结构解压。
- 默认每批 500 个 / 30MB；5xx 与 429 自动退避重试。
- 有失败项时退出码为 10；同名重导是幂等的，修正后可只重导失败项。
- `--flatten` 对 zip 无效。

### 7. 图片与引用

```bash
minidocs app asset upload ./cover.png --doc 指南/安装.md
```

命令会输出可直接粘贴的 Markdown（按文档所在目录自动补 `../` 前缀）。

### 8. 检索

```bash
minidocs app search 安装
minidocs app search 安装 --kb 产品手册 --page 1 --size 20
```

### 9. 权限与维护

```bash
minidocs app kb show                    # 查看可见性、维护档位、我的权限
minidocs app kb maintain org_all        # 组织内所有成员可维护
minidocs app kb member list
minidocs app kb member add zhangsan --role viewer
minidocs app kb member remove zhangsan
```

### 10. 原始 API 调试

```bash
minidocs app api GET /api/me
minidocs app api POST /api/console/<org>/kbs --data '{"name":"临时库"}'
```

只接受 `/api/` 开头的路径；`--data` / `--file` 必须是合法 JSON。正式操作优先使用内置命令。

## 安全与确认规则

- `kb rm`、`doc rm` 是破坏性操作，非交互环境必须加 `--yes`。
- 任何删除、移动、批量导入都先用 `--dry-run` 预览。
- 修改文档前先读取当前内容；412 表示基线过期，重新读取后再写。
- 不要输出或记录完整的 `mdt_` 令牌。
- 多组织环境下，执行前用 `whoami` / `kb show` 确认当前组织与知识库。

## 退出码

| 退出码 | 含义 |
| --- | --- |
| 0 | 成功 |
| 2 | 参数错误 |
| 3 | 认证失败 |
| 4 | 无权限 |
| 5 | 资源不存在 |
| 6 | 冲突 |
| 7 | 保存基线过期（412） |
| 8 | 内容过大（413） |
| 9 | 网络 / 服务端错误 |
| 10 | 导入部分失败 |

## 完成前检查清单

1. `app whoami` 与 `app kb show` 确认组织、知识库正确。
2. 文档使用相对路径，未以 `/` 开头。
3. 写入后用 `doc get` / `tree` 复核内容与层级。
4. 批量导入已先 `--dry-run`，失败项已汇总处理。
5. 分享/检索不到时，检查知识库可见性与发布状态。

## 参考

- 完整命令与参数：[references/commands.md](references/commands.md)
- 常见错误与排查：[references/troubleshooting.md](references/troubleshooting.md)
- 自建平台仓库：https://github.com/cosolar/minidocs
