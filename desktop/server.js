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
 *   node desktop/server.js --launch-config ./cifnew-launch.json  # 启动前后调用其他 exe
 *   node desktop/server.js --no-launch     # 忽略 cifnew-launch.json，不拉起依赖进程
 *
 * 端口优先级：--port/-p > CIFNEW_PORT > 默认 3001 > 被占用则顺延 +1..+9
 */

'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const net = require('net');
const readline = require('readline');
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

// ---------------------------------------------------------------- 依赖进程编排
//
// 可选：在 exe 同级（或仓库根目录）放 cifnew-launch.json，按顺序拉起
// 后端 / Kubo 等进程，退出时清理。没有配置文件时完全不启用。

const launchConfigArg = getArg('--launch-config') ?? process.env.CIFNEW_LAUNCH_CONFIG;
const noLaunch = process.argv.includes('--no-launch');

let launchCfg = null;
let launchFinalized = false;
const managed = [];

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function intOr(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : fallback;
}

function findDefaultLaunchConfig() {
  const candidates = [
    // 打包后：exe 同级的 cifnew-launch.json（推荐，改配置不用重新打包）
    path.join(path.dirname(process.execPath), 'cifnew-launch.json'),
    // 若把配置作为 pkg 资源内嵌，则与 server.js 同目录
    path.join(__dirname, 'cifnew-launch.json'),
    // 源码运行：仓库根目录 / 当前工作目录
    path.join(__dirname, '..', 'cifnew-launch.json'),
    path.resolve(process.cwd(), 'cifnew-launch.json'),
  ];
  for (const file of candidates) {
    try {
      if (fs.statSync(file).isFile()) return file;
    } catch {
      /* 继续找下一个 */
    }
  }
  return null;
}

function loadLaunchConfig() {
  if (noLaunch) {
    console.log('[CIFNEW] 已指定 --no-launch，跳过依赖进程编排');
    return null;
  }
  const explicit = launchConfigArg ? path.resolve(launchConfigArg) : null;
  const file = explicit || findDefaultLaunchConfig();
  if (!file) return null;

  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (err) {
    console.error(`[CIFNEW] 无法读取依赖配置 ${file}：${err.message}`);
    process.exit(1);
  }

  let cfg;
  try {
    cfg = JSON.parse(text.replace(/^\uFEFF/, ''));
  } catch (err) {
    console.error(`[CIFNEW] 依赖配置不是合法 JSON（${file}）：${err.message}`);
    process.exit(1);
  }
  if (!cfg || typeof cfg !== 'object' || Array.isArray(cfg)) {
    console.error(`[CIFNEW] 依赖配置格式错误（${file}）：顶层必须是 JSON 对象`);
    process.exit(1);
  }

  cfg.__file = file;
  cfg.__dir = path.dirname(file);
  return cfg;
}

function normalizeWait(value, where) {
  if (value == null || value === false) return null;
  if (typeof value === 'number' || (typeof value === 'string' && /^\d+$/.test(value))) {
    const port = Number(value);
    if (port > 0 && port <= 65535) return { host: '127.0.0.1', port };
  } else if (typeof value === 'object') {
    const port = Number(value.port);
    if (Number.isInteger(port) && port > 0 && port <= 65535) {
      return { host: value.host || '127.0.0.1', port };
    }
  }
  throw new Error(`${where}.waitForPort 无效：${JSON.stringify(value)}（应为端口号或 {host, port}）`);
}

