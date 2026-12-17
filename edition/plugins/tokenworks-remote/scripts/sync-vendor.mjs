#!/usr/bin/env node
// 从 tokenworks-mobile 仓库的一个**已推送**的提交生成 vendor/ 下的两份共享包（MOBILE-BRIDGE.md §4.3）。
//
//   node scripts/sync-vendor.mjs --mobile <tokenworks-mobile 检出> --commit <提交> [--branch feat/ios-native]
//
// - 源码一律用 `git archive <提交>` 取，和检出的工作区状态无关。
// - 提交必须在远端分支上（用 git ls-remote 取远端分支的最新提交，再检查祖先关系）。
// - companion-protocol：按它自己的锁文件 npm ci 后编译，只取 dist 里的 .js、fixtures/v1 和 LICENSE。
// - channel-core：Rust 1.88.0 + wasm-bindgen 0.2.130，只开 `wasm` 特性（不开 test-vectors），
//   产物检查不能含固定临时密钥的入口；测试向量一并复制，供测试核对产物与源码一致。
// - 最后写 vendor/VENDOR.json：来源、提交、工具链、每个文件的 sha256，以及编进 Wasm 的 Rust 依赖和许可。
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const plugin = fileURLToPath(new URL('../', import.meta.url));
const vendor = path.join(plugin, 'vendor');
const TOOLCHAIN = '1.88.0';
const WASM_BINDGEN = '0.2.130';
const REMOTE_REPOSITORY = 'https://git.ustc.edu.cn/wangfeng/tokenworks-mobile.git';

