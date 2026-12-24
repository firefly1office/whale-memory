#!/usr/bin/env node
// One-click setup for whale-desk-mcp.
//
// 1. Installs whale-desk into ~/.whale-memory/desk-app (no global install, no admin rights).
// 2. Starts the MCP server once against a throwaway data directory and checks the handshake,
//    so a broken install shows up here instead of inside a chat client.
// 3. Registers the server with the MCP clients found on this computer:
//    Claude Desktop, Cursor, Windsurf (JSON files) and Claude Code, Codex CLI (their own CLIs).
//    - Only an entry whose entry point is exactly this install counts as "ours". Any other
//      "whale-desk" entry is left alone (--force replaces / removes it).
//    - Re-registering our own entry keeps its --data directory and any extra fields.
//    - JSON configs are backed up, written to a temp file with the same permissions and swapped
//      in; a config that is not plain UTF-8 JSON, or that changes while we work, is left alone.
// 4. Writes mcp-config.json next to the install for any other client.
//
//   node setup.mjs            install and register
//   node setup.mjs --yes      same, without the confirmation prompt
//   node setup.mjs --remove   unregister our entries; data and install stay
//   node setup.mjs --force    also replace / remove a "whale-desk" entry someone else created

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import readline from 'node:readline'
import { spawn, spawnSync } from 'node:child_process'

const PKG = 'whale-desk'
const NAME = 'whale-desk'
const MIN_NODE = [22, 13]
const MUST_HAVE_TOOL = 'desk_status'
const BOM = String.fromCharCode(0xfeff)

const argv = process.argv.slice(2)
const REMOVE = argv.includes('--remove')
const FORCE = argv.includes('--force')
const YES = argv.includes('--yes') || argv.includes('-y')
const WIN = process.platform === 'win32'
const MAC = process.platform === 'darwin'

const home = os.homedir()
const appDir = path.join(home, '.whale-memory', 'desk-app')
const defaultData = path.resolve(process.env.WHALE_DESK_DATA || path.join(home, '.whale-memory', 'desk'))
const entry = path.join(appDir, 'node_modules', PKG, 'mcp.mjs')

let failures = 0
const say = (zh, en) => console.log(en === undefined ? zh : zh + '\n    ' + en)
const ok = (zh, en) => say('  ✓ ' + zh, en)
const warn = (zh, en) => say('  ! ' + zh, en)
const fail = (zh, en) => { failures++; say('  ✗ ' + zh, en) }
const die = (zh, en) => { say('\n✗ ' + zh, en); process.exit(1) }
const sleepSync = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)

// ---------- helpers ----------

// 源码树用上级的清单，单独打包时把 packages/desk/package.json 随 setup.mjs 放在一起。
function packageVersion() {
  const local = new URL('./package.json', import.meta.url)
  const file = fs.existsSync(local) ? local : new URL('../package.json', import.meta.url)
  try {
    const { name, version } = JSON.parse(fs.readFileSync(file, 'utf8'))
    if (name === PKG && typeof version === 'string' && /^\d+\.\d+\.\d+(?:-[\w.-]+)?(?:\+[\w.-]+)?$/.test(version)) return version
  } catch {}
  die('无法读取书桌版本，请重新解压完整安装包。', 'Cannot read the whale-desk version. Extract the complete setup archive again.')
}

const PKG_VERSION = REMOVE ? null : packageVersion()

