# 反向代理与 HTTPS

官方单镜像本身监听 9098，页面在站点根 `/`，接口在 `/api`。公网使用时建议在前面放一层 Nginx 或 Caddy，负责域名、HTTPS 和证书。

> [!IMPORTANT]
> 反向代理必须代理到站点根，不要挂到子目录（例如 `example.com/docs/`）。页面是按站点根构建的，挂子目录会导致资源和接口路径错位。

## Nginx 示例

```nginx
server {
    listen 80;
    server_name kb.example.com;

    # 上传图片与导入文档的请求体上限，略大于应用自身的 60MB
    client_max_body_size 60m;

    location / {
        proxy_pass http://127.0.0.1:9098;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
}
```

配好 HTTPS 证书后，把 `listen 80` 改成 443 并按常规方式加载证书即可。

官方镜像的启动脚本已经带上了：

```text
--server.forward-headers-strategy=framework
```

后端会识别 `X-Forwarded-Proto` / `X-Forwarded-For`，分享链接等对外地址不会变成内网 `http://` 地址。

## Caddy 示例

```caddyfile
kb.example.com {
    reverse_proxy 127.0.0.1:9098
}
```

Caddy 会自动申请并续期 HTTPS 证书。

## 配好代理后还要做一步

登录管理端，进入「站点设置」（`/platform/site`），把「分享链接前缀」填成对外地址，例如：

```text
https://kb.example.com
```

保存后立即生效，不需要重启容器。如果这一项留空，系统会按当前请求推导，反向代理配置不完整时容易生成打不开的分享链接。

## 排查

| 现象 | 处理 |
| --- | --- |
| 页面能开，接口 404 | 确认反代到站点根，没有额外加路径前缀 |
| 图片裂图、控制台报 404 | 检查 `X-Forwarded-Proto` 与实际协议是否一致 |
| 分享链接指向内网地址 | 在「站点设置」里显式配置分享链接前缀 |
| 上传大图失败 | 调大 Nginx 的 `client_max_body_size` |

## 接下来

- 站点品牌与分享前缀：[站点设置](../03-开始使用/08-站点设置.md)
- 备份与升级：[备份与升级](../04-其他指南/01-备份与升级.md)