function normalizeList(value, phase, baseDir) {
  if (value == null) return [];
  const list = Array.isArray(value) ? value : [value];
  return list.map((item, index) => {
    const where = `${phase}[${index}]`;
    const raw = typeof item === 'string' ? { command: item } : item;
    if (!raw || typeof raw !== 'object' || !raw.command) {
      throw new Error(`${where} 缺少 command 字段`);
    }
    return {
      name: String(raw.name || path.basename(String(raw.command)) || where),
      command: String(raw.command),
      args: Array.isArray(raw.args) ? raw.args.map(String) : [],
      cwd: raw.cwd ? path.resolve(baseDir, raw.cwd) : baseDir,
      env: raw.env && typeof raw.env === 'object' && !Array.isArray(raw.env) ? raw.env : null,
      waitForPort: normalizeWait(raw.waitForPort, where),
      waitTimeoutMs: intOr(raw.waitTimeoutMs, 20000),
      delayMs: intOr(raw.delayMs, 0),
      waitForExit: Boolean(raw.waitForExit),
      required: Boolean(raw.required),
      showOutput: raw.showOutput !== false,
      stopOnExit: raw.stopOnExit !== false,
      ignoreExitCode: raw.ignoreExitCode !== false,
      reuseExisting: raw.reuseExisting !== false,
      onlyIfStarted: raw.onlyIfStarted ? String(raw.onlyIfStarted) : null,
      timeoutMs: intOr(raw.timeoutMs, 60000),
    };
  });
}

function prepareLaunchConfig() {
  const cfg = loadLaunchConfig();
  if (!cfg) return null;
  try {
    cfg.before = normalizeList(cfg.before, 'before', cfg.__dir);
    cfg.after = normalizeList(cfg.after, 'after', cfg.__dir);
  } catch (err) {
    console.error(`[CIFNEW] 依赖配置无效（${cfg.__file}）：${err.message}`);
    process.exit(1);
  }
  cfg.stopBeforeOnExit = cfg.stopBeforeOnExit !== false;
  cfg.stopTimeoutMs = intOr(cfg.stopTimeoutMs, 5000);
  console.log(`[CIFNEW] 依赖配置：${cfg.__file}`);
  return cfg;
}

function resolveCommand(command, cwd, baseDir) {
  if (path.isAbsolute(command)) return command;
  // 先看 cwd 下是否有同名文件（如 cwd=orbit-server, command=orbit-server.exe）
  try {
    const local = path.resolve(cwd, command);
    if (fs.statSync(local).isFile()) return local;
  } catch {
    /* 忽略 */
  }
  if (command.includes('/') || command.includes('\\') || command.startsWith('.')) {
    return path.resolve(baseDir, command);
  }
  // 交给 PATH 查找（node、已在 PATH 中的 ipfs 等）
  return command;
}

function spawnManaged(entry, baseDir) {
  const command = resolveCommand(entry.command, entry.cwd, baseDir);
  const child = spawn(command, entry.args, {
    cwd: entry.cwd,
    env: entry.env ? { ...process.env, ...entry.env } : process.env,
    stdio: entry.showOutput ? ['ignore', 'pipe', 'pipe'] : 'ignore',
    windowsHide: false,
  });
  const record = { child, entry, command, started: false };
  managed.push(record);

  if (entry.showOutput) {
    const pipe = (stream, output) => {
      if (!stream) return;
      readline.createInterface({ input: stream }).on('line', (line) => {
        output.write(`[${entry.name}] ${line}\n`);
      });
    };
    pipe(child.stdout, process.stdout);
    pipe(child.stderr, process.stderr);
  }
  return record;
}

function waitSpawn(record) {
  return new Promise((resolve, reject) => {
    const { child, entry, command } = record;
    const onSpawn = () => {
      child.removeListener('error', onError);
      resolve();
    };
    const onError = (err) => {
      child.removeListener('spawn', onSpawn);
      reject(new Error(`无法启动 ${entry.name}（${command}）：${err.message}`));
    };
    child.once('spawn', onSpawn);
    child.once('error', onError);
  });
}

function waitExit(record, timeoutMs) {
  return new Promise((resolve) => {
    const { child } = record;
    if (child.exitCode !== null || child.signalCode !== null) {
      return resolve({ ok: true, code: child.exitCode, signal: child.signalCode });
    }
    const timer = setTimeout(() => resolve({ ok: false, reason: `等待退出超时（${timeoutMs}ms）` }), timeoutMs);
    if (timer.unref) timer.unref();
    child.once('exit', (code, signal) => {
      clearTimeout(timer);
      resolve({ ok: true, code, signal });
    });
  });
}

