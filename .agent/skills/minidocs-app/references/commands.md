# `minidocs app` 命令参考

## Contents

- [认证与配置](#认证与配置)
- [组织](#组织)
- [知识库](#知识库)
- [目录与文档](#目录与文档)
- [批量导入](#批量导入)
- [图片](#图片)
- [检索](#检索)
- [原始 API](#原始-api)
- [补全](#补全)

所有命令支持 `--json`；全局参数 `--base`、`--token`、`--org`、`--kb` 可临时覆盖配置。
全局开关：`--yes`、`--dry-run`、`--verbose`、`--quiet`、`--retries <n>`、`--timeout <ms>`。

## 认证与配置

| 命令 | 说明 |
| --- | --- |
| `app login` | 保存地址与令牌 |
| `app logout` | 清除令牌 |
| `app whoami` | 当前账号与组织 |

### `app login`

- `--base <url>`：实例地址；本地开发要带 context-path，例如 `http://localhost:9098/minidocs`。
- `--token <mdt_...>`：读写访问令牌。
- `--org <slug>`：默认组织。
- `--no-verify`：跳过连通性校验。

### `app logout`

- 默认清除 token、默认组织、默认知识库。
- `--all` 删除整个配置文件。

## 组织

| 命令 | 说明 |
| --- | --- |
| `app org list` | 我加入的组织 |
| `app org members` | 组织成员与用户 ID |
| `app org use <slug>` | 记住默认组织 |

`org use` 会清空默认知识库（知识库属于某个组织）。

## 知识库

| 命令 | 说明 |
| --- | --- |
| `app kb list` | 列出知识库 |
| `app kb create <名称>` | 创建知识库 |
| `app kb show [<slug>]` | 详情 |
| `app kb update [<slug>]` | 修改属性 |
| `app kb cover set\|clear\|show` | 封面 |
| `app kb maintain <scope>` | 维护档位 |
| `app kb member list\|add\|remove` | 维护名单 |
| `app kb use <slug>` | 记住默认知识库 |
| `app kb rm [<slug>]` | 删除知识库 |

### `kb list`

`--keyword <text>`、`--visibility <public|org|private>`、`--page <n>`、`--size <n>`。

### `kb create`

`--visibility <public|org|private>`（默认 `private`）、`--description <text>`、
`--tags <a,b>`、`--use`（创建后设为默认库）。

### `kb update`

`--name <name>`、`--description <text>` 或 `--clear-description`、
`--tags <a,b>` 或 `--clear-tags`、`--visibility <v>`。
至少提供一个要修改的属性。

### `kb cover`

- `app kb cover set <本地图片|https://地址>`：上传或外链。
- `app kb cover clear`：清空封面。
- `app kb cover show`：查看当前封面。

支持图片：png / jpg / jpeg / gif / webp / svg / avif / bmp / ico。

### `kb maintain`

`owner_only`、`members`、`org_all` 三档。

### `kb member`

- `app kb member list`
- `app kb member add <用户名|用户ID> --role <editor|viewer>`
- `app kb member remove <用户名|用户ID>`

用户名重名时使用组织成员列表里的用户 ID。

### `kb rm`

`--yes` 跳过交互确认；删除不可恢复。

## 目录与文档

| 命令 | 说明 |
| --- | --- |
| `app tree` | 目录树 |
| `app doc get <路径>` | 读取原文 |
| `app doc new <路径>` | 新建文档 |
| `app doc put <路径>` | 更新文档 |
| `app doc rm <路径...>` | 删除 |
| `app doc mv <路径> --to <目录>` | 移动 |
| `app doc rename <路径> --name <新名字>` | 重命名 |
| `app doc mkdir <目录...>` | 建目录 |
| `app doc lock <路径>` | 查编辑锁 |
| `app doc unlock <路径>` | 释放编辑锁 |

### `tree`

- `--depth <n>`：限制显示层级。
- `--refresh`：让服务端重建目录缓存（外部改动后使用）。

### `doc get`

- 默认把正文输出到 stdout。
- `--meta`：只看元信息（路径、标题、大小、更新时间）。
- `--out <file>`：写入本地文件。

### `doc new`

`--content <text>` 或 `--file <file>`；不提供则创建空文档。

### `doc put`

- 正文来源：`--file` / `--content` / `--stdin` / 管道，四选一。
- `--create`：文档不存在时自动创建。
- `--dry-run`：只预览，不写入。
- 内部自动加锁、读取基线、保存、解锁；内容未变化会跳过；冲突返回 412。

### `doc rm`

- 支持一次传多个路径；目录会连同其下内容一起删除。
- 单次最多 200 项。
- `--dry-run` 预览；`--yes` 跳过确认。

### `doc mv`

- `--to <目录>`：目标目录，移动到根目录用 `--to /`。
- `--mkdir`：目标目录不存在时自动创建。

### `doc mkdir`

`mkdir -p` 语义：目录已存在视为成功。

## 批量导入

```bash
app import <目录|zip|文件...> [--target <子目录>] [--flatten] [--dry-run]
```

- `--target <dir>`：导入到知识库内的子目录。
- `--flatten`：不保留最外层目录（对 zip 无效）。
- `--batch-size <n>`：每批文件数（默认 500）。
- `--max-bytes <n>`：每批原始体积（默认 30MB）。
- `--max-depth <n>`：目录层级上限（默认 6）。
- `--timeout <ms>` / `--retries <n>`：覆盖默认超时与重试。

只导入 Markdown 与图片；系统目录、隐藏文件、非法名称会在本地跳过并汇总原因。

## 图片

```bash
app asset upload <图片> [--doc <文档路径>]
```

输出上传后的路径与可直接粘贴的 Markdown；指定 `--doc` 时会按文档所在目录计算 `../` 前缀。

## 检索

```bash
app search <关键词> [--kb <slug>] [--page 1] [--size 20]
```

按门户可见范围检索；未发布知识库的文档不会出现在结果中。

## 原始 API

```bash
app api <GET|POST|PUT|DELETE|PATCH> </api/...> [--data <JSON> | --file <JSON文件>]
```

只接受 `/api/` 开头的路径。正式操作优先使用内置命令。

## 补全

```bash
eval "$(minidocs completion bash)"
eval "$(minidocs completion zsh)"
```
