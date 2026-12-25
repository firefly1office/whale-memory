// An AI that remembers yesterday, in one file. MIT licensed: take it, change it, put it in your own project.
// Tutorial, starting from an empty folder: https://github.com/firefly1office/whale-memory/blob/main/docs/en/tutorial.md
import { createRequire } from 'node:module'
import path from 'node:path'
import readline from 'node:readline'
import { fileURLToPath, pathToFileURL } from 'node:url'

// 1. Who it is. Put in your own name and character.
const NAME = 'Lamp'
const PERSONA = 'You are Lamp. You live in a lighthouse by the sea and collect stones. You talk in short, friendly sentences.'

// 2. The model. Only think touches it: a list of messages goes in, one reply comes out. Rewrite it to use something else.
const { MY_AI_URL, MY_AI_MODEL, MY_AI_KEY } = process.env
const MODEL = MY_AI_URL ? `${MY_AI_MODEL || 'MY_AI_MODEL is not set'}, at ${MY_AI_URL}` : 'the pretend one, offline'

async function think(messages, best) {
  if (!MY_AI_URL) return fakeModel(messages, best)
  const res = await fetch(MY_AI_URL.replace(/\/+$/, '') + '/chat/completions', {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(MY_AI_KEY && { authorization: 'Bearer ' + MY_AI_KEY }) },
    body: JSON.stringify({ model: MY_AI_MODEL, messages })
  })
  const body = await res.text()
  if (!res.ok) throw new Error(res.status + ' ' + body.slice(0, 200))
  return JSON.parse(body).choices[0].message.content.replace(/<think>[^]*?<\/think>/, '').trim()
}

// The pretend model cannot think. Ask (end with a question mark) and it reads out best, the memory it found. Tell it something and it says so.
function fakeModel(messages, best) {
  if (!isQuestion(messages.at(-1).content)) return 'Got it. I wrote that down.'
  if (best) return `I remember. On ${when(best.at)} you said: "${best.then.text}"` + best.later.map((note) => ` Later I thought: "${note.thought}"`).join('')
  const last = events().filter((event) => !isQuestion(event.then.text)).at(-1)
  return last ? `I found nothing that matches. The last thing you told me, on ${when(last.at)}, was: "${last.then.text}"` : 'I have nothing written down about that.'
}

// 3. The memory. It lives in the data folder next to this file, as text you can open.
const stop = (why) => { console.error(why); process.exit(1) }
if (parseInt(process.versions.node) < 20) stop(`Your Node is ${process.version}. That is too old; this needs 20 or newer. Install the LTS version from nodejs.org, then open a new window.`)
const { selfExperience: memory, searchMemory } = await import('whale-memory-core')
  .catch((e) => stop('The memory library is missing or incomplete. In this folder, run npm install --prefix . whale-memory-core (on Windows, npm.cmd instead of npm)\n' + e.message))

const DATA = process.env.WHALE_DATA_DIR || path.join(path.dirname(fileURLToPath(import.meta.url)), 'data')
const MEMORY = path.join(DATA, 'plugin-data', 'biomimetic-memory')
const events = () => { // everything written down, oldest first
  try { return memory.loadAll(MEMORY) } catch (e) { stop('The memory cannot be read. Most likely a copy stopped halfway. Go back to the old folder and move it again.\n' + e.message) }
}
const isQuestion = (text) => /[?？吗]$/.test(text)
const when = (time) => new Date(time).toLocaleString('sv-SE').slice(0, 16) // 2026-12-24 20:30
const now = () => new Date().toLocaleString('sv-SE', { timeZoneName: 'longOffset' }) // with the time zone: 2026-12-24T20:30:00+08:00
  .replace(' GMT', '').replace(' ', 'T').replace('−', '-')
const turns = [] // the conversation since you opened it
let recalled // what it just remembered; /later adds to this one

async function answer(line) {
  // Look the line up by its words; allows says what may be read. Things you said and questions you asked are looked up separately, so repeated questions never push the facts out.
  const look = (question, limit) => searchMemory(MEMORY, line.slice(0, 500),
    { allows: (row) => Boolean(row.state?.question) === question, limit, maxChars: 2000, lang: 'en' })
  const told = look(false, 5)
  const asked = look(true, 2)
  const found = [told, asked].filter((part) => part.items.length).map((part) => part.text).join('\n\n') || told.text
  const [top] = told.items.toSorted((a, b) => a.rank - b.rank)
  const best = top && memory.currentView(MEMORY, top.records[0].id) // the closest match: then is what was said, later is what came after
  const recent = events().slice(-8).map((event) => `${when(event.at)} The user said: ${event.then.text}`).join('\n') || '(nothing yet)'
  const reply = await think([
    { role: 'system', content: `${PERSONA}\nIt is now ${when(Date.now())}. Below is your memory. Use what helps. If something is not there, say you do not remember; do not make it up.\n\n${found}\n\nThe last few lines:\n${recent}` },
    ...turns.slice(-16),
    { role: 'user', content: line }
  ], best)
  if (!reply) throw new Error('the model sent back nothing')
  memory.addExperience(MEMORY, { text: line, thought: reply.slice(0, 1000), state: { speaker: 'user', at: now(), question: isQuestion(line) } })
  turns.push({ role: 'user', content: line }, { role: 'assistant', content: reply })
  if (best) recalled = best
  return reply
}

function addLater(thought) {
  if (!recalled) return '(Ask me about something old first. Once I remember it, add what you think today.)'
  if (!thought) return '(Leave a space after /later, then write what you think today.)'
  const { ok, error } = memory.reviseExperience(MEMORY, { id: recalled.id, thought })
  return ok ? `(Added under "${recalled.then.text}" Your first words have not changed.)` : `(Not added: ${error})`
}

const showAll = () => events().flatMap((event) => [
  `${when(event.at)}  You said: ${event.then.text}`,
  `    Its answer then: ${event.then.thought}`,
  ...event.later.map((note) => `    Later: ${note.thought} (${when(note.at)})`)
]).join('\n') || '(Nothing written down yet.)'

async function chat() {
  const HELP = 'Type to talk; end questions with a question mark. /later and a sentence: add what you think today to what it just remembered. /all: see everything. /quit: leave.'
  console.log(`${NAME} is here. Lines of yours written down: ${events().length}. Model: ${MODEL}\n${HELP}`)
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout, prompt: 'You: ' })
  rl.prompt()
  for await (const typed of rl) {
    const line = typed.trim().replace(/^[、／]/, '/') // Chinese keyboards may turn / into 、
    if (line === '/quit') break
    try {
      if (line.startsWith('/later')) console.log(addLater(line.slice(6).trim()))
      else if (line === '/all') console.log(showAll())
      else if (line.startsWith('/')) console.log(HELP)
      else if (line) {
        process.stdout.write(NAME + ': ')
        console.log(await answer(line))
      }
    } catch (e) {
      console.log(`(Something went wrong, so that line was not written down: ${e.cause?.code || e.cause?.message || e.message})`)
      if (MY_AI_URL) console.log(`(Model: ${MODEL}. Check three things. Is the model program running? Does the address start with http and end with /v1? Is the name right?)`)
    }
    if (!rl.closed) rl.prompt()
  }
  rl.close()
}

// Any extra words, such as backup or import, go to the commands that come with the memory library.
if (process.argv.length > 2) {
  process.env.WHALE_DATA_DIR = DATA
  const library = pathToFileURL(createRequire(import.meta.url).resolve('whale-memory-core'))
  await (await import(new URL('bin/whale-memory.mjs', library))).main(process.argv.slice(2))
} else await chat()
