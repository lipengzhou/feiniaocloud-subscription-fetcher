# 飞鸟云订阅更新与托管

自动更新飞鸟云 Clash/Mihomo YAML 订阅，通过 HTTP Basic Auth 提供 `/subscribe` 服务。

## 运行

需要 Node.js 22 或更新版本。在项目目录执行：

```bash
npm install
npm start
```

首次启动会从 `.env.example` 创建 `.env.local`，提示修改配置后退出。
填写以下配置，再运行 `npm start`：

```dotenv
FEINIAO_EMAIL=
FEINIAO_PASSWORD=
SERVE_USER=
SERVE_PASSWORD=
SERVE_HOST=127.0.0.1
SERVE_PORT=3000
```

`FEINIAO_*` 是飞鸟云登录信息，`SERVE_USER`、`SERVE_PASSWORD` 是服务认证信息，
均需填写。密码含 `#` 或空格时使用引号，修改配置后重启服务。

订阅地址：`http://127.0.0.1:3000/subscribe`。代理客户端需支持 HTTP Basic Auth。
可用 curl 验证，命令会提示输入密码：

```bash
curl --user your-username http://127.0.0.1:3000/subscribe
```

手动更新订阅：

```bash
npm run update
```

订阅保存到 `dist/subscribe.yaml`，结果日志保存到 `dist/update-log.txt`。

## 订阅规则

- 有缓存：立即返回缓存，响应发送完成后后台更新。
- 无缓存：等待首次生成；更新失败返回 `503`。
- 有缓存且上次更新成功：按任务启动时间限频，10 分钟内不重复更新。
- 无缓存或上次更新失败：可立即重试；同时最多运行一个更新任务。
- `/subscribe` 不设服务端等待超时；更新脚本的每个网络请求独立超时 30 秒。

局域网访问可设置 `SERVE_HOST=0.0.0.0`。公网部署请通过 HTTPS 反向代理访问，
并自行配置代理和客户端的等待超时。

`.env.local`、`dist/` 和依赖目录已被 Git 忽略。
