#!/usr/bin/env node
/**
 * CIFNEW 本地静态服务器（零依赖）
 *
 * 用途：托管 CRA 的 build/ 产物，双击 exe 或 `node desktop/server.js` 后
 *       自动用默认浏览器打开，支持 BrowserRouter 的 SPA 路由刷新。
 *
 * 用法：
 *   node desktop/server.js                 # 默认 http://127.0.0.1:3001/
 *   node desktop/server.js --port 3411     # 指定端口
 *   CIFNEW_PORT=3411 node desktop/server.js
 *   node desktop/server.js --port 0        # 随机空闲端口（会打印实际地址）
 *   node desktop/server.js --strict-port   # 端口被占用直接报错，不顺延
 *   node desktop/server.js --no-open       # 不自动打开浏览器
 *   node desktop/server.js --host 0.0.0.0  # 绑定所有网卡（局域网访问，会弹防火墙）
 *   node desktop/server.js --root ./build  # 指定静态目录
 *
 * 端口优先级：--port/-p > CIFNEW_PORT > 默认 3001 > 被占用则顺延 +1..+9
 */

'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { URL } = require('url');

const APP_ID = 'cifnew-desktop';
const DEFAULT_PORT = 3001;
const MAX_PORT_TRIES = 10;

// ---------------------------------------------------------------- 参数解析

function getArg(name) {
  const eq = process.argv.find((a) => a.startsWith(name + '='));
  if (eq) return eq.slice(name.length + 1);
  const i = process.argv.indexOf(name);
  if (i !== -1 && process.argv[i + 1] && !process.argv[i + 1].startsWith('-')) {
    return process.argv[i + 1];
  }
  return undefined;
}

function parsePort(raw) {
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 0 || n > 65535) {
    console.error(`[CIFNEW] 无效端口: ${raw}（应为 0-65535 的整数）`);
    process.exit(1);
  }
  return n;
}

const host = getArg('--host') || process.env.CIFNEW_HOST || '127.0.0.1';
const portArg = getArg('--port') ?? getArg('-p') ?? process.env.CIFNEW_PORT;
const basePort = parsePort(portArg === undefined ? DEFAULT_PORT : portArg);
const strictPort = process.argv.includes('--strict-port');
const noOpen = process.argv.includes('--no-open');
const rootArg = getArg('--root');

// ---------------------------------------------------------------- 静态根目录

// 4A 单文件打包后 __dirname 形如 C:\snapshot\exe，
// 内嵌资源位于 C:\snapshot\exe\build；外置模式则取 exe 同级 build/。
function resolveRoot() {
  const candidates = [];
  if (rootArg) candidates.push(path.resolve(rootArg));
  if (process.pkg) {
    // 单文件内嵌：打包暂存目录 exe/ 的布局是 <snapshot>/build
    candidates.push(path.join(__dirname, 'build'));
    // 兼容直接以 desktop/server.js 为入口的布局
    candidates.push(path.join(__dirname, '..', 'build'));
  }
  // 绿色版：build/ 放在 exe 同级
  candidates.push(path.join(path.dirname(process.execPath), 'build'));
  candidates.push(path.join(__dirname, '..', 'build'));
  candidates.push(path.resolve(process.cwd(), 'build'));

  for (const dir of candidates) {
    try {
      if (fs.statSync(path.join(dir, 'index.html')).isFile()) return dir;
    } catch {
      /* 继续尝试下一个 */
    }
  }
  return null;
}

const ROOT = resolveRoot();
if (!ROOT) {
  console.error('[CIFNEW] 找不到 build/index.html。');
  console.error('         请先执行：GENERATE_SOURCEMAP=false npm run build');
  process.exit(1);
}

// ---------------------------------------------------------------- MIME

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.eot': 'application/vnd.ms-fontobject',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.pdf': 'application/pdf',
  '.wasm': 'application/wasm',
  '.zip': 'application/zip',
};

function contentType(file) {
  return MIME[path.extname(file).toLowerCase()] || 'application/octet-stream';
}

function isFile(p) {
  try {
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
}

function sendError(res, status, message) {
  res.writeHead(status, {
    'Content-Type': 'text/plain; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(message);
}

function sendFile(req, res, file) {
  let stat;
  try {
    stat = fs.statSync(file);
  } catch {
    return sendError(res, 404, 'Not Found');
  }

  const staticSegment = `${path.sep}static${path.sep}`;
  res.writeHead(200, {
    'Content-Type': contentType(file),
    'Content-Length': stat.size,
    // CRA 的 /static/ 文件名带 hash，可以长缓存；index.html 必须每次校验
    'Cache-Control': file.includes(staticSegment)
      ? 'public, max-age=31536000, immutable'
      : 'no-cache',
    'X-Content-Type-Options': 'nosniff',
  });

  if (req.method === 'HEAD') {
    res.end();
    return;
  }

  const stream = fs.createReadStream(file);
  stream.on('error', () => {
    if (!res.headersSent) sendError(res, 500, 'Internal Server Error');
    else res.destroy();
  });
  stream.pipe(res);
}

// ---------------------------------------------------------------- HTTP

const server = http.createServer((req, res) => {
  let pathname = '/';
  try {
    pathname = new URL(req.url, 'http://localhost').pathname;
  } catch {
    return sendError(res, 400, 'Bad Request');
  }

  // 健康检查 / 单实例探测
  if (pathname === '/__cifnew/health') {
    const addr = server.address();
    res.writeHead(200, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    });
    res.end(
      JSON.stringify({
        app: APP_ID,
        pid: process.pid,
        port: addr && typeof addr === 'object' ? addr.port : null,
      })
    );
    return;
  }

  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { Allow: 'GET, HEAD' });
    res.end('Method Not Allowed');
    return;
  }

  let rel;
  try {
    rel = decodeURIComponent(pathname);
  } catch {
    return sendError(res, 400, 'Bad Request');
  }

  if (rel.includes('\0')) return sendError(res, 400, 'Bad Request');
  if (rel === '/' || rel === '') rel = '/index.html';

  const rootResolved = path.resolve(ROOT);
  let file = path.resolve(rootResolved, '.' + rel);

  // 防目录穿越
  if (file !== rootResolved && !file.startsWith(rootResolved + path.sep)) {
    return sendError(res, 403, 'Forbidden');
  }

  // 目录 → 尝试其下 index.html
  try {
    if (fs.statSync(file).isDirectory()) file = path.join(file, 'index.html');
  } catch {
    /* 文件不存在，走下面的 fallback */
  }

  if (isFile(file)) return sendFile(req, res, file);

  // SPA fallback：无扩展名的前端路由（/qa、/company/xxx）返回 index.html
  if (path.extname(rel) === '') {
    return sendFile(req, res, path.join(rootResolved, 'index.html'));
  }

  return sendError(res, 404, 'Not Found');
});

