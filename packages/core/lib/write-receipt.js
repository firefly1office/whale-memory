// 业务写与外壳共用的失败形状。存储细节留在原 Error 的 cause / 服务日志里，不交给调用方。
import { LOCKED_MESSAGE } from './file-lock.js'

// 审23-应改2：库层的输入错误统一带 code，并标明「这句话只含调用方亲手给的值、可以原样回给调用方」。
// 外壳（MCP / 命令行 / HTTP）只做协议转换，不再自己猜哪句能露。
export function inputError(message, code = 'INVALID_INPUT', extra = {}) {
  return Object.assign(new Error(message), { code, publicMessage: true }, extra)
}

export function errorCode(error, fallback = 'WRITE_FAILED') {
  return typeof error?.code === 'string' && error.code ? error.code : fallback
}

export function publicErrorMessage(error, fallback = 'Operation failed. Run then-later doctor.（操作失败，请运行 then-later doctor。）') {
  const code = errorCode(error, '')
  if (code === 'LOCK_TIMEOUT') return LOCKED_MESSAGE
  if (code === 'STORE_BUSY') return 'The store is busy. Try again shortly.（记忆库正在写入，请稍后重试。）'
  if (code === 'EXPERIENCE_CORRUPT' && error.publicMessage === true) return error.message
  const bad = Number.isSafeInteger(error?.bad) && error.bad >= 0 ? error.bad : null
  if (bad !== null && /(?:CORRUPT|BAD_LINES)$/.test(code)) return 'Invalid data rows: ' + bad + '. Run then-later doctor.（数据有 ' + bad + ' 行无法解析或不合格，请运行 then-later doctor。） ' + code
  // 这两个库消息只含调用方亲手给的 token，不含候选、路径或存储正文。
  if (code === 'EXPERIENCE_NOT_FOUND' || code === 'EXPERIENCE_AMBIGUOUS' || code === 'ERASE_AMBIGUOUS_ID' || code.startsWith('INVALID_') || code === 'CHAPTER_NOT_FOUND') {
    return String(error?.message || fallback)
  }
  if (error?.publicMessage === true) return String(error?.message || fallback)
  // 未带 code 的通常是输入校验；它们本来就面向调用方。带 code 的存储错误一律不回原话。
  if (!code) return String(error?.message || error || fallback)
  return fallback + ' ' + code
}

export function writeFailure(error, fallbackCode = 'WRITE_FAILED') {
  const code = errorCode(error, fallbackCode)
  return { ok: false, code, error: publicErrorMessage(error) }
}
