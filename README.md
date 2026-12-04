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
- **AI 用**：配套 `minidocs` 与技能包，把「加锁 → 读基线 → 保存 → 解锁」、
  路径编码、批量导入、失败重试固化成命令，Agent 不需要每次照着文档拼请求。

## 🤖 一句话安装技能包

把下面这段发给你的 AI 助手（Claude Code / Cursor / Codex / 豆包等支持 skills 的宿主），
它会下载技能包并安装到用户级 skills 目录：

**将以下 Prompt 复制到你的 AI 助手中，即可完成技能安装**（点代码块右上角复制）

```text
请下载并安装
https://github.com/cosolar/minidocs/releases/download/cli-v0.2.0/minidocs-cli-skill.zip
到当前 AI Agent 宿主的用户级 skills 目录，仅安装当前宿主。技能包已自带 CLI，
安装后运行 `node <技能目录>/cli/bin/minidocs-cli.js --version` 验证并报告安装路径；
不要输出用户的完整访问令牌。
```

> **国内下载慢？** 把链接换成 `https://ghproxy.net/` + 原 GitHub 链接：
> `https://ghproxy.net/https://github.com/cosolar/minidocs/releases/download/cli-v0.2.0/minidocs-cli-skill.zip`
> 代理可用性会变，失效就换一个同类型代理。
> 
> 备注：国内github镜像代理：https://gh-proxy.com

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

技能包已经自带 CLI，下面的全局安装只是为了在终端里直接敲 `minidocs`：

```bash
npm i -g https://github.com/cosolar/minidocs/releases/download/cli-v0.2.0/minidocs-cli.tgz
minidocs --version
```

国内加速：

```bash
npm i -g https://ghproxy.net/https://github.com/cosolar/minidocs/releases/download/cli-v0.2.0/minidocs-cli.tgz
```

> 这个包从 GitHub Release 分发，不在 npm registry。升级时下载新 Release 重装，
> 不要用 `npm update`；npm 上的同名包是另一个项目。

## ⚡ 30 秒上手

```bash
# 1. 保存地址与令牌（令牌在「账号设置 → 访问令牌」创建，权限选读写）
minidocs login --base https://docs.example.com --token mdt_xxx

# 2. 建库并设为默认
minidocs kb create 产品手册 --visibility org --use

# 3. 先预览，再导入
minidocs import ./资料 --target 迁移 --dry-run
minidocs import ./资料 --target 迁移

# 4. 核对结构
minidocs tree
```

本地开发的后端地址是 `http://localhost:9098/minidocs`，**要带 `/minidocs`**；
官方镜像通常是 `https://docs.example.com`，没有这层前缀。

## ⌨️ 常用命令

| 类别 | 命令 |
| --- | --- |
| 认证 | `login` / `logout` / `whoami` |
| 组织 | `org list` / `org members` / `org use` |
| 知识库 | `kb list` / `create` / `show` / `update` / `cover` / `maintain` / `member` / `use` / `rm` |
| 目录与文档 | `tree` / `doc get` / `new` / `put` / `rm` / `mv` / `rename` / `mkdir` / `lock` / `unlock` |
| 批量导入 | `import <目录\|zip\|文件...> --target <子目录>` |
| 图片 | `asset upload <图片> --doc <文档>` |
| 检索 | `search <关键词> --kb <slug>` |
| 兜底 | `api <GET\|POST\|PUT\|DELETE> </api/...>` |

`doc put` 内部完成加锁、读基线、保存、释放锁；内容没变会跳过，`412` 返回退出码 `7`，
不会把旧内容强推上去。`import` 默认每批 500 个 / 30MB，5xx 与 429 自动退避重试，
失败项汇总后退出码 `10`。

完整命令、导入语义与退出码见 [cli/README.md](cli/README.md)。

## 📚 文档

- [使用手册](docs/01-使用手册/01-写在前面.md) —— 注册登录、组织成员、写作、分享与权限模型
- [部署指南](docs/01-使用手册/02-快速安装/01-使用%20Docker%20部署.md) —— Docker、MySQL、反代、备份与升级
- [开发者指南](docs/02-开发者指南/01-写在前面.md) —— 本地启动、仓库地图、六条硬约定、测试与发版
- [CLI 详细说明](cli/README.md) —— 命令、导入语义、JSON 输出与退出码

## 💻 开发

```bash
# 后端本地启动（dev profile + SQLite，默认 9098）
cd backend && mvn spring-boot:run

# 前端热更新（默认 5173，接口代理到 9098）
cd front && npm install --include=dev && npm run dev

# 后端测试
cd backend && mvn test

# CLI 测试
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
