# 使用 Docker 部署

这是最省事的方式：一个容器同时提供页面、接口和 SQLite 数据库，不需要另装数据库，也不需要自己构建代码。

## 前置条件

- 一台能装 Docker 的 Linux 服务器；Windows 可以在 WSL2 里执行本文命令（见文末「在 Windows + WSL 里部署」）
- Docker 20.10 及以上
- 防火墙或云服务器安全组已放行 9098 端口
- 可选：`curl`，用来在命令行确认接口是否正常；没装也可以直接用浏览器打开

## 第 1 步：准备两个必填参数

```bash
export ADMIN_PASS='换成一个强密码'
export JWT_SECRET="$(openssl rand -base64 48 | tr -dc 'A-Za-z0-9' | head -c 48)"
```

| 参数 | 说明 |
| --- | --- |
| `ADMIN_PASS` | 内置管理员 `admin` 的初始密码，只在第一次启动时生效 |
| `JWT_SECRET` | 登录令牌签名密钥，至少 32 个字符；以后每次重启都要用同一个值 |

生成后可以确认一下长度：

```bash
echo ${#JWT_SECRET}    # 期望输出 48
```

> [!WARNING]
> 这两个值不要使用示例或默认口令，也不要把它们发到聊天工具或提交进仓库。建议立刻存进密码管理器：`ADMIN_PASS` 之后修改环境变量不会改已有密码；换掉 `JWT_SECRET` 会让所有已登录用户立即掉线。

## 第 2 步：启动容器

```bash
docker run -d --name minidocs --restart unless-stopped \
  -p 9098:9098 \
  -e ADMIN_PASS="$ADMIN_PASS" \
  -e JWT_SECRET="$JWT_SECRET" \
  -v minidocs-data:/data \
  minimscn/minidocs:latest
```

| 参数 | 作用 |
| --- | --- |
| `--name minidocs` | 容器名，后面的日志、重启命令都用这个名字 |
| `--restart unless-stopped` | 服务器重启或进程异常退出后自动拉起（手动 `docker stop` 的除外） |
| `-p 9098:9098` | 把容器的 9098 端口映射到宿主机；只想本机访问可改成 `-p 127.0.0.1:9098:9098` |
| `-e ADMIN_PASS` / `-e JWT_SECRET` | 上一步准备的两个必填参数 |
| `-v minidocs-data:/data` | 数据卷，保存数据库、文档正文与站点资源 |

命令成功时只输出一行容器 ID：

```text
3f2c9a1b8d4e5f60718293a4b5c6d7e8f90123456789abcdef0123456789abcd
```

数据卷 `minidocs-data` 不存在时会自动创建，里面保存：

| 路径 | 内容 |
| --- | --- |
| `/data/minidocs.db` | SQLite 数据库 |
| `/data/vaults` | 知识库文档正文 |
| `/data/avatars` | 用户头像 |
| `/data/platform` | 知识库封面等平台文件 |
| `/data/site` | 站点 Logo、主题包等 |
| `/data/logs` | 运行日志 |

## 第 3 步：确认启动成功

首次启动要建表、写入内置主题，通常需要 30~90 秒。这期间状态显示 `(health: starting)` 是正常的，不要急着判失败。

```bash
# 30~90 秒后应显示 (healthy)
docker ps --filter name=minidocs --format '{{.Status}}'

# 期望 HTTP/1.1 200
curl -I http://127.0.0.1:9098/api/portal/site
```

正常输出类似：

```text
$ docker ps --filter name=minidocs --format '{{.Status}}'
Up About a minute (healthy)

$ curl -I http://127.0.0.1:9098/api/portal/site
HTTP/1.1 200
X-Content-Type-Options: nosniff
X-Frame-Options: SAMEORIGIN
```

想确认数据库确实建好了，可以查迁移日志：

```bash
docker logs minidocs | grep 迁移
```

首次启动会逐条打印应用过的脚本，最后汇总一句：

```text
应用迁移脚本 1 (V1__init.sql)
应用迁移脚本 2 (V2__tenant.sql)
...
应用迁移脚本 15 (V15__login_code.sql)
数据库迁移完成，共应用 15 个脚本
```

