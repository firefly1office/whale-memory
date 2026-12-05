// 通往记忆的桥：心在这一侧想，经历写在记忆那一侧（whale-memory 内核）。
//
// 心不另存一份经历。她在自己的一拍里决定「写下来」，写进的是同一本自传（then 不可改、later 只追加）；
// 她想起旧事，用的是同一个召回（封存的不会被想起）。心只借四个动作，别的不碰。
import * as exp from '../../core/lib/self-experience.js'
import { rowSha } from './log.js'

const listOrText = (v, fallback) => (Array.isArray(v) || typeof v === 'string' ? v : fallback)
const openUnfinished = (r) => Boolean(r.then && r.then.unfinished) && !(r.unfinishedState && (r.unfinishedState.choice === 'done' || r.unfinishedState.choice === 'shelved'))

/** bridge(记忆目录) → 心用得到的那几个动作。封存的一律不出现在任何一个返回里。 */
export function bridge(memDir) {
  const visible = () => exp.loadAll(memDir).filter((r) => !r.sealed)
  return {
    dir: memDir,
    write({ text, thought = '', feeling = [], unfinished = '', kind = '想事', refs = [] } = {}) {
      // feeling / refs 写成一句话还是写成列表，记忆内核都认；这里原样递过去——不合格由内核照实报错，不在半路无声丢掉
      // （第四次虚构实验里，她把当时的感觉写成了一句话，被这里当成「不是列表」丢了。）
      const row = exp.addExperience(memDir, { text, thought, feeling: listOrText(feeling, []), unfinished, kind, weight: 'normal', refs: Array.isArray(refs) ? refs.join(',') : typeof refs === 'string' ? refs : '' })
      // sha：这一行写进自传时的指纹。心把它记进这一拍的清单，下一拍对得出这一行还在不在、被没被改
      return { id: row.id, day: row.day, sha: rowSha(row) }
    },
    revise({ id, thought, feeling = [] } = {}) {
      return exp.reviseExperience(memDir, { id, thought, feeling: Array.isArray(feeling) ? feeling.join(',') : typeof feeling === 'string' ? feeling : '' })
    },
    recall(query, limit = 2) {
      const q = String(query || '').trim()
      if (!q) return []
      return exp.recall(memDir, q, { limit, mode: 'strict' }).map((r) => ({ id: r.id, day: r.day, text: r.then.text }))
    },
    unfinished(limit = 3) {
      return visible().filter(openUnfinished).slice(-limit).map((r) => ({ id: r.id, day: r.day, text: r.then.unfinished }))
    },
    /** 给「睡着时的整理」用：看得见的经历（id、哪天、正文），不含封存的。 */
    experiences() {
      return visible().map((r) => ({ id: r.id, day: r.day, text: r.then.text }))
    }
  }
}
