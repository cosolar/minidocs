---
name: minidocs-cli
description: 通过 minidocs 命令操作 MiniDocs（极简智库）：登录、建库与修改属性（名称/描述/标签/可见性/封面）、维护名单、建目录、读写文档、批量导入迁移、检索与核对。用户要求「把资料导入 MiniDocs」「迁移知识库」「批量建文档/目录」「改知识库封面/名称/标签」时使用；没有 CLI 时按文末 HTTP 兜底。
---

# MiniDocs CLI 智能助手

用 MiniDocs 的命令行在知识库里建库、改属性、建目录、写文档、批量导入。
**有 CLI 就用 CLI，不要手写 HTTP**：加锁、保存基线、URL 编码、分批、重试都已经固化成命令，
手写 `curl` 最容易漏掉的正是这几步。

所有结论以命令返回为准；不要凭猜测拼路径、覆盖内容或跳过确认。

## 0. 先确认 CLI 可用

CLI 随技能一起分发，但路径取决于拿到的形态，先确认再用：

```bash
# 仓库检出：CLI 在仓库根的 cli/
node cli/bin/minidocs-cli.js --version

# 安装后的技能包：CLI 在技能目录的 cli/
node <技能目录>/cli/bin/minidocs-cli.js --version

# 或者已经全局安装
minidocs --version
```

- 下文统一写 `minidocs`；没有全局命令时，按上面的实际路径替换。
- 仓库里的 `.agent/skills/minidocs-cli/` 只有本文件，**没有** `cli/` 子目录；
  不要拼 `<技能目录>/cli/...` 去跑，会报 `MODULE_NOT_FOUND`。
- 先跑一次 `--help`，确认当前版本有要用的命令。老版本没有 `kb update` / `kb cover` 时，
  用 `api` 命令调对应接口，不要自己拼一套加锁流程。
- Node.js ≥ 18.17，零依赖。**不要为了跑 CLI 去 npm 安装 `minidocs-cli`**：
  npm 上的同名包是另一个项目；全局安装只认 GitHub Release 的 tgz。
- 仓库开发时才 `cd cli && npm link`，普通使用直接用仓库根或技能包自带的 CLI。

## 1. 凭据：向用户要一次，之后复用

MiniDocs 用访问令牌授权，不需要账号密码。缺凭据时把下面这段发给用户：

> 请在「管理台 → 账号设置 → 访问令牌」新建一个令牌，权限选**读写**，
> 然后把 **MiniDocs 的访问地址**和 **`mdt_` 开头的令牌**发给我。
> 令牌只在创建时显示一次；已经建过可以继续用旧的。

- 地址：官方镜像形如 `https://docs.example.com`（没有 `/minidocs`）；
  本地开发是 `http://localhost:9098/minidocs`，**要带 `/minidocs`**。
- 令牌：`mdt_xxx`，CLI 会放进 `Authorization: Bearer`，不要让用户贴密码。
- 提醒用户：令牌等于账号读写授权，可随时吊销，不要发到公开群。

保存并验证：

```bash
minidocs login --base https://docs.example.com --token mdt_xxx --org u-admin
minidocs whoami
```

- 配置默认在 `%APPDATA%\minidocs\config.json`（Windows）或
  `~/.config/minidocs/config.json`；`MINIDOCS_CONF` 可改路径。
- 优先级：命令行参数 > 环境变量（`MINIDOCS_BASE` / `MINIDOCS_TOKEN` /
  `MINIDOCS_ORG` / `MINIDOCS_KB`）> 配置文件。
- **不要手写配置文件**，`login` 会处理权限（POSIX 600）与字段。
- `whoami` 返回 401 / 退出码 3：令牌过期或被吊销，删掉旧令牌后重新向用户要，
  不要反复重试。
- 回复里只显示令牌前缀（`mdt_xxxx…`），不要回显完整令牌。

## 2. 组织与知识库

