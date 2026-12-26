// A chat program that remembers yesterday, in one file. MIT licensed: take it, change it, put it in your own project.
// Tutorial, starting from an empty folder: https://github.com/firefly1office/then-later/blob/main/docs/en/tutorial.md
import { readdirSync, statSync } from 'node:fs'
import http from 'node:http'
import https from 'node:https'
import { createRequire } from 'node:module'
import path from 'node:path'
import readline from 'node:readline'
import { fileURLToPath, pathToFileURL } from 'node:url'

// 1. Who it is. Put in your own name and character; the old memories stay.
const NAME = 'Lamp'
const PERSONA = 'You are Lamp. You live in a lighthouse by the sea and collect stones. You talk in short, friendly sentences.'

// 2. The model. Only think touches it: a list of messages goes in, one reply comes out. Rewrite it to use something else.
const { MY_AI_URL, MY_AI_MODEL, MY_AI_KEY } = process.env
const MODEL = MY_AI_URL ? `${MY_AI_MODEL || 'MY_AI_MODEL is not set'}, at ${MY_AI_URL}` : 'the pretend one, offline'

async function think(messages, best) {
  if (!MY_AI_URL) return fakeModel(messages, best)
  const url = MY_AI_URL.replace(/\/+$/, '') + '/chat/completions'
  const headers = { 'content-type': 'application/json', ...(MY_AI_KEY && { authorization: 'Bearer ' + MY_AI_KEY }) }
  // Not fetch: it gives up after five minutes, and a slow computer may need longer for its first reply
  const res = await new Promise((resolve, reject) => (url.startsWith('https') ? https : http)
    .request(url, { method: 'POST', headers }, resolve).on('error', reject).end(JSON.stringify({ model: MY_AI_MODEL, messages })))
  let body = ''
  for await (const part of res.setEncoding('utf8')) body += part
  if (res.statusCode !== 200) throw new Error(res.statusCode + ' ' + body.slice(0, 200))
  return JSON.parse(body).choices[0].message.content.replace(/<think>[^]*?<\/think>/, '').trim()
}

// The pretend model cannot think. When you ask, it reads out best, the memory it found. When you tell it something, it says it wrote that down.
function fakeModel(messages, best) {
  const kind = kindOf(messages.at(-1).content)
  if (kind === 'told') return 'Got it. I wrote that down.'
  const noted = kind === 'maybe' ? ' (I wrote this line down too.)' : ''
  if (best) return (kindOf(best.then.text) === 'told' ? 'I remember. ' : 'This is all I found. ') + `On ${when(best.at)} you said: "${best.then.text}"` + best.later.map((note) => ` Later you added: "${note.thought}"`).join('') + noted
  const last = events().findLast((event) => kindOf(event.then.text) === 'told')
  return (last ? `I found nothing that matches. The last thing you told me, on ${when(last.at)}, was: "${last.then.text}"` : 'I have nothing written down about that yet.') + noted
}

// Are you telling it something (told), asking (asked), or probably asking (maybe)? A wrong guess does no harm: all three are written down and can be found.
const kindOf = (line) => /[?？][.!~…]*$/.test(line) ? 'asked'
  : /^(who|whose|what|when|where|which|why|how|is|are|am|was|were|do|does|did|can|could|will|would|should|have|has|had|tell me|remind me)('?s|n'?t)?\b/i.test(line) ? 'maybe' : 'told'

// 3. The memory. It lives in the data folder next to this file, as text you can open.
const stop = (why) => { console.error(why); process.exit(1) }
if (parseInt(process.versions.node) < 20) stop(`Your Node is ${process.version}. That is too old; this needs 20 or newer. Install the LTS version from nodejs.org, then open a new window.`)
const folder = path.dirname(fileURLToPath(import.meta.url))
const { selfExperience: memory, searchMemory } = await import('whale-memory-core')
  .catch((e) => {
    const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm'
    let archive
    try {
      archive = readdirSync(folder, { withFileTypes: true })
        .find((file) => file.isFile() && /^then-later-\d+\.\d+\.\d+(?:-[\w.-]+)?\.tgz$/.test(file.name))
    } catch {} // Keep the online instructions if the folder cannot be read.
    const legacy = archive?.name.replace('then-later-', 'whale-memory-core-')
    const offline = legacy && statSync(path.join(folder, legacy), { throwIfNoEntry: false })?.isFile() ? `To install offline, run\n${npm} install --offline --prefix . .${path.sep}${archive.name} .${path.sep}${legacy}\n` : ''
    stop(`The memory library is missing or incomplete. Open this folder\n${folder}\n${offline}To install online, run\n${npm} install --prefix . whale-memory-core\n${e.message}`)
  })

