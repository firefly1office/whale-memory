import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { tmpDir, safeRemove } from './_safety.mjs'

const desk = fileURLToPath(new URL('../packages/desk/', import.meta.url))
const [major, minor] = process.versions.node.split('.').map(Number)
const deskTest = major > 22 || (major === 22 && minor >= 13) ? test : test.skip

async function reservation(t, offered) {
  const { createHostEnvironment, createInteractiveFixture } = await import('../packages/desk/api.mjs')
  const base = tmpDir('whale-grant-')
  const open = () => createInteractiveFixture({
    env: createHostEnvironment({ base }), options: { maxOpportunities: 1, renewGrant: true },
  })
  let fixture = open()
  t.after(async () => { await fixture.close(); safeRemove(base) })
  let { handle } = await fixture.adapter.attach()
  const invoke = (name, args) => fixture.adapter.invoke(handle, name, args)
  const startMs = Date.now() + (offered ? 300 : 60_000)
  const booked = await invoke('time_set', { baseVersion: 0, startMs, endMs: startMs + 60_000, operationId: 'reserve-01' })
  assert.equal(booked.ok, true)
  if (offered) {
    await sleep(350)
    fixture.env.scheduler.tick()
    assert.equal(fixture.admin.plan().state, 'offered')
  }
  return {
    get fixture() { return fixture },
    grant: () => fixture.admin.state().planRow.grant_ref,
    invoke,
    async restart() {
      await fixture.close()
      fixture = open()
      handle = (await fixture.adapter.attach()).handle
    },
  }
}

for (const state of ['scheduled', 'offered', 'active']) {
  deskTest(`重启后撤回计划授权立即阻止写入（${state}）`, async (t) => {
    const r = await reservation(t, state !== 'scheduled')
    const original = r.grant()
    await r.restart()
    if (state === 'active') assert.ok((await r.invoke('workspace_list', {})).ok)
    const { admin } = r.fixture
    assert.equal(admin.plan().state, state)
    assert.equal(admin.stopGrant(r.grant()).res.result, 'accepted')
    assert.equal(admin.plan().state, state === 'active' ? 'closing' : 'cancelled')
    assert.equal((await r.invoke('workspace_create', { title: '稿', text: '字', operationId: 'after-stop' })).ok, false)
    assert.equal(r.grant(), original)
    await r.restart()
    assert.equal(r.fixture.admin.plan().canSchedule, false)
  })
}

deskTest('写者只能使用本次预约的授权，同一作用域的新授权不能替代', async (t) => {
  const { createGrantExecutionGuard } = await import('../packages/desk/api.mjs')
  const r = await reservation(t, true)
  assert.ok((await r.invoke('workspace_list', {})).ok)
  const { env, admin } = r.fixture
  const [slot] = admin.state().slots
  const expected = { slotId: slot.id, runId: slot.run_id, scope: env.cfg.scope }
  for (const ref of [slot.grant_ref, env.issueGrant()]) {
    const guard = createGrantExecutionGuard(env.trustDir, ref, path.join(env.base, 'sched', 'slots.sqlite'))
    try { assert.equal(guard.check(expected), ref === slot.grant_ref) }
    finally { guard.close() }
  }
})

for (const fault of ['已撤回', '缺失', '计划换过两次授权']) {
  deskTest(`重启先核预约授权（${fault}）`, async (t) => {
    const r = await reservation(t, fault !== '已撤回')
    const { env, _db } = r.fixture
    if (fault === '已撤回') env.registry.revoke(r.grant())
    else if (fault === '缺失') env.scheduler.db.exec("UPDATE slots SET grant_ref=''")
    else {
      for (let i = 0; i < 2; i++) _db.prepare('UPDATE plan SET grant_ref=?').run(env.issueGrant())
    }
    await r.restart()
    const plan = await r.invoke('time_read', {})
    assert.equal(plan.state, 'cancelled')
    assert.match(plan.note, /授权.*\/ .*grant/i)
    assert.doesNotMatch(JSON.stringify(plan), /grant-[a-f0-9]{32}/)
    assert.equal((await r.invoke('workspace_create', { title: '稿', text: '字', operationId: 'old-grant' })).ok, false)
  })
}