function quoteWin(a) {
  return /^[\w\-.:\\/=@]+$/.test(a) ? a : '"' + a.replace(/"/g, '""') + '"'
}
function quotePosix(a) {
  return /^[\w\-.:/=@]+$/.test(a) ? a : "'" + a.replace(/'/g, "'\\''") + "'"
}
const shellLine = (parts) => parts.map(WIN ? quoteWin : quotePosix).join(' ')

// Run a CLI that may be a .exe or an npm .cmd shim. Only a launch failure (not a timeout or a
// non-zero exit) falls back to cmd.exe, so a command is never run twice.
function run(cmd, args, opts = {}) {
  const base = { encoding: 'utf8', timeout: 120000, windowsHide: true, ...opts }
  const direct = spawnSync(cmd, args, base)
  if (!WIN || !direct.error || !['ENOENT', 'EINVAL'].includes(direct.error.code)) return direct
  return spawnSync([cmd, ...args].map(quoteWin).join(' '), { ...base, shell: true })
}
const succeeded = (r) => !r.error && r.status === 0
const has = (cmd) => succeeded(run(cmd, ['--version'], { timeout: 30000 }))

function stamp() {
  const d = new Date()
  const p = (n, w = 2) => String(n).padStart(w, '0')
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}${p(d.getMilliseconds(), 3)}-${process.pid}`
}

const samePath = (a, b) => {
  if (typeof a !== 'string' || typeof b !== 'string') return false
  const na = path.resolve(a)
  const nb = path.resolve(b)
  return WIN ? na.toLowerCase() === nb.toLowerCase() : na === nb
}
// An entry is ours only when its first argument is exactly the entry point this script installs.
const isOurs = (srv) => !!srv && typeof srv === 'object' && Array.isArray(srv.args) && samePath(srv.args[0], entry)
const dataOf = (srv) => {
  const i = Array.isArray(srv?.args) ? srv.args.indexOf('--data') : -1
  return i >= 0 && typeof srv.args[i + 1] === 'string' ? srv.args[i + 1] : null
}
// What we want registered, given what is there now: keep a --data dir the user chose for our entry.
const desired = (existing) => ({
  command: process.execPath,
  args: [entry, '--data', (isOurs(existing) && dataOf(existing)) || defaultData],
})
const sameLaunch = (a, b) => !!a && a.command === b.command && JSON.stringify(a.args) === JSON.stringify(b.args)

// ---------- JSON clients ----------

function jsonClients() {
  const claudeDirs = []
  if (WIN) {
    if (process.env.APPDATA) claudeDirs.push(path.join(process.env.APPDATA, 'Claude'))
    // Microsoft Store build keeps its config in a virtualized folder.
    const pkgs = process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Packages')
    try {
      for (const d of fs.readdirSync(pkgs || '')) {
        if (/^Claude_/i.test(d)) claudeDirs.push(path.join(pkgs, d, 'LocalCache', 'Roaming', 'Claude'))
      }
    } catch { /* no Packages folder */ }
  } else if (MAC) {
    claudeDirs.push(path.join(home, 'Library', 'Application Support', 'Claude'))
  } else {
    claudeDirs.push(path.join(process.env.XDG_CONFIG_HOME || path.join(home, '.config'), 'Claude'))
  }
  const list = claudeDirs.map((d) => ({ label: 'Claude Desktop', dir: d, file: path.join(d, 'claude_desktop_config.json') }))
  list.push({ label: 'Cursor', dir: path.join(home, '.cursor'), file: path.join(home, '.cursor', 'mcp.json') })
  list.push({ label: 'Windsurf', dir: path.join(home, '.codeium', 'windsurf'), file: path.join(home, '.codeium', 'windsurf', 'mcp_config.json') })
  return list.filter((c) => { try { return fs.statSync(c.dir).isDirectory() } catch { return false } })
}

// Returns { exists, raw, bom, value } or { error }.
function readJsonFile(file) {
  if (!fs.existsSync(file)) return { exists: false, raw: null, bom: false, value: {} }
  const raw = fs.readFileSync(file)
  let text
  try { text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(raw) } catch { return { error: 'not UTF-8' } }
  const bom = text.startsWith(BOM)
  if (bom) text = text.slice(1)
  if (!text.trim()) return { exists: true, raw, bom, value: {} }
  let value
  try { value = JSON.parse(text) } catch { return { error: 'not plain JSON (comments or trailing commas?)' } }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return { error: 'not a JSON object' }
  if (value.mcpServers !== undefined && (typeof value.mcpServers !== 'object' || value.mcpServers === null || Array.isArray(value.mcpServers))) {
    return { error: '"mcpServers" is not an object' }
  }
  return { exists: true, raw, bom, value }
}

// Write next to the real file (follows a symlink), keep its permissions, swap in atomically, and
// refuse if the file changed since we read it.
function replaceFile(file, cur, text) {
  const target = cur.exists ? fs.realpathSync(file) : file
  const mode = cur.exists ? fs.statSync(target).mode & 0o777 : 0o600
  if (cur.exists) fs.copyFileSync(target, target + '.bak-' + NAME + '-' + stamp(), fs.constants.COPYFILE_EXCL)
  const tmp = target + '.tmp-' + NAME + '-' + stamp()
  fs.writeFileSync(tmp, text, { flag: 'wx', mode })
  try {
    fs.chmodSync(tmp, mode)
    JSON.parse(fs.readFileSync(tmp, 'utf8').replace(BOM, ''))
    for (let attempt = 1; ; attempt++) {
      const now = fs.existsSync(target) ? fs.readFileSync(target) : null
      if ((now === null) !== (cur.raw === null) || (now && !now.equals(cur.raw))) return 'changed'
      try { fs.renameSync(tmp, target); return 'ok' } catch (e) {
        // Briefly locked by the client, an editor or a scanner: retry a few times.
        if (!WIN || attempt >= 5 || !['EPERM', 'EBUSY', 'EACCES'].includes(e.code)) throw e
        sleepSync(300)
      }
    }
  } finally {
    if (fs.existsSync(tmp)) {
      try { fs.rmSync(tmp, { force: true }) } catch { warn('没删掉临时文件 / could not delete temp file: ' + tmp) }
    }
  }
}

// change(servers) returns 'write' | 'unchanged' | 'absent' | 'foreign'
function editJson(client, change) {
  const where = client.label + '：' + client.file
  try {
    const cur = readJsonFile(client.file)
    if (cur.error) {
      fail(`${where} 读不了（${cur.error}），没有改。请手动${REMOVE ? '删掉 whale-desk 一项' : '加入（见 mcp-config.json）'}`,
        `${client.label}: ${cur.error}; left unchanged. ${REMOVE ? 'Remove the whale-desk entry' : 'Add the entry from mcp-config.json'} by hand.`)
      return false
    }
    const cfg = cur.value
    cfg.mcpServers = cfg.mcpServers || {}
    const result = change(cfg.mcpServers)
    if (result === 'foreign') {
      warn(`${where} 里的 whale-desk 不是指向本脚本安装的，没有动它（要替换或删除加 --force）`,
        `${client.label}: its "whale-desk" entry does not point to this install; left it alone (use --force).`)
      return false
    }
    if (result === 'unchanged') { ok(where + '（已是最新 / up to date）'); return true }
    if (result === 'absent') { ok(where + '（本来就没有 / not present）'); return true }
    const done = replaceFile(client.file, cur, (cur.bom ? BOM : '') + JSON.stringify(cfg, null, 2) + '\n')
    if (done === 'changed') {
      fail(`${where} 刚被别的程序改过，没有改。请完全退出该客户端后重新运行`,
        `${client.label}: the file changed while setup was running; left unchanged. Quit the client and run setup again.`)
      return false
    }
    ok(where)
    return true
  } catch (e) {
    fail(`${where} 出错，没有改：${e.code || e.message}`, `${client.label}: ${e.code || e.message}; left unchanged.`)
    return false
  }
}

const addToJson = (servers) => {
  const has = Object.hasOwn(servers, NAME)
  const existing = servers[NAME]
  if (has && !isOurs(existing) && !FORCE) return 'foreign'
  const want = desired(existing)
  if (has && isOurs(existing) && sameLaunch(existing, want)) return 'unchanged'
  // Keep extra fields (env, type, ...) of our own entry; a forced replacement starts clean.
  servers[NAME] = isOurs(existing) ? { ...existing, ...want } : want
  return 'write'
}
const removeFromJson = (servers) => {
  if (!Object.hasOwn(servers, NAME)) return 'absent'
  if (!isOurs(servers[NAME]) && !FORCE) return 'foreign'
  delete servers[NAME]
  return 'write'
}

// ---------- CLI clients ----------
// lookup() returns { state: 'absent' } | { state: 'present', srv } | { state: 'error', why }

function cliClients() {
  const list = []
  if (has('claude')) {
    // User-scope servers live in the top-level "mcpServers" of .claude.json
    // (the same place `claude mcp add -s user` writes).
    const file = process.env.CLAUDE_CONFIG_DIR
      ? path.join(process.env.CLAUDE_CONFIG_DIR, '.claude.json')
      : path.join(home, '.claude.json')
    list.push({
      label: 'Claude Code',
      lookup: () => {
        try {
          const cur = readJsonFile(file)
          if (cur.error) return { state: 'error', why: file + ': ' + cur.error }
          const servers = cur.value.mcpServers || {}
          return Object.hasOwn(servers, NAME) ? { state: 'present', srv: servers[NAME] } : { state: 'absent' }
        } catch (e) { return { state: 'error', why: e.code || e.message } }
      },
      add: (srv) => run('claude', ['mcp', 'add', '-s', 'user', NAME, '--', srv.command, ...srv.args]),
      remove: () => run('claude', ['mcp', 'remove', '-s', 'user', NAME]),
      addHint: (srv) => ['claude', 'mcp', 'add', '-s', 'user', NAME, '--', srv.command, ...srv.args],
      removeHint: ['claude', 'mcp', 'remove', '-s', 'user', NAME],
    })
  }
  if (has('codex')) {
    list.push({
      label: 'Codex CLI',
      lookup: () => {
        const r = run('codex', ['mcp', 'get', NAME, '--json'], { timeout: 60000 })
        if (succeeded(r)) {
          try {
            const j = JSON.parse(r.stdout)
            return { state: 'present', srv: { command: j?.transport?.command, args: j?.transport?.args } }
          } catch { return { state: 'error', why: 'codex mcp get --json: unreadable output' } }
        }
        if (!r.error && /No MCP server named/i.test((r.stdout || '') + (r.stderr || ''))) return { state: 'absent' }
        return { state: 'error', why: r.error ? r.error.message : ((r.stderr || '').trim().split('\n').pop() || 'exit ' + r.status) }
      },
      add: (srv) => run('codex', ['mcp', 'add', NAME, '--', srv.command, ...srv.args]),
      remove: () => run('codex', ['mcp', 'remove', NAME]),
      addHint: (srv) => ['codex', 'mcp', 'add', NAME, '--', srv.command, ...srv.args],
      removeHint: ['codex', 'mcp', 'remove', NAME],
    })
  }
  return list
}

function cliAdd(c) {
  const found = c.lookup()
  const want = desired(found.srv)
  if (found.state === 'error') {
    fail(`${c.label} 查不到现在的登记（${found.why}），没有改。可手动运行：`, shellLine(c.addHint(want)))
    return false
  }
  if (found.state === 'present' && !isOurs(found.srv) && !FORCE) {
    warn(`${c.label} 里的 whale-desk 不是指向本脚本安装的，没有动它（要替换加 --force）`,
      `${c.label}: its "whale-desk" entry does not point to this install; left it alone (use --force).`)
    return false
  }
  if (found.state === 'present' && isOurs(found.srv) && sameLaunch(found.srv, want)) {
    ok(c.label + '（已是最新 / up to date）')
    return true
  }
  if (found.state === 'present' && !succeeded(c.remove())) {
    fail(`${c.label} 旧登记删不掉，没有改。可手动运行：`, shellLine(c.removeHint))
    return false
  }
  if (succeeded(c.add(want))) { ok(c.label); return true }
  // Put the previous entry back so a failed update does not leave the user with nothing.
  const prev = found.srv
  const restored = found.state === 'present' && prev?.command && Array.isArray(prev.args) && succeeded(c.add(prev))
  fail(`${c.label} 登记失败${restored ? '（原来那项已恢复）' : ''}，可手动运行：`, shellLine(c.addHint(want)))
  return false
}

function cliRemove(c) {
  const found = c.lookup()
  if (found.state === 'error') { fail(`${c.label} 查不到现在的登记（${found.why}），没有改。可手动运行：`, shellLine(c.removeHint)); return }
  if (found.state === 'absent') { ok(c.label + '（本来就没有 / not present）'); return }
  if (!isOurs(found.srv) && !FORCE) {
    warn(`${c.label} 里的 whale-desk 不是指向本脚本安装的，没有删（要删加 --force）`,
      `${c.label}: its "whale-desk" entry does not point to this install; left it (use --force).`)
    return
  }
  if (succeeded(c.remove())) ok(c.label)
  else fail(`${c.label} 撤销失败，可手动运行：`, shellLine(c.removeHint))
}

// ---------- install and smoke test ----------

function npmInvocation() {
  const dir = path.dirname(process.execPath)
  for (const cli of [
    path.join(dir, 'node_modules', 'npm', 'bin', 'npm-cli.js'),
    path.join(dir, '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js'),
  ]) {
    if (fs.existsSync(cli)) return { cmd: process.execPath, pre: [cli] }
  }
  return { cmd: 'npm', pre: [] }
}

function install() {
  fs.mkdirSync(appDir, { recursive: true })
  const pj = path.join(appDir, 'package.json')
  if (!fs.existsSync(pj)) fs.writeFileSync(pj, JSON.stringify({ name: 'whale-desk-local', private: true }, null, 2) + '\n')
  const npm = npmInvocation()
  if (!succeeded(run(npm.cmd, [...npm.pre, '--version'], { timeout: 60000 }))) {
    die('找不到能用的 npm。请重新安装 Node.js（自带 npm）：https://nodejs.org/',
      'No working npm found. Reinstall Node.js (it includes npm): https://nodejs.org/')
  }
  // No path arguments: the install location comes from cwd, so nothing needs shell quoting.
  const r = run(npm.cmd, [...npm.pre, 'install', `${PKG}@${PKG_VERSION}`, '--no-audit', '--no-fund', '--loglevel=error'],
    { cwd: appDir, stdio: 'inherit', timeout: 600000 })
  if (!succeeded(r) || !fs.existsSync(entry)) {
    die('安装失败（见上面 npm 的输出）。网络慢的话可以先换国内源再重试：npm config set registry https://registry.npmmirror.com',
      'Install failed (see the npm output above). Check your network or npm registry, then run this again.')
  }
}

// Handshake against a throwaway data directory; the real desk data is not touched.
function smokeTest() {
  return new Promise((resolve) => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'whale-desk-setup-'))
    const child = spawn(process.execPath, [entry, '--data', tmp], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
    let phase = 'init' // init -> tools -> closing -> done
    let result = null
    let stderr = ''
    let killed = false
    const finish = (code, signal) => {
      if (phase === 'done') return
      phase = 'done'
      clearTimeout(answerTimer)
      clearTimeout(hardStop)
      if (!result) result = { ok: false, why: `exited (${signal || code}) ${stderr.trim().split('\n').pop() || ''}`.trim() }
      else if (result.ok && (killed || code)) result.note = killed ? 'did not exit on its own' : 'exit code ' + code
      try { fs.rmSync(tmp, { recursive: true, force: true }) } catch { result.note = (result.note ? result.note + '; ' : '') + 'temp dir left at ' + tmp }
      resolve(result)
    }
    const settle = (r) => {
      if (phase === 'closing' || phase === 'done') return
      phase = 'closing'
      result = r
      clearTimeout(answerTimer)
      child.stdin.end()
      setTimeout(() => { if (child.exitCode === null && child.signalCode === null) { killed = true; child.kill() } }, 3000).unref()
    }
    const answerTimer = setTimeout(() => settle({ ok: false, why: 'no answer in 20 s' }), 20000)
    // Never wait forever, even if the process ignores the kill or keeps the pipes open.
    const hardStop = setTimeout(() => finish(null, 'timeout'), 30000)
    child.on('error', (e) => { settle({ ok: false, why: e.message }); finish(null, null) })
    child.on('close', finish)
    child.stdin.on('error', () => {})
    child.stderr.on('data', (d) => { stderr += d })
    const send = (msg) => { if (phase === 'init' || phase === 'tools') child.stdin.write(JSON.stringify(msg) + '\n') }
    readline.createInterface({ input: child.stdout }).on('line', (line) => {
      let msg
      try { msg = JSON.parse(line) } catch { return }
      if (!msg || typeof msg !== 'object' || msg.jsonrpc !== '2.0') return
      if (phase === 'init' && msg.id === 1) {
        if (msg.error || typeof msg.result?.protocolVersion !== 'string' || !msg.result?.serverInfo) {
          return settle({ ok: false, why: 'initialize: ' + JSON.stringify(msg.error || msg.result) })
        }
        phase = 'tools'
        send({ jsonrpc: '2.0', method: 'notifications/initialized' })
        send({ jsonrpc: '2.0', id: 2, method: 'tools/list' })
      } else if (phase === 'tools' && msg.id === 2) {
        const tools = Array.isArray(msg.result?.tools) ? msg.result.tools.filter((t) => t && typeof t.name === 'string').map((t) => t.name) : []
        if (msg.error || !tools.includes(MUST_HAVE_TOOL)) return settle({ ok: false, why: 'tools/list: ' + JSON.stringify(msg.error || tools) })
        settle({ ok: true, tools: tools.length })
      }
    })
    send({
      jsonrpc: '2.0', id: 1, method: 'initialize',
      params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'whale-desk-setup', version: PKG_VERSION } },
    })
  })
}

async function confirm(lines) {
  console.log(lines.join('\n'))
  if (YES || !process.stdin.isTTY) return
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout })
  await new Promise((r) => rl.question('\n按回车继续，Ctrl+C 取消 / Press Enter to continue, Ctrl+C to cancel ', r))
  rl.close()
}

// ---------- main ----------

const [maj, min] = process.versions.node.split('.').map(Number)
if (maj < MIN_NODE[0] || (maj === MIN_NODE[0] && min < MIN_NODE[1])) {
  die(`Node.js 版本太旧（${process.versions.node}，在 ${process.execPath}），需要 22.13 或更新，推荐 24 LTS：https://nodejs.org/`,
    `Node.js ${process.versions.node} (${process.execPath}) is too old. Install 22.13+ (24 LTS recommended): https://nodejs.org/`)
}

