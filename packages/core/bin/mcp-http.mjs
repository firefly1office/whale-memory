import fs from 'node:fs'
import path from 'node:path'
import http from 'node:http'
import { isIPv4 } from 'node:net'
import { createHash, timingSafeEqual } from 'node:crypto'
import { generateTokenFile } from './private-token.mjs'
import { decodeUtf8, NOT_UTF8 } from '../lib/entry-input.js'
import { jsonText } from '../lib/stored-lines.js'
import { readEnv } from '../lib/env.js'

const MAX_BODY = 1024 * 1024
const digest = token => createHash('sha256').update(token).digest()

function loopback(host) {
  return host === 'localhost' || host === '[::1]' || (isIPv4(host) && host.startsWith('127.'))
}

export function parseAddress(value) {
  const match = /^(?:(\[[^\]]+\]|[^:]+):)?(\d{1,5})$/.exec(value)
  if (!match || Number(match[2]) > 65535) throw new Error('--http expects [host:]port')
  const host = (match[1] || '127.0.0.1').toLowerCase()
  if (!loopback(host)) throw new Error('--http requires a loopback address')
  return { host: host === 'localhost' ? '127.0.0.1' : host.replace(/^\[|\]$/g, ''), port: Number(match[2]) }
}

function validOrigin(value) {
  const match = /^https?:\/\/(\[::1\]|[a-z0-9.]+)(?::(\d{1,5}))?$/i.exec(value)
  return Boolean(match && loopback(match[1].toLowerCase()) && !(Number(match[2]) > 65535))
}

export function resolveToken(data, tokenFile, env = process.env) {
  const supplied = readEnv('MCP_TOKEN', env)?.trim()
  const file = tokenFile || (!supplied && path.join(path.dirname(data), 'mcp-token'))
  let token = supplied
  if (file) {
    try {
      token = fs.readFileSync(file, 'utf8').trim()
    } catch (error) {
      if (error.code !== 'ENOENT') throw error
      try {
        const generated = generateTokenFile(file)
        if (generated.warning) process.stderr.write(generated.warning + '\n')
        token = generated.token
      } catch (creationError) {
        if (creationError.code !== 'EEXIST') throw creationError
        token = fs.readFileSync(file, 'utf8').trim()
      }
    }
  }
  if (!token || /[^\x21-\x7e]/.test(token)) throw new Error('MCP token must contain visible ASCII characters without spaces')
  return { token, file }
}

async function receive(req, res, handle, expected, protocols) {
  const end = (status, headers = {}) => res.writeHead(status, headers).end()
  const json = (status, value) => res.writeHead(status, { 'Content-Type': 'application/json' }).end(jsonText(value))
  if (req.headers.origin !== undefined && !validOrigin(req.headers.origin)) return end(403)
  if (!req.url.startsWith('/')) return end(404)
  const url = new URL(req.url, 'http://localhost')
  if (url.pathname !== '/mcp' || req.url.startsWith('//')) return end(404)
  const auth = req.headers.authorization
  const token = auth === undefined ? url.searchParams.get('token') : /^Bearer (\S+)$/i.exec(auth)?.[1]
  if (!token || !timingSafeEqual(digest(token), expected)) return end(401, { 'WWW-Authenticate': 'Bearer' })
  const version = req.headers['mcp-protocol-version']
  if (version !== undefined && !protocols.includes(version)) return end(400)
  if (req.method !== 'POST') return end(405, { Allow: 'POST' })
  if (Number(req.headers['content-length']) > MAX_BODY) return end(413, { Connection: 'close' })
  let size = 0
  const chunks = []
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length
    if (size > MAX_BODY) return end(413, { Connection: 'close' })
    chunks.push(chunk)
  }
  const unreadable = message => json(400, { jsonrpc: '2.0', id: null, error: { code: -32700, message } })
  const text = decodeUtf8(Buffer.concat(chunks))
  if (text === null) return unreadable(NOT_UTF8)
  let message
  try { message = JSON.parse(text) } catch { return unreadable('Invalid JSON') }
  const reply = await handle(message, version ?? protocols[0])
  if (reply === null) return end(202)
  return json(reply.error?.code === -32600 ? 400 : 200, reply)
}

export async function listenHttp(address, token, handle, protocols) {
  const { host, port } = parseAddress(address)
  const expected = digest(token)
  const server = http.createServer((req, res) => {
    receive(req, res, handle, expected, protocols).catch(() => {
      if (!res.destroyed && !res.headersSent) res.writeHead(500).end()
    })
  })
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, host, () => { server.off('error', reject); resolve() })
  })
  return server
}
