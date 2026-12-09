<p align="center">
  <img src="docs/assets/logo.webp" height="90" alt="MiniDocs 极简智库" />
</p>

<h1 align="center">极简智库 · MiniDocs</h1>

<p align="center">开源 Markdown 知识库，也是一套能被 AI 直接管理的智库。</p>

<p align="center">
  <code>建库</code> <code>批量导入</code> <code>文档读写</code> <code>封面</code> <code>Agent 友好</code>
</p>

<p align="center">
  <a href="https://github.com/cosolar/minidocs/actions/workflows/ci.yml"><img src="https://github.com/cosolar/minidocs/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-Apache--2.0-blue.svg" alt="License: Apache-2.0"></a>
  <img src="https://img.shields.io/badge/Java-17%2B-orange.svg" alt="Java 17+">
  <img src="https://img.shields.io/badge/Node.js-20%2B-339933.svg" alt="Node.js 20+">
  <img src="https://img.shields.io/badge/Agent-Skill-6f42c1.svg" alt="Agent Skill">
</p>

<p align="center">
  <img src="docs/assets/readme-cover.webp" alt="极简智库 MiniDocs：让 Markdown 成为你的知识门户" />
</p>

## 📖 MiniDocs 是什么

MiniDocs 是一款开源知识分享服务平台打造的轻量化、高性能知识库，主打多知识库独立管理、树形文档架构、原生 Markdown 创作、精细化分类标签与权限管控能力。无需复杂部署，即可快速为个人博主、小型团队、工作室搭建专属结构化知识库，完美适配笔记归档、项目文档、教程手册、团队协作资料等各类内容场景。

> 轻量、可私有部署的 Markdown 知识库平台 —— 写作、阅读、分享、权限一条线。
> 后端纯 REST，前端单 SPA，数据留在自己的服务器。

**在线演示：<https://docs.minims.cn>**

**使用指南：<https://docs.minims.cn/share/minidocs>**

MiniDocs 面向「自己维护一批文档、并且要把它分享出去」的团队：内部用多组织与细粒度权限管起来，
对外用一条链接就能读（可加口令与有效期），不需要对方注册账号。

- **人用**：浏览器里写作、阅读、分享，支持 GFM、Mermaid、KaTeX、提示块与多套阅读主题。
- **AI 用**：配套统一 CLI `minidocs-cli` 的 `minidocs app` 命名空间与 `minidocs-app` 技能包，
  把「加锁 → 读基线 → 保存 → 解锁」、路径编码、批量导入、失败重试固化成命令，
  Agent 不需要每次照着文档拼请求。

## 🤖 一句话安装技能包

技能已随统一 CLI 仓库分发。把下面这段发给你的 AI 助手（Claude Code / Cursor / Codex / TRAE 等支持 Skills 的宿主），它会完成 CLI 与技能安装，并验证命令：

```text
请帮我安装自建 MiniDocs 的 Agent 技能：
1. 安装 CLI：npm install -g minidocs-cli
2. 安装技能：npx skills add cosolar/minidocs-cli -g -s minidocs-app
3. 确认 minidocs-app/SKILL.md 的 name 与目录名一致
4. 运行 minidocs --version、minidocs app --help 验证，并报告安装路径
5. 不要读取或输出用户的 mdt_ 访问令牌
```

如果只想手动安装技能，可把本仓库的 `.agent/skills/minidocs-app` 复制到宿主的用户级 skills 目录；详细位置见 [INSTALL.md](.agent/skills/minidocs-app/INSTALL.md)。

> 如果你用的是 Halo 插件版，请改用 `minidocs-halo` 技能与 `minidocs halo` 命令。

装好之后，可以直接对助手说：

