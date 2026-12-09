# minidocs-app 技能安装

本技能遵循 [Agent Skills 开放标准](https://agentskills.io)（`SKILL.md`），用于让 AI 智能体通过
`minidocs app ...` 管理**独立部署的 MiniDocs**（https://github.com/cosolar/minidocs）。

## 前置条件

1. **Node.js >= 22**。
2. 安装 CLI：

   ```bash
   npm install -g minidocs-cli
   minidocs --version
   ```

3. 一个可访问的 MiniDocs 实例，例如 `https://docs.example.com`；
   本地开发通常是 `http://localhost:9098/minidocs`（要带 context-path）。
4. 一个 `mdt_` 开头的**读写**访问令牌（管理台 → 账号设置 → 访问令牌）。

## 安装技能

### 方式一：skills CLI（推荐）

```bash
# 从统一 CLI 仓库安装到当前宿主的用户级目录
npx skills add cosolar/minidocs-cli -g -s minidocs-app
```

### 方式二：手动复制

把 `.agent/skills/minidocs-app` **整个目录**复制到目标智能体的 skills 目录，目录名保持
`minidocs-app`（必须与 `SKILL.md` 的 `name` 一致）。

```bash
# Claude Code（用户级）
mkdir -p ~/.claude/skills
cp -r .agent/skills/minidocs-app ~/.claude/skills/

# Windows PowerShell
New-Item -ItemType Directory -Path "$HOME\.claude\skills" -Force
Copy-Item -Path .agent\skills\minidocs-app -Destination "$HOME\.claude\skills\" -Recurse
```

常见位置：

| 智能体 | 用户级 | 项目级 |
| --- | --- | --- |
| Claude Code | `~/.claude/skills/` | `.claude/skills/` |
| OpenAI Codex | `~/.agents/skills/` | `.agents/skills/` |
| GitHub Copilot | `~/.agents/skills/` | `.agents/skills/` |
| OpenCode | `~/.config/opencode/skills/` | `.opencode/skills/` |
| TRAE | TRAE 技能目录 | `.trae/skills/` |

## 首次认证

```bash
minidocs app login --base https://docs.example.com --token mdt_xxx
minidocs app whoami
minidocs app org list
```

配置写入独立的 `app.json`，与 Halo profile 完全隔离；也可使用
`MINIDOCS_APP_BASE`、`MINIDOCS_APP_TOKEN`、`MINIDOCS_APP_ORG`、`MINIDOCS_APP_KB`、
`MINIDOCS_APP_CONF` 环境变量。

## 校验

```bash
# 查看技能格式（需安装 uv / uvx）
uvx skilllint@latest check .agent/skills/minidocs-app

# 验证 CLI 与技能命令一致
minidocs app --help
minidocs app kb --help
minidocs app doc --help
```
