'use strict';

const { randomUUID } = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const { parseEnv } = require('node:util');
const { parseDocument } = require('yaml');

const README_URL = 'https://cdn.jsdelivr.net/gh/feiniaoyun/feiniaoyun/README.md';
const FALLBACK_README_URL = 'https://raw.githubusercontent.com/feiniaoyun/feiniaoyun/refs/heads/main/README.md';
const TIMEOUT_MS = 30_000;
const EXCLUDED_URLS = new Set([
  'https://feiniaoyun.top',
  'https://feiniaoyun.xyz',
  'https://github.com/feiniaoyun',
  'https://t.me/feiniaoyunjichang',
]);

function extractUrls(markdown) {
  const urls = new Set();
  const pattern = /https?:\/\/[^\s<>"'`()\[\]{}，。；、！？：）】》]+/gi;

  for (const match of markdown.matchAll(pattern)) {
    try {
      const url = new URL(match[0].replace(/[.,;:!]+$/, ''));
      if (url.username || url.password) continue;
      url.search = '';
      url.hash = '';
      const baseUrl = url.href.replace(/\/+$/, '');
      if (!EXCLUDED_URLS.has(baseUrl)) urls.add(baseUrl);
    } catch {
      // 忽略不是有效 URL 的文本。
    }
  }

  return [...urls];
}

async function readCredentials(directory) {
  let config;
  try {
    config = parseEnv(await fs.readFile(path.join(directory, '.env.local'), 'utf8'));
  } catch {
    throw new Error('无法读取 .env.local，请创建该文件并配置 FEINIAO_EMAIL 和 FEINIAO_PASSWORD');
  }

  const email = config.FEINIAO_EMAIL?.trim();
  const password = config.FEINIAO_PASSWORD;
  if (!email || !password) {
    throw new Error('.env.local 中的 FEINIAO_EMAIL 和 FEINIAO_PASSWORD 均不能为空');
  }
  return { email, password };
}

async function request(fetchImpl, url, options, type, stage, timeoutMs) {
  // 每次请求独立计时，超时覆盖请求和完整响应体读取。
  const signal = AbortSignal.timeout(timeoutMs);
  const timeoutMessage = `${stage}请求超过 ${timeoutMs / 1000} 秒超时限制`;
  let response;
  try {
    response = await fetchImpl(url, { ...options, signal });
  } catch {
    throw new Error(signal.aborted ? timeoutMessage : `${stage}请求失败`);
  }
  if (!response.ok) {
    throw new Error(`${stage}请求返回 HTTP ${response.status}`);
  }

  try {
    if (type === 'json') return await response.json();
    if (type === 'text') return await response.text();
    return Buffer.from(await response.arrayBuffer());
  } catch {
    throw new Error(signal.aborted ? timeoutMessage : `${stage}响应读取或解析失败`);
  }
}

async function fetchWebsiteUrls(readmeUrl, timeoutMs, fetchImpl) {
  const markdown = await request(fetchImpl, readmeUrl, {
    method: 'GET',
  }, 'text', '获取官网列表', timeoutMs);
  const urls = extractUrls(markdown);
  if (urls.length === 0) throw new Error('官网列表中没有可尝试的地址');
  return urls;
}

function validateClashSubscription(content) {
  try {
    const document = parseDocument(content.toString('utf8'), { logLevel: 'silent' });
    if (document.errors.length > 0) throw new Error();
    const config = document.toJS();
    if (!config || !Array.isArray(config.proxies) || config.proxies.length === 0) {
      throw new Error();
    }
  } catch {
    throw new Error('下载的订阅不是有效的 Clash YAML 配置');
  }
}

async function fetchSubscription(baseUrl, credentials, timeoutMs, fetchImpl) {
  const login = await request(fetchImpl, `${baseUrl}/api/v1/passport/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(credentials).toString(),
  }, 'json', '登录', timeoutMs);

  const authData = login?.data?.auth_data;
  if (typeof authData !== 'string' || !authData.trim()) {
    throw new Error('登录响应缺少有效的 data.auth_data');
  }

  const subscription = await request(fetchImpl, `${baseUrl}/api/v1/user/getSubscribe`, {
    method: 'GET',
    headers: { Authorization: authData },
  }, 'json', '获取订阅地址', timeoutMs);

  const subscribeUrl = subscription?.data?.subscribe_url;
  let parsedUrl;
  try {
    if (typeof subscribeUrl !== 'string' || !subscribeUrl.trim()) throw new Error();
    parsedUrl = new URL(subscribeUrl);
    if (!['http:', 'https:'].includes(parsedUrl.protocol)) throw new Error();
    if (parsedUrl.username || parsedUrl.password) throw new Error();
  } catch {
    throw new Error('订阅响应缺少有效的 data.subscribe_url');
  }

  const content = await request(fetchImpl, parsedUrl.href, {
    method: 'GET',
    headers: { 'User-Agent': 'clash.meta' },
  }, 'buffer', '下载订阅', timeoutMs);
  if (content.length === 0) throw new Error('下载的订阅内容为空');
  validateClashSubscription(content);
  return content;
}

async function saveSubscription(directory, content) {
  const outputDirectory = path.join(directory, 'dist');
  await fs.mkdir(outputDirectory, { recursive: true });
  const destination = path.join(outputDirectory, 'subscribe.yaml');
  const temporary = path.join(outputDirectory, `.subscribe-${randomUUID()}.tmp`);
  try {
    await fs.writeFile(temporary, content, { flag: 'wx', mode: 0o600 });
    await fs.rename(temporary, destination);
  } finally {
    await fs.rm(temporary, { force: true });
  }
}

function formatTimestamp(date = new Date()) {
  const pad = (number) => String(number).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} `
    + `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

async function run({
  directory = __dirname,
  readmeUrl = README_URL,
  fallbackReadmeUrl = FALLBACK_README_URL,
  timeoutMs = TIMEOUT_MS,
  fetchImpl = globalThis.fetch,
  logger = console,
} = {}) {
  let success = false;

  try {
    const credentials = await readCredentials(directory);
    let urls;
    try {
      urls = await fetchWebsiteUrls(readmeUrl, timeoutMs, fetchImpl);
    } catch (error) {
      logger.error(`${error.message}；改用 GitHub Raw 获取官网列表`);
      urls = await fetchWebsiteUrls(fallbackReadmeUrl, timeoutMs, fetchImpl);
    }

    for (const [index, baseUrl] of urls.entries()) {
      logger.log(`尝试地址 ${index + 1}/${urls.length}：${baseUrl}`);
      try {
        const content = await fetchSubscription(baseUrl, credentials, timeoutMs, fetchImpl);
        await saveSubscription(directory, content);
        success = true;
        break;
      } catch (error) {
        logger.error(`该地址更新失败：${error.message}`);
      }
    }

    if (!success) throw new Error('所有官网地址均更新失败');
  } catch (error) {
    logger.error(`更新失败：${error.message}`);
  } finally {
    try {
      const outputDirectory = path.join(directory, 'dist');
      await fs.mkdir(outputDirectory, { recursive: true });
      const result = success ? '更新成功' : '更新失败';
      await fs.appendFile(
        path.join(outputDirectory, 'update-log.txt'),
        `${formatTimestamp()} ${result}\n`,
        { encoding: 'utf8', mode: 0o600 },
      );
    } catch {
      logger.error('无法写入 dist/update-log.txt，请检查目录权限');
      success = false;
    }
  }

  if (success) logger.log('更新成功，已保存到 dist/subscribe.yaml');
  return success;
}

if (require.main === module) {
  run().then((success) => {
    process.exitCode = success ? 0 : 1;
  }).catch(() => {
    console.error('脚本执行失败');
    process.exitCode = 1;
  });
}

module.exports = { extractUrls, formatTimestamp, run };
