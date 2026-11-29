import fs from 'node:fs'
import path from 'node:path'

export function modelHeaders() {
  const key = fs.readFileSync(path.join(process.env.LOCALAPPDATA, 'WhaleRecall-3229aed', 'model.key'), 'utf8').trim()
  if (!key) throw new Error('本机核对服务密钥为空')
  return { 'Content-Type': 'application/json', Authorization: 'Bearer ' + key }
}