function waitForPort(record, target, timeoutMs) {
  const { child } = record;
  return new Promise((resolve) => {
    const deadline = Date.now() + timeoutMs;
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };
    const attempt = () => {
      if (settled) return;
      if (child.exitCode !== null) {
        return finish({ ok: false, reason: `进程已退出（退出码 ${child.exitCode}）` });
      }
      if (Date.now() > deadline) {
        return finish({ ok: false, reason: `等待 ${target.host}:${target.port} 超时（${timeoutMs}ms）` });
      }
      const socket = net.connect({ host: target.host, port: target.port });
      let retried = false;
      const retry = () => {
        if (retried) return;
        retried = true;
        socket.destroy();
        if (!settled) setTimeout(attempt, 300);
      };
      socket.setTimeout(1000);
      socket.once('connect', () => {
        socket.destroy();
        finish({ ok: true });
      });
      socket.once('timeout', retry);
      socket.once('error', retry);
    };
    attempt();
  });
}

function isPortOpen(host, port, timeoutMs = 500) {
  return new Promise((resolve) => {
    const socket = net.connect({ host, port });
    let settled = false;
    const done = (result) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(result);
    };
    socket.setTimeout(timeoutMs);
    socket.once('connect', () => done(true));
    socket.once('timeout', () => done(false));
    socket.once('error', () => done(false));
  });
}

async function startBeforeServices(cfg) {
  for (const entry of cfg.before) {
    // 端口已经有人监听（用户手动启动了后端）→ 不再重复拉起
    if (
      entry.waitForPort &&
      entry.reuseExisting &&
      (await isPortOpen(entry.waitForPort.host, entry.waitForPort.port))
    ) {
      console.log(
        `[CIFNEW] ${entry.name} 已在运行（${entry.waitForPort.host}:${entry.waitForPort.port}），跳过启动`
      );
      continue;
    }
    console.log(`[CIFNEW] 启动依赖：${entry.name} ...`);
    let record;
    try {
      record = spawnManaged(entry, cfg.__dir);
      await waitSpawn(record);
      record.started = true;
    } catch (err) {
      if (entry.required) throw err;
      console.log(`[CIFNEW] 警告：${entry.name} 启动失败（${err.message}），继续启动`);
      continue;
    }

    if (entry.waitForPort) {
      const result = await waitForPort(record, entry.waitForPort, entry.waitTimeoutMs);
      if (!result.ok) {
        if (entry.required) throw new Error(`${entry.name} 未就绪：${result.reason}`);
        console.log(`[CIFNEW] 警告：${entry.name} 未就绪（${result.reason}），继续启动`);
      } else {
        console.log(
          `[CIFNEW] 依赖就绪：${entry.name}（${entry.waitForPort.host}:${entry.waitForPort.port}）`
        );
      }
    } else if (entry.waitForExit) {
      const result = await waitExit(record, entry.timeoutMs);
      if (!result.ok) {
        if (entry.required) throw new Error(`${entry.name} ${result.reason}`);
        console.log(`[CIFNEW] 警告：${entry.name} ${result.reason}`);
      } else if (result.code !== 0) {
        if (entry.required) throw new Error(`${entry.name} 退出码 ${result.code}`);
        console.log(`[CIFNEW] 警告：${entry.name} 退出码 ${result.code}`);
      } else {
        console.log(`[CIFNEW] 依赖完成：${entry.name}（退出码 ${result.code}）`);
      }
    } else if (entry.delayMs > 0) {
      await delay(entry.delayMs);
    }
  }
}