```bash
minidocs org list                 # 我加入的组织（* 为默认）
minidocs org members              # 成员与 userId（给维护名单用）
minidocs org use u-admin          # 记住默认组织；换组织会清掉默认库

minidocs kb list                  # 当前组织的库
minidocs kb show [slug]           # 库详情；省略 slug 用默认库
minidocs kb use <slug>            # 记住默认库
```

- `{org}` 是**组织 slug**（个人组织常形如 `u-admin`），不是用户名。
- 所有命令都可以用 `--org` / `--kb` 临时覆盖默认值。
- slug 可能是中文；**传原文**，CLI 会做百分号编码，不要自己编码两遍。
- 越权与不存在都返回 404，不要据此猜资源是否存在。

## 3. 建库与改属性

```bash
minidocs kb create 产品手册 --visibility org --description "对外文档" --tags 手册,产品 --use
```

- `visibility`：`public`（门户可见）/ `org`（组织内）/ `private`（仅自己与授权成员）。
- 中文库名的 slug 也带中文；CLI 会自动编码。
- 同名库**不会报错**：服务端会自动给 slug 加后缀（第二个叫 `产品手册-2`）。建库前先
  `kb list` 看有没有重名，别指望 409 帮你挡住重复库。

建完之后改属性：

```bash
minidocs kb update --name 新产品手册
minidocs kb update --description "新的描述" --tags 手册,对外
minidocs kb update --clear-description --clear-tags     # 清空
minidocs kb update --visibility org
minidocs kb update --tags 手册,对外 --dry-run            # 只预览，不发写请求
```

- `kb update` **只发送明确给出的字段**，不会把没提到的属性清空。
- 清空描述/标签必须用 `--clear-description` / `--clear-tags`，不要依赖空字符串
  （不同 shell 可能把空参数吞掉）。
- 改可见性需要 `KB_SET_VISIBILITY` 权限；只读令牌会得到 403 / 退出码 4。

封面：

```bash
minidocs kb cover set ./cover.png              # 本地图片：上传
minidocs kb cover set https://example.com/a.png # 外链：只允许 http/https
minidocs kb cover show
minidocs kb cover clear
```

- 不要用 `kb update` 或 `api` 直接改 `coverUrl`：上传/清空接口会同时删除旧的本地封面文件，
  绕过它们会在 `platform/covers` 下留孤儿文件。
- 封面走 `KB_EDIT_META` 权限；大小上限默认 2MB。

维护档位与名单：

```bash
minidocs kb maintain owner_only      # 仅创建者/组织管理员
minidocs kb maintain members         # 名单里的 editor 也能维护
minidocs kb maintain org_all         # 组织内所有成员都能维护

minidocs kb member list
minidocs kb member add zhangsan --role editor   # editor / viewer
minidocs kb member remove zhangsan
```

- 成员可以传用户名、昵称或 userId；CLI 用组织成员表解析，重名会要求改用 ID。
- 名单只能授给**本组织成员**；先把人加入组织，再授权。
- 名单是加法：不会削减组织管理员与创建者的权限。

删除知识库（不可恢复）：

```bash
minidocs kb rm <slug> --dry-run
minidocs kb rm <slug> --yes
```

## 4. 目录与文档

```bash
minidocs tree [--depth 2]         # 目录树
minidocs tree --refresh           # 外部改动（Git 拉取、手工拷文件）后重建缓存
minidocs doc mkdir 指南/入门       # 建目录，父级自动补；已存在视作成功
minidocs doc new 指南/入门/安装.md --content "# 安装"
minidocs doc get 指南/入门/安装.md                 # 打到 stdout
minidocs doc get 指南/入门/安装.md --out ./安装.md  # 落本地文件
minidocs doc get 指南/入门/安装.md --meta           # 只看大小/更新时间
```

改已有文档：

```bash
minidocs doc put 指南/入门/安装.md --file ./安装.md
cat 安装.md | minidocs doc put 指南/入门/安装.md --stdin
minidocs doc put 指南/入门/安装.md --file ./安装.md --create   # 不存在时新建
```