const jsons = jsonClients()
const clis = cliClients()
const found = [...new Set([...jsons.map((c) => c.label), ...clis.map((c) => c.label)])]
const quitHint = '  请先完全退出这些客户端（托盘里的也退出）。 / Fully quit these clients first.'

if (REMOVE) {
  await confirm(['', '从 MCP 客户端里移除 whale-desk / Removing whale-desk from MCP clients',
    `  客户端 / clients: ${found.length ? found.join(', ') : '（没找到 / none found）'}`, quitHint])
  console.log('')
  for (const c of jsons) editJson(c, removeFromJson)
  for (const c of clis) cliRemove(c)
  say(`\n书桌数据还在 ${defaultData}，程序在 ${appDir}；不要了可以自己删。`,
    `Desk data is kept in ${defaultData} and the program in ${appDir}. Delete them yourself if you no longer need them.`)
  if (failures) say(`\n有 ${failures} 项没撤成功，见上面的 ✗。 / ${failures} item(s) failed, see ✗ above.`)
  process.exit(failures ? 1 : 0)
}

await confirm([
  '',
  `whale-desk ${PKG_VERSION} 一键接入 / one-click MCP setup`,
  '',
  `  程序装到 / install to:   ${appDir}`,
  `  书桌数据 / desk data:    ${defaultData}`,
  `  登记到 / register with:  ${found.length ? found.join(', ') : '（没找到已装的客户端 / no known client found）'}`,
  '',
  quitHint,
  '  改配置前会先备份；不是指向本安装的 whale-desk 不会被替换。 / Configs are backed up; other "whale-desk" entries are kept.',
])