const { THEN_LATER_DATA_DIR: newDir, WHALE_DATA_DIR: oldDir } = process.env // Only to keep it somewhere else. The second is the old name; it still works
if (newDir && oldDir && path.resolve(newDir) !== path.resolve(oldDir)) stop('THEN_LATER_DATA_DIR and the old WHALE_DATA_DIR point to different folders. Remove one of them, then open this again.')
const DATA = newDir || oldDir || path.join(folder, 'data')
const MEMORY = path.join(DATA, 'plugin-data', 'biomimetic-memory')
const UNREADABLE = `The memory cannot be read. First copy the whole data folder to keep it.
If the power just went out, the last line was probably only half written: open self-experience.jsonl (in data/plugin-data/biomimetic-memory) in a text editor and look at the last line. If it does not end with }, delete that half line, save, and open the program again. If that is not enough, look at seal-events.jsonl in the same way.
Otherwise rename the data folder and import your latest backup (step 5 of the tutorial).
`
const events = (all) => { // every line written down, oldest first. Hidden ones are left out; all brings them in too
  try { return memory.loadAll(MEMORY, all && { includeSealed: true, reason: 'put back' }) } catch (e) { stop(UNREADABLE + e.message) }
}
const when = (time) => new Date(time).toLocaleString('sv-SE').slice(0, 16) // 2026-12-24 20:30
const now = () => new Date().toLocaleString('sv-SE', { timeZoneName: 'longOffset' }) // with the time zone: 2026-12-24T20:30:00+08:00
  .replace(' GMT', '').replace(' ', 'T').replace('−', '-')
const opened = new Date().toISOString() // when you opened it this time
let recalled // what it just remembered; /later adds to this one

async function answer(line) {
  // Look the line up by its words; allows says what may be read. The three kinds are looked up separately, so asking the same thing many times never pushes out what you told it.
  const look = (kind, limit) => searchMemory(MEMORY, line.slice(0, 500),
    { allows: (row) => (row.state?.kind ?? 'told') === kind, limit, maxChars: 2000, lang: 'en' })
  const [told, maybe, asked] = [look('told', 5), look('maybe', 2), look('asked', 2)]
  const found = [told, maybe, asked].filter((part) => part.items.length).map((part) => part.text).join('\n\n') || told.text
  const [top] = (told.items.length ? told : maybe).items.toSorted((a, b) => a.rank - b.rank)
  const best = top && memory.currentView(MEMORY, top.records[0].id) // the closest match: then is what you said, later is what you added
  const before = events().filter((event) => event.at < opened).slice(-8) // the last lines of the previous chat
    .map((event) => `${when(event.at)} The user said: ${event.then.text}`).join('\n') || '(none)'
  const today = events().filter((event) => event.at >= opened).slice(-8) // since you opened it
  const reply = await think([
    { role: 'system', content: `${PERSONA}\nIt is now ${when(Date.now())}. Below is your memory. Use what helps. If something is not there, say you do not remember; do not make it up. "Later ... thought" is what the user added afterwards.\n\n${found}\n\nThe last lines of the previous chat:\n${before}` },
    ...today.flatMap((event) => [{ role: 'user', content: event.then.text }, { role: 'assistant', content: event.then.thought }]),
    { role: 'user', content: line }
  ], best)
  if (!reply) throw new Error('the model sent back nothing')
  memory.addExperience(MEMORY, { text: line, thought: reply.slice(0, 1000), state: { speaker: 'user', at: now(), kind: kindOf(line) } })
  if (best) recalled = best
  return reply
}

function addLater(thought) {
  if (!recalled) return '(Ask me about something old first. Once I remember it, you can add what you think today.)'
  if (!thought) return '(After /later, write what you think today.)'
  const { ok, error } = memory.reviseExperience(MEMORY, { id: recalled.id, thought })
  return ok ? `(Added. Your first words have not changed: "${recalled.then.text}")` : `(Not added: ${error})`
}