- `doc put` 内部完成：读一次判断是否变化 → 加锁 → 重新读基线 → 按 `baseSize/baseMtime`
  保存 → 释放锁（异常也会释放）。
- 内容没变会直接跳过；确定要重写时加 `--force`。
- 基线过期返回 412 / 退出码 7：**重新执行即可，不要强推旧内容**。
- 目录不存在时先 `doc mkdir`，或用 `doc put --create` 让服务端补父级。

删除、移动、重命名：

```bash
minidocs doc rm 旧目录 --dry-run          # 先看影响范围
minidocs doc rm 旧目录 --yes              # 目录会连同其下内容一起删
minidocs doc rm a.md b.md --yes           # 多项走批量接口（≤200）
minidocs doc mv 指南/安装.md --to 归档 --mkdir
minidocs doc rename 指南/安装.md --name 部署
```

锁诊断：

```bash
minidocs doc lock 指南/安装.md    # 谁占着、何时过期
minidocs doc unlock 指南/安装.md  # 持有者本人或库管理员强制释放
```

- 遇到 409 / 40902（被锁）先 `doc lock` 看持有者，等锁过期（默认 60 秒）或让持有人释放；
  不要绕过锁直接 PUT。
- `doc unlock` 会打断别人正在进行的编辑，只在确认对方已放弃时使用。

## 5. 批量导入 / 迁移

```bash
minidocs import ./资料 --target 迁移 --dry-run
minidocs import ./资料 --target 迁移
minidocs import ./资料 --target 迁移 --flatten   # 不保留「资料」这层
minidocs import ./a.zip ./b.zip --target 迁移
```

语义（先跟用户说清）：

- **目录默认保留最外层目录名**，与「把目录打成 zip 再上传」一致：
  `import ./资料 --target 迁移` → `迁移/资料/...`；`--flatten` 则直接铺进 `迁移/`。
- `.zip` 原样上传，由服务端解压，压缩包内部结构原样保留；目录里夹着的 zip 不会自动展开，
  会出现在跳过清单里，需要时作为单独参数传。
- 同名文件直接覆盖，不提示；重导是幂等的。
- 目录导入在本地只收 `.md` / `.markdown` / 图片；`.git`、`node_modules`、隐藏文件、
  不支持的类型会跳过并列出原因。
- 默认每批 **500 个 / 30MB**；`--batch-size`、`--max-bytes` 可调。
  服务端硬上限默认 5000 条 / 50MB / 解压后 200MB，目录层级 6 层。
- 网络错误、429、5xx 自动退避（5s / 15s / 30s，默认 3 次）；4xx 不重试。
  `--retries` 可改重试次数。
- 有失败时退出码 10，`--json` 里带失败清单；单文件失败不会让整批失败。
- 整批因 413 中断时，**已写盘的文件不会回滚**。先 `tree` 看已经进去多少，再补剩余，
  不要盲目重导全量。

迁移前：

1. 先 `--dry-run` 看文件数、体积、批次数和跳过项，不发写请求；
2. 去掉 `.git`、`node_modules`、临时文件；单张超过 20MB 的图片先压缩；
3. 先导一个 2~3 个文件的小目录，`tree` 核对结构，再导全量；
4. 源系统（Notion / Obsidian / 语雀）的内部链接不会自动改写，导入后按需修正。

导入后核对：

```bash
minidocs tree --depth 5
minidocs doc get 迁移/资料/入门.md --meta
minidocs doc get 迁移/资料/入门.md | head -40
```

## 6. 图片

```bash
minidocs asset upload ./cover.png --doc 指南/安装.md
```

- 返回可直接粘贴的 Markdown；图片落在知识库根的 `assets/` 下。
- 根目录文档写 `![](assets/xxx.png)`；子目录文档按相对路径写 `![](../assets/xxx.png)`，
  嵌套更深就多加 `../`；`--doc` 会让 CLI 自动算好前缀。
- 图片和 Markdown 一起打包导入时，相对路径原样保留，通常更省事。

## 7. 检索