function option(name, fallback) {
  const index = process.argv.indexOf(`--${name}`);
  if (index < 0) {
    if (fallback !== undefined) return fallback;
    throw new Error(`missing --${name}`);
  }
  return process.argv[index + 1];
}

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { stdio: 'inherit', shell: false, ...options });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${command} ${args.join(' ')} exited with ${result.status}`);
}

function git(mobile, ...args) {
  return execFileSync('git', ['-C', mobile, ...args], { encoding: 'utf8' }).trim();
}

const sha256 = (file) => createHash('sha256').update(readFileSync(file)).digest('hex');

function listFiles(root, base = root) {
  const files = [];
  for (const name of readdirSync(root).sort()) {
    const full = path.join(root, name);
    if (statSync(full).isDirectory()) files.push(...listFiles(full, base));
    else files.push(path.relative(base, full).split(path.sep).join('/'));
  }
  return files;
}

const mobile = path.resolve(option('mobile'));
const branch = option('branch', 'feat/ios-native');
const commit = git(mobile, 'rev-parse', '--verify', `${option('commit')}^{commit}`);

// 1. 提交必须已经推送到远端分支上。
const remoteLine = git(mobile, 'ls-remote', REMOTE_REPOSITORY, `refs/heads/${branch}`);
const remoteTip = remoteLine.split(/\s+/)[0];
if (!remoteTip) throw new Error(`remote branch ${branch} not found`);
const ancestor = spawnSync('git', ['-C', mobile, 'merge-base', '--is-ancestor', commit, remoteTip]);
if (ancestor.status !== 0) throw new Error(`${commit} is not on the remote ${branch} (${remoteTip}); push it first`);

// 2. 在临时目录里取源码。
const work = mkdtempSync(path.join(tmpdir(), 'tokenworks-remote-vendor-'));
try {
  const archive = execFileSync('git', ['-C', mobile, 'archive', '--format=tar', commit, 'packages/companion-protocol', 'packages/channel-core']);
  execFileSync('tar', ['-x', '-C', work], { input: archive });
  const protocolSource = path.join(work, 'packages/companion-protocol');
  const coreSource = path.join(work, 'packages/channel-core');

  // 3. companion-protocol
  run('npm', ['ci', '--ignore-scripts', '--no-audit', '--no-fund'], { cwd: protocolSource });
  run('npm', ['run', 'build'], { cwd: protocolSource });
  const protocolOut = path.join(vendor, 'companion-protocol');
  rmSync(protocolOut, { recursive: true, force: true });
  mkdirSync(protocolOut, { recursive: true });
  for (const name of readdirSync(path.join(protocolSource, 'dist'))) {
    if (name.endsWith('.js')) cpSync(path.join(protocolSource, 'dist', name), path.join(protocolOut, name));
  }
  cpSync(path.join(protocolSource, 'fixtures/v1'), path.join(protocolOut, 'fixtures/v1'), { recursive: true, filter: (from) => !from.endsWith('.gitkeep') });
  cpSync(path.join(protocolSource, 'LICENSE'), path.join(protocolOut, 'LICENSE'));
  writeFileSync(path.join(protocolOut, 'package.json'), '{"type":"module"}\n');

  // 4. channel-core
  const version = spawnSync('wasm-bindgen', ['--version'], { encoding: 'utf8' });
  if (version.status !== 0 || !version.stdout.includes(WASM_BINDGEN)) throw new Error(`wasm-bindgen ${WASM_BINDGEN} is required`);
  const target = path.join(work, 'target');
  run('rustup', ['run', TOOLCHAIN, 'cargo', 'build', '--locked', '--release', '--manifest-path', path.join(coreSource, 'Cargo.toml'),
    '--target', 'wasm32-unknown-unknown', '--features', 'wasm'], { env: { ...process.env, CARGO_TARGET_DIR: target } });
  const coreOut = path.join(vendor, 'channel-core');
  rmSync(coreOut, { recursive: true, force: true });
  mkdirSync(coreOut, { recursive: true });
  run('wasm-bindgen', [path.join(target, 'wasm32-unknown-unknown/release/tokenworks_channel_core.wasm'),
    '--target', 'nodejs', '--no-typescript', '--out-dir', coreOut, '--out-name', 'tokenworks_channel_core']);
  const binding = readFileSync(path.join(coreOut, 'tokenworks_channel_core.js'), 'utf8');
  if (/withEphemeral|with_ephemeral/.test(binding)) throw new Error('production channel-core must not export the fixed-ephemeral test entry');
  writeFileSync(path.join(coreOut, 'package.json'), '{"type":"commonjs"}\n');
  cpSync(path.join(protocolSource, 'LICENSE'), path.join(coreOut, 'LICENSE'));
  cpSync(path.join(coreSource, 'vectors'), path.join(coreOut, 'vectors'), { recursive: true, filter: (from) => !from.endsWith('.gitkeep') });
  const metadata = JSON.parse(execFileSync('rustup', ['run', TOOLCHAIN, 'cargo', 'metadata', '--locked', '--format-version', '1',
    '--manifest-path', path.join(coreSource, 'Cargo.toml'), '--features', 'wasm', '--filter-platform', 'wasm32-unknown-unknown'],
  { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, env: { ...process.env, CARGO_TARGET_DIR: target } }));
  const reachable = new Set();
  const nodes = new Map(metadata.resolve.nodes.map((node) => [node.id, node]));
  const visit = (id) => {
    if (reachable.has(id)) return;
    reachable.add(id);
    for (const dependency of nodes.get(id)?.deps ?? []) {
      if (dependency.dep_kinds.some((kind) => kind.kind === null)) visit(dependency.pkg);
    }
  };
  visit(metadata.resolve.root);
  const crates = metadata.packages.filter((pkg) => reachable.has(pkg.id) && pkg.name !== 'tokenworks-channel-core')
    .map((pkg) => ({ name: pkg.name, version: pkg.version, license: pkg.license ?? null, repository: pkg.repository ?? null }))
    .sort((a, b) => a.name.localeCompare(b.name));

  // 5. VENDOR.json
  const record = (root) => Object.fromEntries(listFiles(root).map((file) => [file, sha256(path.join(root, file))]));
  const manifest = {
    note: 'Generated by scripts/sync-vendor.mjs. Do not edit vendor/ by hand.',
    source: { repository: REMOTE_REPOSITORY, branch, commit, remoteTipAtSync: remoteTip },
    toolchain: { rust: TOOLCHAIN, wasmBindgen: WASM_BINDGEN, node: process.version, features: ['wasm'] },
    packages: {
      'companion-protocol': { path: 'packages/companion-protocol', license: 'MIT', files: record(protocolOut) },
      'channel-core': { path: 'packages/channel-core', license: 'MIT', files: record(coreOut), rustDependencies: crates },
    },
  };
  writeFileSync(path.join(vendor, 'VENDOR.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  process.stdout.write(`vendor/ synced from ${commit}\n`);
} finally {
  rmSync(work, { recursive: true, force: true });
}
