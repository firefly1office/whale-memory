import { loadAll } from './self-experience.js'
import { readAll as readTombstones } from './tombstones.js'

export const layers = ['working', 'episodic', 'reflective']

// A reflection may cite another event. Admit it only after every cited
// source is visible. Missing sources and cycles cannot establish provenance.
function sourcedRows(rows, allows, retired) {
  const available = rows.filter(row => !retired.has(row.id) && !row.sealed && !row.duplicateOf && allows(row))
  const aliases = new Map()
  for (const row of available) {
    aliases.set(row.id, row.id)
    if (row.formerId && !retired.has(row.formerId)) aliases.set(row.formerId, row.id)
  }
  const ready = []
  const waiting = new Map()
  const children = new Map()
  for (const row of available) {
    const refs = new Set(row.then.refs || [])
    if (!refs.size) ready.push(row.id)
    waiting.set(row.id, refs.size)
    for (const ref of refs) {
      const parent = aliases.get(ref)
      if (!parent) continue
      if (!children.has(parent)) children.set(parent, [])
      children.get(parent).push(row.id)
    }
  }
  for (let i = 0; i < ready.length; i++) for (const child of children.get(ready[i]) || []) {
    const remaining = waiting.get(child) - 1
    waiting.set(child, remaining)
    if (!remaining) ready.push(child)
  }
  const admitted = new Set(ready)
  return available.filter(row => admitted.has(row.id))
}

// Views share an event id and its seal. Keep original field paths for citations.
export function visibleEvents(dir, { asOf = null, backend = 'file', allows = () => true } = {}) {
  const rows = loadAll(dir, { asOf, backend })
  const tombstones = readTombstones(dir)
  if (tombstones.bad) throw Error('unreadable memory tombstone')
  const retired = new Set()
  for (const mark of tombstones.rows) {
    retired.add(mark.id)
    for (const id of mark.ids || []) retired.add(id)
    // After erasure a surviving legacy row may appear to own a once-shared id.
    // Such an id still cannot establish the source of a derived memory.
    if (mark.ambiguousIds !== undefined && !Array.isArray(mark.ambiguousIds)) throw Error('invalid tombstone aliases')
    for (const id of mark.ambiguousIds || []) retired.add(id)
  }
  return sourcedRows(rows, allows, retired).map(row => {
    // loadAll also attaches backlinks and summaries of other events. The
    // recall boundary exports only this event's fields and admitted source ids.
    const { text, scene, thought, quote, feeling, refs } = row.then
    const closed = ['done', 'shelved'].includes(row.unfinishedState?.choice)
    return { id: row.id, at: row.at, day: row.day, kind: row.kind, weight: row.weight,
      then: { text, scene, thought, quote: quote && { text: quote.text, source: quote.source }, feeling, refs,
        unfinished: closed ? '' : row.then.unfinished },
      later: row.later.map(({ at, day, thought, feeling }) => ({ at, day, thought, feeling })) }
  })
}

export function readLayers(dir, options = {}) {
  const { layer = 'all' } = options
  if (layer !== 'all' && !layers.includes(layer)) throw Error('unknown memory layer')
  const entries = []
  for (const row of visibleEvents(dir, options)) {
    const fields = []
    const add = (kind, source, text, at = row.at) => {
      if ((layer === 'all' || layer === kind) && typeof text === 'string' && text.trim()) {
        fields.push({ layer: kind, source, text, at })
      }
    }
    const t = row.then
    add('working', 'then.unfinished', t.unfinished)
    add('episodic', 'then.text', t.text)
    add('episodic', 'then.scene', t.scene)
    add('episodic', 'then.quote.text', t.quote?.text)
    add('episodic', 'then.quote.source', t.quote?.source)
    add('reflective', 'then.thought', t.thought)
    for (const [i, word] of (t.feeling || []).entries()) add('reflective', 'then.feeling[' + i + ']', word)
    for (const [i, note] of row.later.entries()) {
      add('reflective', 'later[' + i + '].thought', note.thought, note.at)
      for (const [j, word] of (note.feeling || []).entries()) add('reflective', 'later[' + i + '].feeling[' + j + ']', word, note.at)
    }
    if (fields.length) entries.push({ id: row.id, sourceIds: row.then.refs || [], fields })
  }
  return entries
}