const showAll = () => events().flatMap((event) => [
  `${when(event.at)}  You said: ${event.then.text}`,
  `    Its answer then: ${event.then.thought}`,
  ...event.later.map((note) => `    Later you added: ${note.thought} (${when(note.at)})`)
]).join('\n') || '(Nothing written down yet.)'

// Hide one line at a time. Without a keyword, hide the last line. Search your words first (exact matches win), then replies and later thoughts.
function putAway(words) {
  const latest = events().reverse()
  const event = /^(it|this|that)?$/i.test(words) ? latest[0]
    : latest.find(({ then }) => then.text === words) || latest.find(({ then }) => then.text.includes(words))
    || latest.find(({ then, later }) => [then.thought, ...later.map((note) => note.thought)].join('\n').includes(words))
  if (!event) return '(No line like that.)'
  const { ok, error } = memory.setSealed(MEMORY, { id: event.id })
  if (recalled?.id === event.id) recalled = null
  return ok ? `(I hid only this line: "${event.then.text}"
Type /unhide to bring it back.
Earlier replies that repeated it are still there. They may still be sent to the model.
Try /hide keyword with a word from that line, like /hide stone. Each try hides one match. Repeat until you see "No line like that.")` : `(Not hidden: ${error})`
}

function putBack() {
  const [event] = events('all').filter((event) => event.sealed).sort((a, b) => a.sealed.at < b.sealed.at ? 1 : -1) // the last one hidden
  if (!event) return '(Nothing is hidden right now.)'
  const { ok, error } = memory.setSealed(MEMORY, { id: event.id, sealed: false })
  return ok ? `(Back again: "${event.then.text}")` : `(Not brought back: ${error})`
}

const COMMANDS = { '/hide': putAway, '/unhide': putBack, '/later': addLater, '/all': showAll }

async function chat() {
  const HELP = `Type to talk. End questions with a question mark. Commands start with a slash:
  /hide    take back the line you just typed (/unhide returns it)
  /later   then a sentence: what you think today about the thing it just remembered
  /all     see everything written down
  /quit    leave`
  console.log(`${NAME} is here. Lines of yours written down: ${events().length}. Model: ${MODEL}\n${HELP}`)
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout, prompt: 'You: ' })
  rl.prompt()
  for await (const typed of rl) {
    const line = typed.trim().replace(/^[、／]/, '/') // Chinese keyboards may turn / into 、
    const command = Object.keys(COMMANDS).find((name) => line.startsWith(name))
    if (line.startsWith('/quit')) break
    try {
      if (command) console.log(COMMANDS[command](line.slice(command.length).trim()))
      else if (line.startsWith('/')) console.log(HELP)
      else if (line.length > memory.LIMITS.text) console.log(`(Too long, so this line was not written down: it has ${line.length} characters, and ${memory.LIMITS.text} is the most at one time. Say it in parts.)`) // checked first, so nobody waits for the model in vain
      else if (line) {
        process.stdout.write(NAME + ': ')
        const dots = setInterval(() => process.stdout.write('.'), 5000) // when the model is slow, this shows it is still thinking
        try { console.log(await answer(line)) } finally { clearInterval(dots) }
      }
    } catch (e) {
      const why = String(e.cause?.code || e.message || e.code)
      console.log(`(Something went wrong, so that line was not written down: ${MY_AI_KEY ? why.replaceAll(MY_AI_KEY, '***') : why})`) // some services repeat the key; keep it off the screen
      if (MY_AI_URL) console.log(`(Model: ${MODEL}. Check three things. Is the model program running? Is the address right? It starts with http and usually ends with /v1. Is the name right?)`)
    }
    if (!rl.closed) rl.prompt()
  }
  rl.close()
}

// Any extra words, such as backup or import, go to the commands that come with the memory library.
if (process.argv.length > 2) {
  process.env.THEN_LATER_DATA_DIR = DATA
  const library = pathToFileURL(createRequire(import.meta.url).resolve('whale-memory-core'))
  await (await import(new URL('bin/whale-memory.mjs', library))).main(process.argv.slice(2))
} else await chat()
