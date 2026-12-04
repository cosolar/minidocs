# 使用 MySQL

默认的 SQLite 适合个人和小团队；多人协作或已有数据库运维体系时，可以改用 MySQL 8.0。文档正文仍然以文件形式保存在 `/data/vaults`，数据库只存元数据。

## 第 1 步：准备数据库

在 MySQL 8.0 里创建空库和账号：

```sql
CREATE DATABASE minidocs DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_general_ci;
CREATE USER 'minidocs'@'%' IDENTIFIED BY '改成强密码';
GRANT ALL PRIVILEGES ON minidocs.* TO 'minidocs'@'%';
FLUSH PRIVILEGES;
```

**不需要导入任何 SQL 文件**。容器第一次启动时会自动建表并执行迁移脚本；库里已有旧版本的表时，迁移会按版本号增量执行，不会清空数据。

## 第 2 步：启动容器

把 `DB_URL` 里的地址换成实际的 MySQL 地址：

```bash
docker run -d --name minidocs --restart unless-stopped \
  -p 9098:9098 \
  -e ADMIN_PASS="$ADMIN_PASS" \
  -e JWT_SECRET="$JWT_SECRET" \
  -e SPRING_PROFILES_ACTIVE=prod \
  -e DB_URL="jdbc:mysql://10.0.0.5:3306/minidocs?useUnicode=true&characterEncoding=utf8&serverTimezone=Asia/Shanghai&allowPublicKeyRetrieval=true&useSSL=false" \
  -e DB_USER=minidocs \
  -e DB_PASSWORD='改成强密码' \
  -v minidocs-data:/data \
  minimscn/minidocs:latest
```

MySQL 也在 Docker 里时，`DB_URL` 的主机写容器名（例如 `mysql`），并让两个容器处于同一个 Docker 网络：

```bash
docker network create minidocs-net
# 两个容器都加 --network minidocs-net
```

## 第 3 步：确认建表成功

```bash
docker logs -f minidocs
```

看到「数据库迁移完成，共应用 N 个脚本」即建表成功。直接查库确认：

```bash
mysql -h 10.0.0.5 -uminidocs -p minidocs -e 'SHOW TABLES;'
```

应能看到 `users`、`tenant`、`knowledge_base`、`shares`、`site_config`、`audit_log` 等表。

## 用 Compose 一次启动 MySQL + MiniDocs

```yaml
services:
  mysql:
    image: mysql:8.0
    restart: unless-stopped
    environment:
      MYSQL_ROOT_PASSWORD: '改成root密码'
      MYSQL_DATABASE: minidocs
      MYSQL_USER: minidocs
      MYSQL_PASSWORD: '改成强密码'
      TZ: Asia/Shanghai
    command: --character-set-server=utf8mb4 --collation-server=utf8mb4_general_ci
    volumes:
      - mysql-data:/var/lib/mysql
    healthcheck:
      test: ["CMD-SHELL", "mysqladmin ping -h 127.0.0.1 -uroot -p$$MYSQL_ROOT_PASSWORD"]
      interval: 5s
      timeout: 3s
      retries: 30

  minidocs:
    image: minimscn/minidocs:latest
    restart: unless-stopped
    depends_on:
      mysql:
        condition: service_healthy
    ports:
      - "9098:9098"
    environment:
      ADMIN_PASS: '换成强密码'
      JWT_SECRET: '至少32位随机字符串'
      SPRING_PROFILES_ACTIVE: prod
      DB_URL: "jdbc:mysql://mysql:3306/minidocs?useUnicode=true&characterEncoding=utf8&serverTimezone=Asia/Shanghai&allowPublicKeyRetrieval=true&useSSL=false"
      DB_USER: minidocs
      DB_PASSWORD: '改成强密码'
    volumes:
      - minidocs-data:/data

volumes:
  mysql-data:
  minidocs-data:
```

```bash
docker compose up -d
```

`MYSQL_DATABASE: minidocs` 会先建好空库，表仍由应用启动时创建。

## 注意事项

- MySQL 数据用 `mysqldump` 备份，`/data` 卷仍要备份，里面是文档正文与图片。
- 升级镜像时新增的迁移脚本会自动执行，不要手工改数据库结构。
- 连接串里的 `serverTimezone=Asia/Shanghai` 建议保留，避免时间字段出现时区偏差。

## 接下来

- 备份与升级：[备份与升级](../04-其他指南/01-备份与升级.md)
- 配置项说明：[配置说明](04-配置说明.md)