deskTest('临时目录为链接时，演示只清掉自己创建的目录', (t) => {
  const root = tmpDir('whale-demo-')
  t.after(() => safeRemove(root))
  const real = path.join(root, 'real')
  const link = path.join(root, 'link')
  fs.mkdirSync(real)
  fs.mkdirSync(path.join(real, 'stage-a-keep'))
  fs.symlinkSync(real, link, 'junction')
  const out = execFileSync(process.execPath, [path.join(desk, 'examples/quickstart.mjs')], {
    encoding: 'utf8', env: { ...process.env, TEMP: link, TMP: link, TMPDIR: link },
  })
  assert.equal(JSON.parse(out).cleanup, 'temporary directory removed')
  assert.deepEqual(fs.readdirSync(real), ['stage-a-keep'])
})

test('安装程序从书桌包取版本，解压后的安装目录也能单独运行', (t) => {
  const root = tmpDir('whale-setup-')
  t.after(() => safeRemove(root))
  const setup = path.join(root, 'setup')
  fs.mkdirSync(setup)
  const src = fs.readFileSync(path.join(desk, 'setup/setup.mjs'), 'utf8')
  // 只读版本，不能探测客户端或真的安装。
  const probe = path.join(setup, 'setup.mjs')
  const main = src.indexOf('// ---------- main ----------')
  assert.ok(main > 0)
  fs.writeFileSync(probe, src.slice(0, main) + '\nconsole.log(PKG_VERSION)')
  const manifest = path.join(root, 'package.json')
  fs.writeFileSync(manifest, JSON.stringify({ name: 'whale-desk', version: '9.8.7-test.1' }))
  const version = () => execFileSync(process.execPath, [probe], { encoding: 'utf8' }).trim()
  assert.equal(version(), '9.8.7-test.1')
  fs.renameSync(manifest, path.join(setup, 'package.json'))
  assert.equal(version(), '9.8.7-test.1')
})

test('中英文安装说明的版本与书桌包同步，写明第二个服务退出', () => {
  const read = name => fs.readFileSync(path.join(desk, name), 'utf8')
  const { version } = JSON.parse(read('package.json'))
  for (const file of ['README.md', 'README.en.md', 'mcp-zh.md', 'mcp.md', 'setup/先看我-README.txt']) {
    const doc = read(file)
    for (const [, v] of doc.matchAll(/(?:whale-desk@|whale-desk-setup-|desk-v)(\d+\.\d+\.\d+(?:-[\w.-]+?)?(?:\+[\w.-]+?)?)(?=\.zip|[^\w.-]|$)/g)) {
      assert.equal(v, version, file)
    }
    if (file.startsWith('mcp')) {
      assert.match(doc, /第二个.*服务.*退出|second .*server.*exits/i, file)
    }
  }
})

test('我的空档在整分时隐藏秒，有秒时保留', () => {
  const lines = fs.readFileSync(path.join(desk, 'ui.mjs'), 'utf8').split(/\r?\n/)
  const helpers = lines.filter((line) => /^\s*const (shanghai|clockTime|display)=ms=>/.test(line))
  const display = new Function(helpers.join('\n') + '\nreturn display')()
  const start = Date.parse('2026-12-25T15:00:00+08:00')
  assert.equal(display(start), '2026-12-25 15:00')
  assert.equal(display(start + 32000), '2026-12-25 15:00:32')
})

deskTest('书桌包入口每个运行时导出都有对应类型声明', async () => {
  const api = await import('../packages/desk/api.mjs')
  const types = fs.readFileSync(path.join(desk, 'index.d.ts'), 'utf8')
  const declared = [...types.matchAll(/^export (?:declare )?(?:function|const|class) (\w+)/gm)].map((m) => m[1])
  assert.deepEqual(declared.sort(), Object.keys(api).sort())
  for (const name of declared) assert.equal(typeof api[name], name === 'workspace' ? 'object' : 'function', name)
})

deskTest('没有写者时核验也返回 Promise，宿主声明保留核验和只读库的结果', async (t) => {
  const { readClosedVault } = await import('../packages/desk/api.mjs')
  const { fixture } = await reservation(t, false)
  const result = fixture.admin.verify()
  assert.ok(result instanceof Promise)
  assert.deepEqual(await result, { verdict: 'indeterminate', reasons: ['no_writer'], operations: 0 })
  const { value, epoch, stamp } = readClosedVault(fixture.env.cfg)
  assert.equal(value.format, 'private-desk/v1')
  assert.equal(typeof epoch, 'string')
  assert.equal(typeof stamp, 'string')
  const types = fs.readFileSync(path.join(desk, 'index.d.ts'), 'utf8')
  assert.match(types, /verify\(\): Promise<VerificationResult>/)
  assert.match(types, /readClosedVault\(.*\): \{ value: .*epoch: string; stamp: string \}/)
})