// ---------------------------------------------------------------- 端口与启动

function listen(port) {
  return new Promise((resolve, reject) => {
    const onError = (err) => {
      server.removeListener('listening', onListening);
      reject(err);
    };
    const onListening = () => {
      server.removeListener('error', onError);
      resolve(server.address());
    };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(port, host);
  });
}

function probeExisting(port) {
  return new Promise((resolve) => {
    const req = http.get(
      { host: '127.0.0.1', port, path: '/__cifnew/health', timeout: 800 },
      (res) => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => {
          body += chunk;
        });
        res.on('end', () => {
          try {
            resolve(JSON.parse(body).app === APP_ID);
          } catch {
            resolve(false);
          }
        });
      }
    );
    req.on('error', () => resolve(false));
    req.on('timeout', () => {
      req.destroy();
      resolve(false);
    });
  });
}

function openBrowser(url) {
  let cmd;
  let args;
  if (process.platform === 'win32') {
    cmd = 'cmd';
    args = ['/c', 'start', '', url];
  } else if (process.platform === 'darwin') {
    cmd = 'open';
    args = [url];
  } else {
    cmd = 'xdg-open';
    args = [url];
  }
  try {
    const child = spawn(cmd, args, { detached: true, stdio: 'ignore', windowsHide: true });
    child.on('error', () => {
      console.log(`[CIFNEW] 无法自动打开浏览器，请手动访问：${url}`);
    });
    child.unref();
  } catch {
    console.log(`[CIFNEW] 无法自动打开浏览器，请手动访问：${url}`);
  }
}

// 0.0.0.0 不能直接给浏览器用；IPv6 需要方括号
function urlFor(port) {
  const openHost = host === '0.0.0.0' || host === '::' ? '127.0.0.1' : host;
  const hostPart = openHost.includes(':') ? `[${openHost}]` : openHost;
  return `http://${hostPart}:${port}/`;
}

function candidates() {
  if (basePort === 0 || strictPort) return [basePort];
  const list = [];
  for (let i = 0; i < MAX_PORT_TRIES && basePort + i <= 65535; i += 1) list.push(basePort + i);
  return list;
}

async function main() {
  let actualPort = null;
  let lastErr = null;

  for (const port of candidates()) {
    // 端口上已有同一程序的实例 → 直接打开浏览器，避免重复起服务
    if (port !== 0 && (await probeExisting(port))) {
      const url = urlFor(port);
      console.log(`[CIFNEW] 已有实例在运行：${url}`);
      if (!noOpen) openBrowser(url);
      return;
    }

    try {
      const addr = await listen(port);
      actualPort = addr.port;
      break;
    } catch (err) {
      lastErr = err;
      if (err.code !== 'EADDRINUSE') throw err;
      if (strictPort || basePort === 0) break;
      console.log(`[CIFNEW] 端口 ${port} 已被占用，尝试 ${port + 1} ...`);
    }
  }

  if (actualPort === null) {
    if (lastErr && lastErr.code === 'EADDRINUSE') {
      console.error(
        `[CIFNEW] 端口 ${basePort} 已被占用。` +
          '请换一个端口（--port 3411）或关闭占用该端口的程序。'
      );
    } else if (lastErr) {
      console.error(`[CIFNEW] 启动失败：${lastErr.message}`);
    } else {
      console.error('[CIFNEW] 没有可用端口。');
    }
    process.exit(1);
  }

  const url = urlFor(actualPort);
  console.log(`[CIFNEW] 静态目录：${ROOT}`);
  console.log(`[CIFNEW] 已启动：${url}`);
  if (host === '0.0.0.0') {
    console.log('[CIFNEW] 已绑定所有网卡，局域网可通过本机 IP 访问（Windows 首次会弹防火墙提示）');
  }
  console.log('[CIFNEW] 按 Ctrl+C 退出');

  if (!noOpen) openBrowser(url);

  const shutdown = (signal) => {
    console.log(`\n[CIFNEW] 收到 ${signal}，正在退出 ...`);
    if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 2000).unref();
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

main().catch((err) => {
  console.error(`[CIFNEW] 启动失败：${err && err.stack ? err.stack : err}`);
  process.exit(1);
});
