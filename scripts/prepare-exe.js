#!/usr/bin/env node
/**
 * 为 @yao-pkg/pkg 准备暂存目录 exe/：
 *
 *   exe/
 *     package.json   （无 dependencies，pkg 不会去扫描 node_modules）
 *     server.js      （desktop/server.js 的副本）
 *     build/         （CRA 产物副本，作为 pkg assets 内嵌）
 *
 * pkg 解析 assets 时以入口目录为基准，把入口和资源放在同一个干净目录里，
 * 才能既命中 build/**\/* 又不把整个 node_modules 拖进可执行文件。
 */

'use strict';

const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const staging = path.join(root, 'exe');
const buildDir = path.join(root, 'build');
const serverSrc = path.join(root, 'desktop', 'server.js');

if (!fs.existsSync(path.join(buildDir, 'index.html'))) {
  console.error('[prepare-exe] 找不到 build/index.html，请先执行：');
  console.error('             GENERATE_SOURCEMAP=false npm run build');
  process.exit(1);
}
if (!fs.existsSync(serverSrc)) {
  console.error(`[prepare-exe] 找不到 ${serverSrc}`);
  process.exit(1);
}

const pkgJson = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));

fs.rmSync(staging, { recursive: true, force: true });
fs.mkdirSync(staging, { recursive: true });

// 复制 build（排除 sourcemap，减小体积）
fs.cpSync(buildDir, path.join(staging, 'build'), {
  recursive: true,
  filter: (src) => !src.endsWith('.map'),
});

fs.copyFileSync(serverSrc, path.join(staging, 'server.js'));

const stagingPkg = {
  name: 'cifnew-desktop',
  version: pkgJson.version || '0.1.0',
  private: true,
  bin: 'server.js',
  pkg: {
    targets: ['node24-win-x64'],
    assets: ['build/**/*'],
    compress: 'Zstd',
    fallbackToSource: true,
  },
};
fs.writeFileSync(
  path.join(staging, 'package.json'),
  JSON.stringify(stagingPkg, null, 2) + '\n',
  'utf8'
);

function dirSize(dir) {
  let total = 0;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    total += entry.isDirectory() ? dirSize(p) : fs.statSync(p).size;
  }
  return total;
}

console.log(
  `[prepare-exe] 已生成 ${path.relative(root, staging)}/：` +
    ` build=${(dirSize(path.join(staging, 'build')) / 1024 / 1024).toFixed(1)}MB，` +
    ` server.js=${(fs.statSync(path.join(staging, 'server.js')).size / 1024).toFixed(1)}KB`
);
