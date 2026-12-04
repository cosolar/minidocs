---
name: minidocs-kb-ops
description: 通过 HTTP API 操作 MiniDocs（极简智库）内容：创建知识库、建文件夹、新建/修改文档、上传图片、把本地目录或压缩包批量导入（迁移）到知识库并核对结果。当用户要求「把资料导入 MiniDocs」「迁移知识库」「批量建文档/目录」「整理知识库结构」时使用。
---

# MiniDocs 内容操作（Agent 版）

只做一件事：用 HTTP 接口在 MiniDocs 里建库、建目录、写文档、批量导入。
所有结论以接口实际返回为准，不要凭猜测拼路径或覆盖内容。

## 0. 前置条件

需要两样东西，缺一样就问用户要，不要尝试绕过：

1. **站点地址** `BASE`
   - 官方镜像：`http://<服务器IP或域名>`（没有 `/minidocs` 前缀）
   - 本地开发：`http://localhost:9098/minidocs`
2. **访问令牌** `TOKEN`，形如 `mdt_xxx`
   - 用户在「管理台 → 账号设置 → 访问令牌」新建，权限选**读写**；
   - 令牌只在创建时显示一次，让用户自行保存，**不要写进仓库、日志或聊天记录**；
   - 请求头统一：`Authorization: Bearer $TOKEN`。

> 不要用用户名 + 密码走 `/api/auth/login`：登录需要人机验证票据（要按图点选），
> 连续输错还会切换到邮箱验证码。脚本操作一律用访问令牌。
> 只读令牌对 POST/PUT/DELETE 一律 403。

先确认服务可达：

```bash
curl -s -o /dev/null -w '%{http_code}\n' "$BASE/api/portal/site"   # 期望 200
```

## 1. 确定组织（org）

路径里的 `{org}` 是**组织 slug**，不是用户名。取当前账号的组织：

```bash
curl -s "$BASE/api/me" -H "Authorization: Bearer $TOKEN"
```

返回 `data.tenants[].slug`（个人组织通常形如 `u-admin`）。之后所有内容操作都在
`$BASE/api/console/$ORG/...` 下；不是该组织成员会得到 404。

## 2. 创建知识库

```bash
curl -s -X POST "$BASE/api/console/$ORG/kbs" \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{"name":"产品手册","visibility":"private","description":"迁移测试","sourceType":"local"}'
```

- `visibility`：`public`（门户可见）/ `org`（组织内）/ `private`（仅自己与授权成员）。
- 返回 `data.slug`，后续路径都用这个 slug。
- **slug 由 name 生成**：name 含中文时 slug 也会带中文，URL 里必须百分号编码。
  想省事就让用户用英文/拼音建库名。
- 同名库会得到 `40900 ALREADY_EXISTS`。

常用查询：

```bash
curl -s "$BASE/api/console/$ORG/kbs?page=1&size=50" -H "Authorization: Bearer $TOKEN"   # 列表
curl -s "$BASE/api/console/$ORG/kbs/$KB"            -H "Authorization: Bearer $TOKEN"   # 详情
curl -s "$BASE/api/console/$ORG/kbs/$KB/tree"       -H "Authorization: Bearer $TOKEN"   # 目录树
```

## 3. 建文件夹与文档

**文件夹**（父目录会自动创建；已存在返回 `40901`）：

```bash
curl -s -X POST "$BASE/api/console/$ORG/kbs/$KB/dir" \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{"path":"迁移/指南"}'
```

**新建文档**（路径相对知识库根、带 `.md`；扩展名可省略、服务端会补；
父目录不存在会自动建；内容为空时默认写入 `# 文件名`）：

```bash
curl -s -X POST "$BASE/api/console/$ORG/kbs/$KB/doc" \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{"path":"迁移/指南/入门.md","content":"# 入门\n\n正文"}'
```

**修改已有文档必须按四步走**（直接 PUT 会 403）：

```bash
P=$(python3 -c "import urllib.parse,sys;print(urllib.parse.quote(sys.argv[1]))" '迁移/指南/入门.md')

# 1) 加锁（60 秒有效；长任务中途再 POST 一次即续期）
curl -s -X POST "$BASE/api/console/$ORG/kbs/$KB/lock?path=$P" -H "Authorization: Bearer $TOKEN"

# 2) 读取原文，记下 size 与 modifiedAt 作为保存基线
curl -s "$BASE/api/console/$ORG/kbs/$KB/doc?path=$P" -H "Authorization: Bearer $TOKEN"

# 3) 保存：baseSize / baseMtime 必须原样使用第 2 步返回的值
curl -s -X PUT "$BASE/api/console/$ORG/kbs/$KB/doc" \
  -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{"path":"迁移/指南/入门.md","content":"# 入门\n\n新正文","baseSize":123,"baseMtime":"2026-12-04T08:28:49.8503962"}'

# 4) 释放锁
curl -s -X DELETE "$BASE/api/console/$ORG/kbs/$KB/lock?path=$P" -H "Authorization: Bearer $TOKEN"
```

其它文档操作：

| 操作 | 请求 |
| --- | --- |
| 重命名 | `POST .../doc/rename`，`{"path":"a/b.md","name":"新名字"}` |
| 移动 | `POST .../doc/move`，`{"path":"a/b.md","targetDir":"x/y"}` |
| 删除 | `DELETE .../doc?path=<编码后的路径>`（目录会连带内容） |
| 批量删除 | `POST .../doc/batch-delete`，`{"paths":["a.md","b/"]}` |
| 强制重扫磁盘 | `POST .../tree/refresh`（走 API 的增删改会自动失效缓存，一般不用） |