```bash
minidocs search 安装 --kb 产品手册
minidocs search 安装 --page 2 --size 50
```

**限制**：`/api/search` 当前按**门户可见范围**执行，带 `mdt_` 令牌也不会扩大范围，
未发布知识库的文档不会出现在结果里。定位这类库请用 `tree` + `doc get`。
CLI 在零结果时也会打印这条提示。

## 8. 输出与退出码

- 默认输出给人看；`--json` 输出单份 JSON：`{ok, command, data}` 或
  `{ok:false, command, error:{message, exitCode, apiCode, httpStatus, hint}}`。
- 脚本/agent 判断成功与否**看退出码**，不要只 grep 文本。

| 退出码 | 含义 |
| --- | --- |
| 0 | 成功 |
| 1 | 未分类错误 |
| 2 | 参数/路径不合法 |
| 3 | 未认证、令牌无效或过期 |
| 4 | 无权限（含只读令牌做写操作） |
| 5 | 不存在（越权也是 404） |
| 6 | 冲突（同名、被锁） |
| 7 | 保存基线过期 |
| 8 | 内容过大 |
| 9 | 网络或服务端错误 |
| 10 | 导入部分失败 |

常见业务码：`40000` 参数不合法、`40100` 令牌无效、`40300` 无权限、`40400` 不存在、
`40900/40901` 已存在、`40902` 被锁、`41200` 基线过期、`41300` 过大、`429xx` 限流、
`50000` 服务端异常。

## 9. 无 CLI 时的 HTTP 兜底

只有在 CLI 不可用、或要调 CLI 还没封装的接口时才走 HTTP。先确认版本，不要因为一条命令失败
就退回手写全套流程。

```bash
curl -s "$BASE/api/me" -H "Authorization: Bearer $TOKEN"   # 验证令牌 + 取组织
```

修改文档仍是四步，少一步就会 403/412：

```bash
P=$(python3 -c "import urllib.parse,sys;print(urllib.parse.quote(sys.argv[1]))" '迁移/入门.md')

curl -s -X POST "$BASE/api/console/$ORG/kbs/$KB/lock?path=$P" -H "Authorization: Bearer $TOKEN"
curl -s "$BASE/api/console/$ORG/kbs/$KB/doc?path=$P" -H "Authorization: Bearer $TOKEN"
# 记下返回的 size 与 modifiedAt，原样作为 baseSize / baseMtime
curl -s -X PUT "$BASE/api/console/$ORG/kbs/$KB/doc" \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{"path":"迁移/入门.md","content":"...","baseSize":123,"baseMtime":"2026-12-04T08:28:49.8503962"}'
curl -s -X DELETE "$BASE/api/console/$ORG/kbs/$KB/lock?path=$P" -H "Authorization: Bearer $TOKEN"
```

导入接口：

```
POST $BASE/api/console/$ORG/kbs/$KB/import     （multipart/form-data）
  files      必填，可多个；.md / 图片 / .zip
  targetDir  可选，导入到哪个子目录（不存在会自动建）
  paths      可选，JSON 数组，与 files 同序；元素是文件相对路径
```

拿不准某个接口时，先用 CLI 的 `api` 探路（它只发请求，不替你加锁）：

```bash
minidocs api GET "/api/console/$ORG/kbs/$KB/tree"
minidocs api PUT "/api/console/$ORG/kbs/$KB" --data '{"description":"新描述"}'
```

## 10. 红线

- 删除、覆盖、强制解锁前先确认；先 `--dry-run` 看范围，再 `--yes`。
- 令牌只放配置文件或环境变量，**绝不写进仓库、脚本、日志、提交信息或回复正文**。
- 迁移只读源目录，不要改动或删除用户的原始资料。
- 不自行修改服务端配置与上限；需要更大批量时让站点管理员调整。
- 不发布、不分享、不改站点治理配置——CLI 没有这些命令，需要时让用户在控制台操作。
- 412 不重试旧内容；409/40902 不绕过锁；4xx 不盲目重试。