之后再重启，只会看到「数据库迁移检查完成，已是最新版本（dialect=sqlite）」。脚本数量会随版本增加，以你拉到的镜像为准；只要首次日志里出现过 `数据库迁移完成`，就说明建表成功。

启动不成功时按这个顺序排查：

| 现象 | 原因 | 处理 |
| --- | --- | --- |
| 容器刚起就退出 | 当前 shell 里没有 `ADMIN_PASS` / `JWT_SECRET` | 回到第 1 步重新 `export`，再执行第 2 步；`docker logs` 会明确提示缺少哪个 |
| `port is already allocated` | 9098 被别的程序占用 | 换一个宿主机端口，例如 `-p 9099:9098`，浏览器相应改成 9099 |
| 一直 `(unhealthy)` 或反复重启 | 首次启动还没完成，或内存不足 | 先 `docker logs --tail 100 minidocs` 看报错；确认机器至少有 1 GB 空闲内存 |
| `curl: command not found` | 系统没装 curl | 先 `apt install -y curl`，或跳过这条，直接看浏览器 |

## 第 4 步：登录并初始化

浏览器打开 `http://服务器IP:9098`，点右上角「登录」（也可以直接访问 `/login`）：

![登录页：输入部署时设置的账号密码，下方是人机验证入口](../../assets/deploy/01-login.webp)

1. 用户名 `admin`，密码是第 1 步设置的 `ADMIN_PASS`
2. 按页面提示完成一次人机验证：点开「点击完成人机验证」，依次点中提示的三个图形

![展开人机验证后，按顶部提示依次点选图形；点错会自动换一张](../../assets/deploy/02-captcha.webp)

3. 登录成功后进入知识库管理，左侧是账号设置、站点设置等入口

![登录成功后的知识库管理，此时还没有知识库](../../assets/deploy/03-workspace.webp)

接下来按[初始化](../03-开始使用/01-初始化.md)完成改密码、配站点信息和建第一个知识库。那篇文档里也放了每一步的界面截图。

## 在 Windows + WSL 里部署

Windows 上不必装 Linux 服务器，在 WSL2 里按上面步骤执行即可：

1. 确认 WSL 里的 Docker 可用：

   ```powershell
   wsl -e docker version
   ```

   能打印 Client 和 Server 两段版本信息就说明可用。用 Docker Desktop 的话，需要在设置里勾选「Use the WSL 2 based engine」并给对应发行版开启集成。

2. 在 WSL 终端里执行本文第 1~3 步。WSL 与 Windows 共享 `localhost`，直接在 Windows 浏览器打开 `http://localhost:9098` 即可。

3. WSL 在没有前台进程时会自动休眠，里面的容器也跟着停止。重新启动 WSL 后，只要 Docker 服务随之启动，`--restart unless-stopped` 就会把容器重新拉起，数据卷不会丢；但要长期对外服务，请让 WSL 保持运行，或把实例放到真正的 Linux 服务器上。

> [!TIP]
> 初次在 WSL 里启动后如果看到容器「刚起又重启」，通常就是 WSL 休眠导致的，不是镜像问题。保持一个 WSL 窗口打开，等状态变成 `(healthy)` 再继续。

## 常用维护命令

```bash
docker logs -f minidocs          # 持续查看日志，Ctrl+C 退出
docker logs --tail 100 minidocs  # 只看最近 100 行
docker restart minidocs          # 重启
docker stop minidocs             # 停止
docker rm -f minidocs            # 删除容器（数据卷保留）
```

> [!IMPORTANT]
> 删除容器后重新 `docker run` 时，`ADMIN_PASS` 可以换（数据库里已有账号，不会重建），但 `JWT_SECRET` 要沿用原来的值，否则所有人需要重新登录。数据卷必须继续挂载 `minidocs-data`。

## 接下来

- 第一次启动后的配置：[初始化](../03-开始使用/01-初始化.md)
- 要用 MySQL：[使用 MySQL](03-使用%20MySQL.md)
- 要配域名和 HTTPS：[反向代理与 HTTPS](05-反向代理与%20HTTPS.md)
- 要改端口、内存或其他参数：[配置说明](04-配置说明.md)
- 要备份和升级：[备份与升级](../04-其他指南/01-备份与升级.md)
