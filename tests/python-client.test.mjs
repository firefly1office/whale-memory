// Python 的两个封装（adapters/python/）：从 node:test 里起一个 Python，照使用者的写法调。
// 本机没有 Python 3.8 以上就跳过；要指定解释器，设环境变量 PYTHON。只用临时目录里的虚构数据，HTTP 只听 127.0.0.1。
import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import { spawn, spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { safeRemove, tmpDir } from './_safety.mjs'
import { listen } from '../packages/core/bin/whale-memory-serve.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
const ADAPTER = path.join(root, 'adapters', 'python')
const TOKEN = 'test-token-' + 'x'.repeat(32)

const PYTHON = [process.env.PYTHON, ...(process.platform === 'win32' ? ['py', 'python'] : ['python3', 'python'])]
  .filter(Boolean)
  .find((exe) => spawnSync(exe, ['-c', 'import sys; sys.exit(sys.version_info < (3, 8))'], { windowsHide: true }).status === 0)
const pyTest = (name, fn) => test(name, { skip: PYTHON ? false : '本机没有 Python 3.8 以上' }, fn)

function tmp(t) {
  const dir = tmpDir('whale-python-test-')
  t.after(() => safeRemove(dir))
  return dir
}

// 跑一小段 Python。本机自己的代理、WHALE_* 设置不带进去，要什么由用例给。
function py(code, { args = [], env = {} } = {}) {
  const clean = { ...process.env }
  for (const key of Object.keys(clean)) if (/_proxy$|^WHALE_/i.test(key)) delete clean[key]
  const child = spawn(PYTHON, ['-X', 'utf8', '-B', '-c', 'import sys; sys.path.insert(0, sys.argv[1])\n' + code, ADAPTER, ...args],
    { env: { ...clean, WHALE_LANG: 'zh', ...env }, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
  const out = [], err = []
  child.stdout.on('data', (d) => out.push(d))
  child.stderr.on('data', (d) => err.push(d))
  return new Promise((resolve, reject) => {
    child.on('error', reject)
    child.on('close', (status) => resolve({ status, out: Buffer.concat(out).toString('utf8').trim(), err: Buffer.concat(err).toString('utf8') }))
  })
}

async function serve(t, data) {
  const running = await listen({ data, host: '127.0.0.1', port: 0, token: TOKEN, lang: 'zh', owner: false, readonly: false })
  t.after(() => running.close())
  return running.url
}

// 起一个随手写的 HTTP 端，收下的请求都记进 seen
async function fake(t, reply) {
  const seen = []
  const server = http.createServer((req, res) => {
    const chunks = []
    req.on('data', (c) => chunks.push(c))
    req.on('end', () => {
      const got = { method: req.method, url: req.url, headers: req.headers, body: Buffer.concat(chunks).toString('utf8') }
      seen.push(got)
      reply(got, res, req)
    })
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise((resolve) => { server.close(resolve); server.closeAllConnections() }))
  return { seen, url: 'http://127.0.0.1:' + server.address().port }
}

// ── HTTP 客户端：令牌和正文只到本机服务 ─────────────────────────────────
pyTest('HTTP：电脑设了代理，发给本机服务的令牌和正文也不经过它', async (t) => {
  const url = await serve(t, tmp(t))
  const proxy = await fake(t, (got, res) => { res.writeHead(502); res.end() })
  const r = await py(`
from whale_memory_http import WhaleMemoryHTTP
mem = WhaleMemoryHTTP(sys.argv[2], token=sys.argv[3])
print(mem.write('只该留在本机的一句话')['ok'], mem.info()['ok'])
`, { args: [url, TOKEN], env: { http_proxy: proxy.url, https_proxy: proxy.url, all_proxy: proxy.url } })
  assert.deepEqual(proxy.seen, [])
  assert.equal(r.out, 'True True', r.err)
})

pyTest('HTTP：对面回重定向就报错，不把令牌带去别的地址', async (t) => {
  const other = await fake(t, (got, res) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"ok":true,"result":{}}') })
  const front = await fake(t, (got, res) => { res.writeHead(Number(got.headers['idempotency-key'] || 302), { location: other.url + '/else' }); res.end() })
  const r = await py(`
from whale_memory_http import WhaleMemoryHTTP, WhaleMemoryHTTPError
mem = WhaleMemoryHTTP(sys.argv[2], token=sys.argv[3])
def status(fn):
    try: return ('没报错', fn())
    except WhaleMemoryHTTPError as e: return e.status
print(status(mem.info), *[status(lambda: mem.write('只该留在本机的一句话', idempotency_key=code)) for code in ('301', '302', '303', '307', '308')])
`, { args: [front.url, TOKEN] })
  assert.deepEqual(other.seen, [])
  assert.equal(r.out, '302 301 302 303 307 308', r.err)
})

pyTest('CLI：正文、想法和后记开头的双横线都按原文传入', async t => {
  const r = await py(`
from whale_memory import WhaleMemory
m = WhaleMemory(sys.argv[2])
text = '---\\n今天下雨=是'
made = m.write(text, thought='-- 她')
assert made['ok']
assert m.revise(made['id'], '--后来寄出去了')['ok']
item = m.read()['items'][0]
assert (item['text'], item['thought'], item['later']) == (text, '-- 她', ['--后来寄出去了'])
`, { args: [tmp(t)] })
  assert.equal(r.status, 0, r.err)
})

pyTest('CLI：超时和启动失败只抛双语 WhaleMemoryError，不带路径或正文', async t => {
  const r = await py(`
from whale_memory import WhaleMemory, WhaleMemoryError
import os, traceback
for opts in [dict(timeout=0.001), dict(node=os.path.join(sys.argv[2], 'missing-node'))]:
    try:
        WhaleMemory(sys.argv[2], **opts).write(sys.argv[3])
    except WhaleMemoryError as e:
        assert not e.command and not e.stdout and not e.stderr
        assert sys.argv[3] not in traceback.format_exc() and sys.argv[2] not in str(e)
        print(e)
    else:
        raise AssertionError()
`, { args: [tmp(t), '只写给自己'] })   // 正文从参数进：Python 3.13 起，回溯会把 -c 里的源码行也印出来
  assert.equal(r.status, 0, r.err)
  for (const line of r.out.split(/\r?\n/)) assert.match(line, /[a-zA-Z].*[一-龥]/)
})

pyTest('HTTP：令牌文件可带 UTF-8 BOM', async t => {
  const file = path.join(tmp(t), 'serve.token')
  fs.writeFileSync(file, '\ufeff' + TOKEN + '\r\n')
  const r = await py(`
from whale_memory_http import WhaleMemoryHTTP
print(WhaleMemoryHTTP(sys.argv[2], token_file=sys.argv[3]).info()['ok'])
`, { args: [await serve(t, tmp(t)), file] })
  assert.equal(r.out, 'True', r.err)
})

pyTest('HTTP：按示例复用字符串键只写一次，True 每次产生新键', async t => {
  const doc = fs.readFileSync(path.join(root, 'adapters', 'README.md'), 'utf8')
  assert.match(doc, /^made = mem.write\(.*idempotency_key=key\)/m)
  const r = await py(`
from whale_memory_http import WhaleMemoryHTTP
from uuid import uuid4
mem = WhaleMemoryHTTP(sys.argv[2], token=sys.argv[3])
key = uuid4().hex
for i in range(2):
    assert mem.write('今天把柜子修好了', idempotency_key=key)['ok']
print(len(mem.read()['items']))
for i in range(2):
    assert mem.write('今天把柜子修好了', idempotency_key=True)['ok']
print(len(mem.read()['items']))
`, { args: [await serve(t, tmp(t)), TOKEN] })
  assert.deepEqual(r.out.split(/\r?\n/), ['1', '3'], r.err)
  assert.match(doc, /^key = uuid4\(\).hex/m)
})

for (const name of ['smoke', 'smoke_http']) {
  pyTest('Python 自查核对实际写入回执：' + name, async () => {
    const r = await py('import ' + name + ' as smoke; sys.exit(smoke.main())')
    assert.equal(r.status, 0, r.err + r.out)
  })
}

pyTest('Python CLI：以减号开头的正文、备注照写，帮助页或错误形状不能冒充回执', async (t) => {
  const r = await py(`
from whale_memory import WhaleMemory, WhaleMemoryError
from unittest.mock import patch
from subprocess import CompletedProcess
m = WhaleMemory(sys.argv[2])
made = m.write('--help')
assert made.get('id'), made
assert m.read()['items'][0]['text'] == '--help'
assert m.seal(made['id'], note='--help')['sealed']
assert m.read(sealed=True)['items'][0]['sealed']['note'] == '--help'
assert m.write('')['ok'] is False
assert m.detail('灯塔')['status'] == 'unmatched'
for raw in ['正文', 'null', '[]', '{}', '{"ok":"true"}', '{"ok":true}', '{"ok":true,"usage":[]}']:
    with patch('subprocess.run', return_value=CompletedProcess([], 0, raw.encode(), b'')):
        try: m.write('正文')
        except WhaleMemoryError as e:
            assert '正文' not in str(e) and '（' in str(e)
        else: raise AssertionError('无效回执被接受')
`, { args: [tmp(t)] })
  assert.equal(r.status, 0, r.err)
})

pyTest('Python CLI：空目录当场报错，省略目录才用默认值', async (t) => {
  const dir = tmp(t)
  const r = await py(`
from whale_memory import WhaleMemory
from pathlib import Path
for root in ['', '   ', chr(9)]:
    try: WhaleMemory(root)
    except ValueError as e: assert '（' in str(e)
    else: raise AssertionError('空目录被接受')
assert WhaleMemory().data_root == Path(sys.argv[2]).resolve()
`, { args: [dir], env: { WHALE_DATA_DIR: dir } })
  assert.equal(r.status, 0, r.err)
})
