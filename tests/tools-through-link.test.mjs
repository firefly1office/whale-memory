// 仓库路径里有一段是链接（符号链接、Windows 目录联接）时，工具也要真的跑。
// Node 把 import.meta.url 解成真实路径，argv[1] 不解；直接比两个字符串永远不相等，主程序不跑，
// 退出码还是 0：定时任务看到的是「备份成功」，其实一份都没有。
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

import { tmpDir, safeRemove } from './_safety.mjs'
import * as exp from '../packages/core/lib/self-experience.js'

const root = fileURLToPath(new URL('../', import.meta.url))

function lab(t) {
  const base = tmpDir('whale-link-')
  const link = path.join(base, 'repo')
  try { fs.symlinkSync(root, link, 'junction') } catch (e) {
    safeRemove(base)
    if (['EPERM', 'EACCES', 'ENOSYS', 'ENOTSUP'].includes(e.code)) return t.skip('当前系统不能建立目录联接')
    throw e
  }
  // 先摘链接再清目录：清理不能顺着它走进仓库
  t.after(() => { fs.unlinkSync(link); safeRemove(base) })
  const data = path.join(base, 'data')
  const mem = path.join(data, 'plugin-data', 'biomimetic-memory')
  const row = exp.addExperience(mem, { text: '去看了海' })
  const go = (script, ...args) => {
    const r = spawnSync(process.execPath, [path.join(link, 'tools', script), ...args], { encoding: 'utf8', env: { ...process.env, THEN_LATER_DATA_DIR: '', WHALE_DATA_DIR: '' } })
    return { status: r.status, out: r.stdout, err: r.stderr }
  }
  return { base, link, data, mem, row, go }
}

test('经过链接运行：备份真的打出一份，恢复演练和体检该报错就报错', (t) => {
  const setup = lab(t)
  if (!setup) return
  const { base, data, mem, row, go } = setup
  const out = path.join(base, 'backups')
  const made = go('backup.mjs', '--data', data, '--out', out)
  assert.equal(made.status, 0, made.out + made.err)
  assert.equal(JSON.parse(made.out).ok, true)
  assert.equal(fs.readdirSync(out).length, 1)
  const missing = go('restore-check.mjs', '--from', path.join(base, '没有这份'))
  assert.equal(missing.status, 1)
  assert.equal(JSON.parse(missing.out).verdict, '不可恢复')
  exp.reviseExperience(mem, { id: row.id, thought: '还想再去' })
  fs.rmSync(path.join(mem, 'self-experience.jsonl'))
  const sick = go('doctor.mjs', mem)
  assert.equal(sick.status, 1)
  assert.match(sick.out, /经历主文件/)
})

test('经过链接运行：迁移、重签、指标、星图、管理页、夜间整理都有输出', (t) => {
  const setup = lab(t)
  if (!setup) return
  const { base, data, mem, go } = setup
  const input = path.join(base, 'input.json')
  fs.writeFileSync(input, '[]')
  for (const [script, ...args] of [
    ['migrate-later-events.mjs', '--data=' + data],
    ['migrate-recall-events.mjs', '--data=' + data],
    ['resign-storage.mjs', '--help'],
    ['metrics.mjs', '--data=' + data],
    ['star-map.mjs', '--data=' + data, '--out=' + path.join(base, 'star.html')],
    ['admin.mjs', mem, '--export', path.join(base, 'admin.html')],
    ['nightly-consolidate.mjs', mem],
    ['preflight.mjs', '--text', '没什么特别的'],
    ['eval-locomo.mjs', '--help'],
    ['longmemeval-to-jsonl.mjs', input, path.join(base, 'output.jsonl')]
  ]) {
    const r = go(script, ...args)
    assert.equal(r.status, 0, script + '：' + r.err)
    if (script === 'admin.mjs') assert.match(fs.readFileSync(path.join(base, 'admin.html'), 'utf8'), /静态导出/)
    assert.notEqual((r.out + r.err).trim(), '', script + ' 退出码 ' + r.status + '，一个字都没输出')
  }
})

test('经过换了名字的文件链接运行预检：照样扫、照样命中', (t) => {
  const setup = lab(t)
  if (!setup) return
  const { base } = setup
  const alias = path.join(base, 'scan.mjs')
  try { fs.symlinkSync(path.join(root, 'tools', 'preflight.mjs'), alias, 'file') } catch (error) {
    if (error.code === 'EPERM') return t.skip('这台机器不让普通用户建文件链接')
    throw error
  }
  const r = spawnSync(process.execPath, [alias, '--text', '电话 13800000000'], { encoding: 'utf8' })
  assert.equal(r.status, 1, '退出码 ' + r.status + '，输出 ' + JSON.stringify(r.stdout))
})

test('tools/ 里判断「是不是直接运行」只有一处写法', () => {
  const dir = path.join(root, 'tools')
  const own = fs.readdirSync(dir).filter((n) => n.endsWith('.mjs') && fs.readFileSync(path.join(dir, n), 'utf8').includes('process.argv[1]'))
  assert.deepEqual(own, [], '这些工具自己比 process.argv[1]，换成 lib/is-main.mjs 的 isMainModule(import.meta.url)')
})

test('迁移工具：--data B 和 --data=B 是一回事；开关认不出就停下，不去动当前目录的库', (t) => {
  const setup = lab(t)
  if (!setup) return
  const { base } = setup
  const at = '2026-11-01T03:00:00.000Z'
  const seed = (name) => {
    const data = path.join(base, name), mem = path.join(data, 'plugin-data', 'biomimetic-memory')
    fs.mkdirSync(mem, { recursive: true })
    fs.writeFileSync(path.join(mem, 'self-experience.jsonl'), JSON.stringify({ id: 'exp_a', at, then: { text: '原话' }, recalls: 2, later: [{ at, thought: '后记' }] }) + '\n')
    return { data, read: () => fs.readFileSync(path.join(mem, 'self-experience.jsonl'), 'utf8') }
  }
  for (const script of ['migrate-later-events.mjs', 'migrate-recall-events.mjs']) {
    const here = seed(script + '-here'), there = seed(script + '-there')
    const before = here.read()
    const go = (...args) => spawnSync(process.execPath, [path.join(root, 'tools', script), ...args], { encoding: 'utf8', cwd: here.data, env: { ...process.env, THEN_LATER_DATA_DIR: '', WHALE_DATA_DIR: '' } })
    for (const args of [['--dta', there.data, '--apply'], ['--data', '--apply'], ['--data=', '--apply'], ['--apply', there.data], ['--data', there.data, '--data=' + here.data, '--apply'], ['--apply=true'], ['--data', there.data, '--apply', '--dry-run']]) {
      assert.equal(go(...args).status, 2, script + ' ' + args.join(' '))
    }
    // 默认就是只看不写，写上 --dry-run 是同一件事
    assert.equal(go('--data', there.data, '--dry-run').status, 0)
    assert.equal(there.read(), before)
    const r = go('--data', there.data, '--apply')
    assert.equal(r.status, 0, r.stderr)
    assert.notEqual(there.read(), before)
    assert.equal(here.read(), before)
  }
})

for (const script of ['examples/conversation-rhythm/score.mjs', 'examples/emotion-bridge/next-day/score.mjs', 'packages/desk/install-candidate.mjs']) {
  test('经过链接运行也会检查必填参数：' + script, t => {
    const setup = lab(t)
    if (!setup) return
    const { link } = setup
    const r = spawnSync(process.execPath, [path.join(link, script)], { encoding: 'utf8' })
    assert.equal(r.status, 1)
    assert.match(r.stderr, /usage: node|用法：node/i)
  })
}