function stopRecord(record, timeoutMs) {
  const { child, entry } = record;
  if (!child || !child.pid || child.exitCode !== null || child.signalCode !== null) {
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      resolve();
    };
    child.once('exit', finish);
    console.log(`[CIFNEW] 停止依赖：${entry.name} ...`);
    if (process.platform === 'win32') {
      // Windows 没有 POSIX 信号，用 taskkill /T 结束整棵进程树
      try {
        spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], {
          stdio: 'ignore',
          windowsHide: true,
        });
      } catch {
        try {
          child.kill();
        } catch {
          finish();
        }
      }
      if (child.exitCode !== null) finish();
    } else {
      try {
        child.kill('SIGTERM');
      } catch {
        finish();
      }
    }
    const timer = setTimeout(() => {
      try {
        child.kill('SIGKILL');
      } catch {
        /* 已退出 */
      }
      setTimeout(finish, 300);
    }, timeoutMs);
    if (timer.unref) timer.unref();
  });
}

async function stopManaged() {
  if (!launchCfg || managed.length === 0) return;
  if (!launchCfg.stopBeforeOnExit) {
    console.log('[CIFNEW] 配置 stopBeforeOnExit=false，保留依赖进程运行');
    return;
  }
  const pending = managed.filter((record) => record.entry.stopOnExit);
  await Promise.all(pending.map((record) => stopRecord(record, launchCfg.stopTimeoutMs)));
}

async function runAfterCommands() {
  if (!launchCfg || launchCfg.after.length === 0) return;
  for (const entry of launchCfg.after) {
    if (entry.onlyIfStarted) {
      const owner = managed.find(
        (record) => record.entry.name === entry.onlyIfStarted && record.started
      );
      if (!owner) {
        console.log(
          `[CIFNEW] 跳过收尾：${entry.name}（${entry.onlyIfStarted} 不是由 CIFNEW 启动）`
        );
        continue;
      }
    }
    console.log(`[CIFNEW] 执行收尾：${entry.name} ...`);
    let record;
    try {
      record = spawnManaged(entry, launchCfg.__dir);
      await waitSpawn(record);
    } catch (err) {
      console.error(`[CIFNEW] 收尾命令启动失败：${err.message}`);
      continue;
    }
    const result = await waitExit(record, entry.timeoutMs);
    if (!result.ok) {
      console.error(`[CIFNEW] 收尾命令超时：${entry.name}`);
      await stopRecord(record, 2000);
    } else if (result.code !== 0) {
      if (entry.ignoreExitCode) {
        console.log(`[CIFNEW] 收尾命令退出码 ${result.code}（已忽略）：${entry.name}`);
      } else {
        console.error(`[CIFNEW] 收尾命令退出码 ${result.code}：${entry.name}`);
      }
    } else {
      console.log(`[CIFNEW] 收尾完成：${entry.name}`);
    }
  }
}

async function finalizeLaunch() {
  if (launchFinalized) return;
  launchFinalized = true;
  try {
    await stopManaged();
  } finally {
    await runAfterCommands();
  }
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
  launchCfg = prepareLaunchConfig();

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

  if (launchCfg && launchCfg.before.length > 0) {
    console.log('[CIFNEW] 正在启动依赖进程 ...');
    try {
      await startBeforeServices(launchCfg);
    } catch (err) {
      console.error(`[CIFNEW] 依赖进程启动失败：${err.message}`);
      if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
      server.close();
      await finalizeLaunch();
      process.exit(1);
    }
  }

  let shuttingDown = false;
  const shutdown = async (signal) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`\n[CIFNEW] 收到 ${signal}，正在退出 ...`);
    const forceExit = setTimeout(() => process.exit(0), 15000);
    if (forceExit.unref) forceExit.unref();
    if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
    await new Promise((resolve) => {
      server.close(() => resolve());
      setTimeout(resolve, 1000).unref();
    });
    await finalizeLaunch();
    process.exit(0);
  };
  process.on('SIGINT', () => {
    shutdown('SIGINT');
  });
  process.on('SIGTERM', () => {
    shutdown('SIGTERM');
  });
  process.on('SIGHUP', () => {
    shutdown('SIGHUP');
  });
}

main().catch(async (err) => {
  console.error(`[CIFNEW] 启动失败：${err && err.stack ? err.stack : err}`);
  try {
    await finalizeLaunch();
  } catch {
    /* 清理失败不掩盖原始错误 */
  }
  process.exit(1);
});