say('\n[1/3] 安装 / Installing ' + PKG + '@' + PKG_VERSION)
install()
ok('已安装 / installed')

say('\n[2/3] 试启动一次 / Starting the server once')
const smoke = await smokeTest()
if (!smoke.ok) die('书桌服务起不来：' + smoke.why, 'The server did not start: ' + smoke.why)
ok(`能启动，${smoke.tools} 个工具 / starts, ${smoke.tools} tools`)
if (smoke.note) warn('试启动结束时有异常 / test run ended oddly: ' + smoke.note)

say('\n[3/3] 登记到客户端 / Registering with clients')
const snippetFile = path.join(appDir, 'mcp-config.json')
fs.writeFileSync(snippetFile, JSON.stringify({ mcpServers: { [NAME]: desired(null) } }, null, 2) + '\n')
const registered = []
for (const c of jsons) if (editJson(c, addToJson)) registered.push(c.label)
for (const c of clis) if (cliAdd(c)) registered.push(c.label)

say(failures ? `\n完成，但有 ${failures} 项没成功，见上面的 ✗。 / Done with ${failures} failure(s), see ✗ above.` : '\n完成 / Done.')
if (registered.length) {
  const names = [...new Set(registered)]
  say(`  完全退出并重新打开 ${names.join('、')}，就能用书桌的工具了。可以对它说「看看书桌现在的状态」。`,
    `Quit and reopen ${names.join(', ')}, then ask it to "check the desk status".`)
}
say(`  其他客户端（Cherry Studio、LM Studio 等）：把 ${snippetFile} 里的内容填进它的 MCP 设置；VS Code 的配置用 "servers" 而不是 "mcpServers"。`,
  `Other clients: copy the entry from ${snippetFile}. VS Code uses "servers" instead of "mcpServers".`)
say('  升级或删掉旧版 Node.js 后，重新运行一次本脚本。 / Rerun this after upgrading or removing a Node.js version.')
process.exitCode = failures ? 1 : 0