## 4. 批量导入 / 迁移（重点）

一个接口同时收 Markdown、图片和 zip：

```
POST $BASE/api/console/$ORG/kbs/$KB/import     （multipart/form-data）
字段：
  files      必填，可多个；支持 .md、图片、.zip
  targetDir  可选，导入到知识库的哪个子目录（不存在会自动建）
  paths      可选，JSON 数组，与 files 同序；用来还原每个文件原本所在的子目录
```

**语义（务必先跟用户说清）**：

- zip 就是**普通解压**：压缩包里是什么结构，库里就长什么结构，**最外层目录也保留**；
- 同名文件直接覆盖，不提示；
- 自动跳过 `.git`、`node_modules`、`.minidocs.json` 等系统条目；
- 导入后自动刷新目录树缓存，不需要再手动 refresh；
- 上限：单次 5000 个条目、请求 50MB；单个 Markdown 2MB、单张图片 20MB；
- 返回 `data.imported / skipped / failed / messages`，`failed > 0` 要逐条看 `messages`。

**迁移整棵目录**（先打包再上传，保留外层目录）：

```bash
# Linux / macOS
cd /path/to/资料
zip -r /tmp/pack.zip 我的资料

curl -sS -X POST "$BASE/api/console/$ORG/kbs/$KB/import" \
  -H "Authorization: Bearer $TOKEN" \
  -F "files=@/tmp/pack.zip" \
  -F "targetDir=迁移"
```

```powershell
# Windows PowerShell
Compress-Archive -Path '.\我的资料' -DestinationPath '.\pack.zip' -Force
curl.exe -sS -X POST "$BASE/api/console/$ORG/kbs/$KB/import" `
  -H "Authorization: Bearer $TOKEN" `
  -F "files=@pack.zip" -F "targetDir=迁移"
```

**单文件或少量文件**（上传多个文件时用 `paths` 指定各自子目录）：

```bash
curl -sS -X POST "$BASE/api/console/$ORG/kbs/$KB/import" \
  -H "Authorization: Bearer $TOKEN" \
  -F 'files=@./a.md' -F 'files=@./b.md' \
  -F 'paths=["指南","指南/进阶"]' \
  -F "targetDir=迁移"
```

**迁移前先整理源目录**：

1. 去掉 `.git`、`node_modules`、临时文件、隐藏的系统文件；
2. 单张超过 20MB 的图片先压缩，否则会在 `messages` 里报失败；
3. 先导一个含 2~3 个文件的小目录，用第 5 步核对结构，再导全量；
4. 源系统（Notion / Obsidian / 语雀）导出的内部链接不会自动改写，导入后按需修正。

## 5. 导入后核对

```bash
curl -s "$BASE/api/console/$ORG/kbs/$KB/tree" -H "Authorization: Bearer $TOKEN"
```

逐项确认：目录层级、文件名、文档数量是否符合预期；抽查一篇原文：

```bash
curl -s "$BASE/api/console/$ORG/kbs/$KB/doc?path=<编码后的路径>" \
  -H "Authorization: Bearer $TOKEN"
```

## 6. 图片

- 单独上传：`POST .../upload`，multipart 字段 `file`，返回 `data.path`，形如 `assets/xxx.png`；
- 图片落在知识库根的 `assets/` 下：根目录文档直接写 `![](assets/xxx.png)`；
  子目录文档按相对路径写 `![](../assets/xxx.png)`（嵌套更深就多加 `../`）；
- 更省事的方式是把图片和 Markdown 一起打进 zip 导入，相对路径原样保留。

## 7. 错误速查

统一响应 `{"code":0,"message":"ok","data":...}`；`code != 0` 即失败。

| code | 含义 | 处理 |
| --- | --- | --- |
| 40000 | 参数不合法（路径为空、名称非法） | 检查 path/name，不要以 `/` 开头 |
| 40100 | 未登录或令牌无效 | 让用户重新提供 `mdt_` 令牌 |
| 40300 | 无权限（含只读令牌做写操作） | 换读写令牌，或让库管理员授权 |
| 40301 | 账号被停用 | 联系管理员 |
| 40400 | 不存在，或你不是该组织成员 | 核对 org / slug / path；越权一律 404 |
| 40900 | 同名资源已存在 | 换名字，不要重复建 |
| 40901 | 目标文件/目录已存在 | 改用保存流程或换路径 |
| 40902 | 文档被他人加锁 | 等锁过期（60 秒）或让持有人释放 |
| 41200 | 保存基线过期（文件已被改动） | 重新读取、重新加锁后再写，**不要强推旧内容** |
| 41300 | 文件过大 | 压缩图片或拆分导入 |
| 429xx | 触发限流 | 等 60 秒再试 |
| 50000 | 服务端异常 | 记录请求与时间，交给维护者 |

## 8. 红线

- 删除、覆盖前先向用户确认；`targetDir` 选错会把内容铺到错误位置。
- 不要在命令、日志、提交里出现 `mdt_` 令牌或用户密码；令牌只放环境变量。
- 迁移只读源目录，不要改动或删除用户的原始资料。
- 大批量导入前先小批量试跑，并保留失败清单。