| 你说 | 它会做 |
| --- | --- |
| 「把 `./资料` 导入 MiniDocs 的 `迁移` 目录，先 dry-run」 | 预览文件数、体积、跳过项，再分批导入 |
| 「把 `产品手册` 的封面换成 `./cover.png`，标签加 `手册`、`对外`」 | 上传封面、更新标签与描述 |
| 「读一下 `指南/安装.md`，把第 2 步改清楚」 | 读原文、按基线保存，冲突时返回 412 而不是强推 |
| 「把 `旧目录` 删掉，先给我看影响范围」 | `--dry-run` 列出范围，确认后才删除 |

## ✨ 特性

**写作**

- Markdown（GFM）编辑与实时预览：表格、任务列表、代码块语法高亮 + 一键复制
- Mermaid 图、KaTeX 公式、Admonition 提示块（`> [!NOTE]` / `[!WARNING]` / `[!TIP]` …）
- 正文行内高亮 `==文字==`，正文配色按元素分工（代码 / 表格 / 引用 / 标题各有其色）
- 目录树与标签、frontmatter 元信息、正文大纲（TOC）与锚点跳转
- 多人协作：编辑锁（60s 续期，超时自动让位）、乐观并发（基线 size/mtime，冲突返回 412）

**阅读**

- 阅读页与分享页共用同一条渲染管线，所见即所得
- 明亮 / 暗黑主题；阅读设置可切换阅读主题包（内置十套，管理员可安装 / 卸载自定义主题、指定新访客的默认主题）、
  正文字号与字体（思源黑体、霞鹜文楷、站酷快乐体等）；分享页还可调正文宽度
- 上 / 下一篇导航、站内全文检索（内存倒排索引，命中直达标题）

**分享**

- 整库分享或单篇分享；访问口令、有效期、导航菜单（分享者自选顶栏入口）
- 自定义短链：6–32 位字母数字与 `-_`，全局唯一（跨组织查重），可随时更换
- 访问量按知识库 PV 计：打开或刷新分享页各算一次，站内切换文章不重复计；独立访客按天去重
- 链接可撤销；换短链会二次确认，旧链接立即失效

**组织与权限**

- 多租户（组织），注册即自动建一个个人组织
- 角色 OWNER / EDITOR / VIEWER；库可见性 public / org / private；维护范围 owner_only / members / org_all
- 维护名单、入组申请、操作审计（留痕但不记录 token 与密码）
- 平台治理：用户管理、站点名称与 Logo

**工程**

- 单 SPA 一次构建；页面部署在站点根，接口走独立前缀，前后端可分离部署
- 严格 CSP 与安全响应头；分享 Cookie HMAC 签名、作用域为根；越权统一按 404 处理（不泄露存在性）
- SQLite / MySQL 双方言，内容迁移脚本随 jar 启动自动执行

## 🚀 先有一个 MiniDocs

技能包需要一个可访问的 MiniDocs 地址和 `mdt_` 访问令牌。没有现成实例时，Docker 一条命令起一个：

```bash
export ADMIN_PASS='换成一个强密码'
export JWT_SECRET='至少32字符，以后每次重启都保持一致'

docker volume create minidocs-data

docker run -d --name minidocs --restart unless-stopped \
  -p 9098:9098 \
  -e ADMIN_PASS="$ADMIN_PASS" \
  -e JWT_SECRET="$JWT_SECRET" \
  -v minidocs-data:/data \
  minimscn/minidocs:latest
```

打开 `http://服务器IP:9098`，用 `admin` / `ADMIN_PASS` 登录，**立刻改密码**；
然后在「管理台 → 账号设置 → 访问令牌」新建一个读写令牌。

完整的 SQLite / MySQL、反代、备份与升级见
[部署指南](docs/01-使用手册/02-快速安装/01-使用%20Docker%20部署.md)。

## 🛠️ 手动安装 CLI

```bash
npm install -g minidocs-cli   # 要求 Node.js >= 22
minidocs --version
minidocs app --help
```

自建平台的所有命令都在 `minidocs app` 命名空间下。旧版独立 CLI（`cli/`，0.2.0）已并入统一 CLI，仅保留源码与测试，不再推荐安装。

