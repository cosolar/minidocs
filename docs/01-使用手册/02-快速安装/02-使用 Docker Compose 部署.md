# 使用 Docker Compose 部署

仓库里的 `deploy/docker-compose.standalone.yml` 是官方单镜像的 Compose 版本，参数与 [使用 Docker 部署](01-使用%20Docker%20部署.md) 相同，适合习惯用 Compose 管理容器的场景。需要 Docker Compose v2（即 `docker compose` 子命令，而不是旧的 `docker-compose`）。

## 第 1 步：准备 Compose 文件

把仓库里的 `deploy/docker-compose.standalone.yml` 复制到服务器，或者直接在仓库根目录执行。下面命令按「在仓库根目录执行」写；如果已经把文件复制到别处，把 `-f` 后面的路径换成实际位置。

文件里的关键配置：

| 配置 | 默认值 | 说明 |
| --- | --- | --- |
| `MINIDOCS_IMAGE` | `minimscn/minidocs:latest` | 镜像名与标签 |
| `MINIDOCS_PORT` | `9098` | 宿主机端口 |
| `ADMIN_PASS` | 必填 | 管理员初始密码 |
| `JWT_SECRET` | 必填 | 令牌签名密钥，至少 32 个字符 |
| `APP_MEMORY_LIMIT` | `1g` | 容器内存上限 |

## 第 2 步：准备两个必填参数

```bash
export ADMIN_PASS='换成一个强密码'
export JWT_SECRET="$(openssl rand -base64 48 | tr -dc 'A-Za-z0-9' | head -c 48)"
```

Compose 文件会检查这两个变量，未设置时直接报错，不会带着空口令启动。

## 第 3 步：启动

```bash
docker compose -f deploy/docker-compose.standalone.yml up -d
```

## 第 4 步：确认启动成功

```bash
docker compose -f deploy/docker-compose.standalone.yml ps
curl -I http://127.0.0.1:9098/api/portal/site
```

状态变成 `healthy`、接口返回 200 即启动成功。浏览器打开 `http://服务器IP:9098`，用 `admin` 和 `ADMIN_PASS` 登录。

## 常用维护命令

```bash
docker compose -f deploy/docker-compose.standalone.yml logs -f    # 查看日志
docker compose -f deploy/docker-compose.standalone.yml restart    # 重启
docker compose -f deploy/docker-compose.standalone.yml down       # 停止并删除容器（数据卷保留）
```

> [!TIP]
> `down` 默认不会删除数据卷。只有执行 `down -v` 才会连同数据一起删除，升级前不要误加 `-v`。

## 接下来

- 数据库换成 MySQL：[使用 MySQL](03-使用%20MySQL.md)
- 配域名和 HTTPS：[反向代理与 HTTPS](05-反向代理与%20HTTPS.md)
- 备份与升级：[备份与升级](../04-其他指南/01-备份与升级.md)
