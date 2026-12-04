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
SERVE_CACHE_TTL_MINUTES=10
```

`FEINIAO_*` 是飞鸟云登录信息，`SERVE_USER`、`SERVE_PASSWORD` 是服务认证信息，
均需填写。密码含 `#` 或空格时使用引号，修改配置后重启服务。

`SERVE_CACHE_TTL_MINUTES` 控制订阅文件的有效期，单位为分钟，默认 `10`；
未配置或留空时使用默认值，配置值须为大于 `0` 的数字，可使用小数。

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

- 官网地址列表优先从
  `https://cdn.jsdelivr.net/gh/feiniaoyun/feiniaoyun/README.md` 获取；
  请求失败、超时、响应读取失败或列表中没有可用地址时，改用
  `https://raw.githubusercontent.com/feiniaoyun/feiniaoyun/refs/heads/main/README.md`
  重试一次。两个来源均失败时，本次更新失败并保留旧订阅。
- 无文件：立即发起更新，等待生成后返回；更新失败返回 `503`。
- 有文件且未过期：直接返回文件，不触发更新。
- 有文件且已过期：发起更新并等待完成，成功返回新文件，失败返回旧文件。
- 以 `dist/subscribe.yaml` 的修改时间计算有效期，达到有效期即视为过期；
  默认有效期为 10 分钟，重启服务或手动更新后仍按文件修改时间判断。
- 同时最多运行一个更新任务，并发请求共享任务结果；更新失败不刷新文件有效期，
  下次请求可继续重试。
- `/subscribe` 不设服务端等待超时；更新脚本的每个网络请求独立超时 30 秒。

局域网访问可设置 `SERVE_HOST=0.0.0.0`。公网部署请通过 HTTPS 反向代理访问，
并自行配置代理和客户端的等待超时。

`.env.local`、`dist/` 和依赖目录已被 Git 忽略。
