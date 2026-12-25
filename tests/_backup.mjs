// 测试里一个进程连着打几份备份时用这个。
// 备份目录的名字带到毫秒：机器快的时候，两份会落在同一毫秒，库照规矩拒绝覆盖，测试就碰运气地红。
// 每次先等到下一毫秒再打，名字就不会重。
import { backup as backupNow } from '../packages/core/lib/ops/backup.js'

export function nextMs() {
  const now = Date.now()
  while (Date.now() <= now) { /* 等到下一毫秒 */ }
}

export function backup(options) {
  nextMs()
  return backupNow(options)
}
