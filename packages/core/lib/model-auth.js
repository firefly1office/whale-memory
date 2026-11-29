import fs from 'node:fs'
import path from 'node:path'

export function modelHeaders(port) {
  const headers = { 'Content-Type': 'application/json' }
  if (Number(process.env.WHALE_LOCAL_RECALL_PORT) === port && process.env.WHALE_LOCAL_RECALL_TOKEN) {
    return { ...headers, Authorization: 'Bearer ' + process.env.WHALE_LOCAL_RECALL_TOKEN }
  }
  if (port === 18473 && process.env.LOCALAPPDATA) {
    // The installed QQ Agent key belongs only to its own loopback service.
    try {
      const key = fs.readFileSync(path.join(process.env.LOCALAPPDATA, 'WhaleRecall-3229aed', 'model.key'), 'utf8').trim()
      if (!key) throw new Error('本机核对服务密钥为空')
      return { ...headers, Authorization: 'Bearer ' + key }
    } catch (error) {
      if (error.code !== 'ENOENT') throw error
    }
  }
  return headers
}