## ⚡ 30 秒上手

```bash
# 1. 保存地址与令牌（令牌在「账号设置 → 访问令牌」创建，权限选读写）
minidocs app login --base https://docs.example.com --token mdt_xxx

# 2. 建库并设为默认
minidocs app kb create 产品手册 --visibility org --use

# 3. 先预览，再导入
minidocs app import ./资料 --target 迁移 --dry-run
minidocs app import ./资料 --target 迁移

# 4. 核对结构
minidocs app tree
```

本地开发的后端地址是 `http://localhost:9098/minidocs`，**要带 `/minidocs`**；
官方镜像通常是 `https://docs.example.com`，没有这层前缀。

## ⌨️ 常用命令

| 类别 | 命令 |
| --- | --- |
| 认证 | `app login` / `app logout` / `app whoami` |
| 组织 | `app org list` / `app org members` / `app org use` |
| 知识库 | `app kb list` / `create` / `show` / `update` / `cover` / `maintain` / `member` / `use` / `rm` |
| 目录与文档 | `app tree` / `app doc get` / `new` / `put` / `rm` / `mv` / `rename` / `mkdir` / `lock` / `unlock` |
| 批量导入 | `app import <目录\|zip\|文件...> --target <子目录>` |
| 图片 | `app asset upload <图片> --doc <文档>` |
| 检索 | `app search <关键词> --kb <slug>` |
| 兜底 | `app api <GET\|POST\|PUT\|DELETE> </api/...>` |

以上命令均省略了 `minidocs` 前缀，完整形式如 `minidocs app kb list`。

`doc put` 内部完成加锁、读基线、保存、释放锁；内容没变会跳过，`412` 返回退出码 `7`，
不会把旧内容强推上去。`import` 默认每批 500 个 / 30MB，5xx 与 429 自动退避重试，
失败项汇总后退出码 `10`。

完整命令、导入语义与退出码见 [minidocs-app 命令参考](.agent/skills/minidocs-app/references/commands.md)；统一 CLI 仓库：<https://github.com/cosolar/minidocs-cli>。旧版 [cli/README.md](cli/README.md) 仅作历史参考。

## 📚 文档

- [使用手册](docs/01-使用手册/01-写在前面.md) —— 注册登录、组织成员、写作、分享与权限模型
- [部署指南](docs/01-使用手册/02-快速安装/01-使用%20Docker%20部署.md) —— Docker、MySQL、反代、备份与升级
- [开发者指南](docs/02-开发者指南/01-写在前面.md) —— 本地启动、仓库地图、六条硬约定、测试与发版
- [CLI 详细说明](https://github.com/cosolar/minidocs-cli) —— 统一 CLI 的安装、命令、导入语义、JSON 输出与退出码
- [旧版 CLI（历史）](cli/README.md) —— 0.2.0 独立 CLI，已并入统一 CLI

## 💻 开发

```bash
# 后端本地启动（dev profile + SQLite，默认 9098）
cd backend && mvn spring-boot:run

# 前端热更新（默认 5173，接口代理到 9098）
cd front && npm install --include=dev && npm run dev

# 后端测试
cd backend && mvn test

# 旧版 CLI 测试（统一 CLI 已迁至 cosolar/minidocs-cli）
cd cli && node --test
```

本地页面是 <http://localhost:5173>，接口在 `http://localhost:9098/minidocs`；
默认管理员 `admin / admin123`，**首次登录后请立刻改密码**。

## 🤝 贡献

欢迎 issue 与 PR。开始之前请先读 [贡献指南](CONTRIBUTING.md) 与
[行为准则](CODE_OF_CONDUCT.md)；安全问题请按 [SECURITY.md](SECURITY.md) 私下报告。

## 📄 License

本项目以 [Apache License 2.0](LICENSE) 发布，可自由使用、修改与分发（含商业用途），
需保留版权与许可声明。除非另有说明，提交到本仓库的贡献默认按 Apache-2.0 授权。
