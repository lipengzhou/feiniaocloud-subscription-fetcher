'use strict';

const { createHash, timingSafeEqual } = require('node:crypto');
const { readFileSync, writeFileSync } = require('node:fs');
const fs = require('node:fs/promises');
const http = require('node:http');
const path = require('node:path');
const { parseEnv } = require('node:util');
const { run } = require('./update-subscription');

const DEFAULT_CACHE_TTL_MINUTES = 10;

function readLocalEnvFile(directory) {
  const envPath = path.join(directory, '.env.local');
  try {
    return readFileSync(envPath, 'utf8');
  } catch (error) {
    if (error.code !== 'ENOENT') {
      throw new Error('无法读取 .env.local，请检查文件权限');
    }
  }

  try {
    const template = readFileSync(path.join(directory, '.env.example'));
    try {
      writeFileSync(envPath, template, { flag: 'wx', mode: 0o600 });
      console.log('已从 .env.example 创建 .env.local，请修改该文件后重新运行 npm start');
      return null;
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
    }
    return readFileSync(envPath, 'utf8');
  } catch {
    throw new Error('无法从 .env.example 创建 .env.local，请检查模板文件和目录权限');
  }
}

function readServerConfig(directory) {
  const content = readLocalEnvFile(directory);
  if (content === null) return null;
  const config = parseEnv(content);
  const username = config.SERVE_USER;
  const password = config.SERVE_PASSWORD;
  if (!username?.trim() || !password) {
    throw new Error('.env.local 中的 SERVE_USER 和 SERVE_PASSWORD 均不能为空');
  }
  if (username.includes(':')) {
    throw new Error('SERVE_USER 不能包含冒号');
  }
  const port = Number(config.SERVE_PORT ?? 3000);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('SERVE_PORT 必须是 1 到 65535 之间的整数');
  }
  const cacheTtlMinutes = Number(
    config.SERVE_CACHE_TTL_MINUTES?.trim() || DEFAULT_CACHE_TTL_MINUTES,
  );
  const cacheTtlMs = cacheTtlMinutes * 60 * 1000;
  if (!Number.isFinite(cacheTtlMs) || cacheTtlMs <= 0) {
    throw new Error('SERVE_CACHE_TTL_MINUTES 必须是大于 0 的有效分钟数');
  }
  return {
    credentialHash: createHash('sha256').update(`${username}:${password}`, 'utf8').digest(),
    host: config.SERVE_HOST?.trim() || '127.0.0.1',
    port,
    cacheTtlMs,
  };
}

function isAuthenticated(authorization, credentialHash) {
  if (typeof authorization !== 'string') return false;
  const match = /^Basic[ \t]+([A-Za-z0-9+/]+={0,2})$/i.exec(authorization);
  if (!match) return false;
  const suppliedHash = createHash('sha256').update(Buffer.from(match[1], 'base64')).digest();
  return timingSafeEqual(suppliedHash, credentialHash);
}

function sendText(response, status, text, headers = {}) {
  response.writeHead(status, {
    'Content-Type': 'text/plain; charset=utf-8',
    'Cache-Control': 'no-store',
    ...headers,
  });
  response.end(text);
}

function createSubscriptionServer({
  directory = __dirname,
  config = readServerConfig(directory),
  runUpdate = run,
  now = Date.now,
} = {}) {
  if (config === null) return null;
  const subscriptionPath = path.join(directory, 'dist', 'subscribe.yaml');
  const {
    credentialHash,
    cacheTtlMs = DEFAULT_CACHE_TTL_MINUTES * 60 * 1000,
  } = config;
  let updatePromise = null;

  function startUpdate() {
    if (updatePromise) return updatePromise;
    updatePromise = Promise.resolve().then(() => runUpdate({ directory })).catch(() => {
      console.error('订阅更新任务执行失败');
      return false;
    }).finally(() => {
      updatePromise = null;
    });
    return updatePromise;
  }

  async function readSubscription() {
    // 从同一个文件句柄读取时间和内容，避免更新替换文件时两者不一致。
    const file = await fs.open(subscriptionPath, 'r');
    try {
      const { mtimeMs } = await file.stat();
      const content = await file.readFile();
      return { content, mtimeMs };
    } finally {
      await file.close();
    }
  }

  async function loadSubscription() {
    let cachedSubscription;
    try {
      cachedSubscription = await readSubscription();
      if (now() - cachedSubscription.mtimeMs < cacheTtlMs) {
        return cachedSubscription.content;
      }
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }

    try {
      if (!await startUpdate()) throw new Error();
      return (await readSubscription()).content;
    } catch {
      if (cachedSubscription) return cachedSubscription.content;
      const error = new Error('自动更新订阅失败');
      error.code = 'SUBSCRIPTION_UPDATE_FAILED';
      throw error;
    }
  }

  const server = http.createServer(async (request, response) => {
    if (!isAuthenticated(request.headers.authorization, credentialHash)) {
      sendText(response, 401, '需要有效的账号和密码\n', {
        'WWW-Authenticate': 'Basic realm="Subscription", charset="UTF-8"',
      });
      return;
    }

    let pathname;
    try {
      pathname = new URL(request.url, 'http://localhost').pathname;
    } catch {
      sendText(response, 400, '请求地址无效\n');
      return;
    }

    if (pathname !== '/subscribe') {
      sendText(response, 404, '未找到该地址\n');
      return;
    }
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      sendText(response, 405, '仅支持 GET 和 HEAD 请求\n', { Allow: 'GET, HEAD' });
      return;
    }

    response.setTimeout(0);
    try {
      const content = await loadSubscription();
      response.writeHead(200, {
        'Content-Type': 'application/yaml; charset=utf-8',
        'Content-Length': content.length,
        'Cache-Control': 'no-store',
      });
      response.end(request.method === 'HEAD' ? undefined : content);
    } catch (error) {
      if (error.code === 'SUBSCRIPTION_UPDATE_FAILED') {
        sendText(response, 503, '订阅自动更新失败，请稍后重试\n');
      } else {
        sendText(response, 500, '订阅文件读取失败\n');
      }
    }
  });
  server.requestTimeout = 0;
  server.setTimeout(0);
  return server;
}

function startServer() {
  const config = readServerConfig(__dirname);
  if (config === null) return;
  const { host, port } = config;
  const server = createSubscriptionServer({ config });
  server.on('error', (error) => {
    console.error(error.code === 'EADDRINUSE'
      ? `端口 ${port} 已被占用，请设置其他 SERVE_PORT`
      : `订阅服务启动失败：${error.code || '未知错误'}`);
    process.exitCode = 1;
  });
  server.listen(port, host, () => {
    const urlHost = host === '0.0.0.0' || host === '::'
      ? 'localhost' : host.includes(':') ? `[${host}]` : host;
    console.log(`订阅服务已启动：http://${urlHost}:${port}/subscribe`);
  });
}

if (require.main === module) {
  try {
    startServer();
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

module.exports = { createSubscriptionServer };
