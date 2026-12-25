# Start from an empty folder: build an AI that remembers yesterday

> English (this page) · [中文](../tutorial.md)

By the end you will have a small chat program on your own computer. It writes down what you tell it. Close it, open it again tomorrow, and it still remembers. If you change your mind, you add a line under the old one, and yesterday's words stay as they were.

All you need is a computer. There is nothing to sign up for and nothing to pay, and being new to programming is fine. **Only step 1 needs the internet.** After that you can finish with the network off, and nothing you say leaves your computer. (The one exception is step 6, if you choose an online model. It says so there.)

The commands to type are in the grey boxes. Type one line at a time and press Enter after each. Copy and paste works too: paste with Ctrl+V on Windows, Command+V on macOS, Ctrl+Shift+V on Linux.

## 0. Check that Node is installed

Node runs the program. It is free. First open a terminal, the window where you type commands:

- **Windows**: press the Windows key, type `powershell`, press Enter. The line should start with `PS`.
- **macOS**: press Command+Space, type `terminal`, press Enter.
- **Linux**: find Terminal in your list of apps.

Type this:

```sh
node -v
```

**You should see** `v20` or a higher number, such as `v24.21.0`.

**If it goes wrong**

- It cannot find `node`: it is not installed yet. Download the version marked LTS from [nodejs.org](https://nodejs.org/), install it, close the terminal and open a new one.
- The number is below 20: that is too old. Install a new one the same way.

## 1. Make a folder and install the memory library

The memory library is a ready-made package that writes things down and finds them again. Its name is `whale-memory-core`. You download it with `npm`, a tool that came with Node.

**Windows**

```powershell
mkdir my-ai
cd my-ai
npm.cmd install --prefix . whale-memory-core
```

**macOS, Linux**

```sh
mkdir my-ai
cd my-ai
npm install --prefix . whale-memory-core
```

The first two lines make a folder called `my-ai` and go into it. In the third, `--prefix .` means "install it in this folder". Do not leave out the dot.

**You should see** a line near the end that says `added 1 package`. The folder now has `node_modules`, `package.json` and `package-lock.json` in it.

**If it goes wrong**

- Windows says that running scripts is disabled on this system: you typed `npm`. Type `npm.cmd`.
- It takes a long time and the error has `ETIMEDOUT`, `ECONNRESET` or `ENOTFOUND` in it: the network did not get through. Try another network and type the third line again.
- The error has `EACCES` or `EPERM` in it: you may not write files in this place. Type `cd ~` to go to your own folder, then start again from the first line.
- Keep the `-core` at the end of the name. The package without it belongs to someone else.

That is the install done. Nothing from here on needs the internet. If you want to test that, turn it off now.

## 2. Put the program in

Make a new file called `my-ai.mjs`.

**Windows** (when it asks whether to create a new file, choose Yes)

```powershell
notepad my-ai.mjs
```

**macOS, Linux** (keep the `-w`, or some computers will break up the long lines)

```sh
nano -w my-ai.mjs
```

Copy this whole box into it. On the web page there is a copy button in the top right corner of the box.

```js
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
```

Save it and close it. In Notepad, press Ctrl+S and close the window. In `nano`, press Ctrl+O, then Enter, then Ctrl+X.

You do not have to understand all of it. When you want to change something, look at the first two parts: "Who it is" is its name and character, and "The model" is what it thinks with.

Now open it:

```sh
node my-ai.mjs
```

**You should see**

```text
Lamp is here. Lines of yours written down: 0. Model: the pretend one, offline
Type to talk; end questions with a question mark. /later and a sentence: add what you think today to what it just remembered. /all: see everything. /quit: leave.
You: 
```

The model is the part that thinks and talks. Here you start with a **pretend model**. It cannot think; it only reads out the memory it finds. The good thing is that there is nothing to download, so you can see how the memory works first. You put in a real one in step 6.

**If it goes wrong**

- `Cannot find module`, followed by `my-ai.mjs`: the terminal is not in that folder, or the file has another name. Type `ls` to see what is there. If there is no `my-ai.mjs`, go back with `cd ~/my-ai`. If you see `my-ai.mjs.txt`, type `mv my-ai.mjs.txt my-ai.mjs`.
- `SyntaxError`: part of the code is missing. Empty the file and copy the box again.
- "The memory library is missing or incomplete": step 1 did not finish, or `my-ai.mjs` is not next to `node_modules`.

## 3. Day one: tell it something

Type after `You: ` and press Enter. Below, the lines that start with `You:` are what you type, and the `Lamp:` line is its answer.

```text
You: I found a blue stone on the beach today and put it on the windowsill.
Lamp: Got it. I wrote that down.
You: /quit
```

`/quit` closes the program (Ctrl+C works too). What you said is already on your disk, in the new `data` folder inside `my-ai`.

While the line starts with `You:`, everything you type is said to it. To type other commands, `/quit` first.

## 4. Day two: open it again, and it still remembers

It is more fun if you wait until tomorrow, but you can also go straight on. If you closed the terminal, open it again and type `cd ~/my-ai` first to go back to the folder.

```sh
node my-ai.mjs
```

Ask about yesterday:

```text
You: What colour was that stone?
Lamp: I remember. On 2026-12-24 20:30 you said: "I found a blue stone on the beach today and put it on the windowsill."
```

Today you see it differently. Type `/later`, a space, and what you think now:

```text
You: /later Now I think it may be a piece of sea glass.
(Added under "I found a blue stone on the beach today and put it on the windowsill." Your first words have not changed.)
```

Then type `/all` to see everything it wrote down:

```text
You: /all
2026-12-24 20:30  You said: I found a blue stone on the beach today and put it on the windowsill.
    Its answer then: Got it. I wrote that down.
    Later: Now I think it may be a piece of sea glass. (2026-12-25 09:10)
2026-12-25 09:09  You said: What colour was that stone?
    Its answer then: I remember. On 2026-12-24 20:30 you said: "I found a blue stone on the beach today and put it on the windowsill."
```

(You will see your own dates.) Yesterday's words have not changed, and today's thought comes after them. You keep both: what you thought then, and what you thought later.

Type `/quit` when you are done.

**If it goes wrong**

- You ask, and it only says "Got it. I wrote that down.": end the sentence with a question mark. That is how the pretend model tells asking from telling.
- It says "I found nothing that matches": it searches by words. Use a word from what you said at the time, such as "stone".

## 5. Move it: another folder, or another computer

In the old folder, pack the memory. You could also copy the `data` folder by hand, but then nobody tells you if a file is missing. A package is checked file by file when you put it back.

```sh
node my-ai.mjs backup --out ../moving
```

**You should see** `"ok": true` on the second line. The third line, `"dir"`, says where the package is. **Copy everything between the quotes** after `"dir"`; you need it in a moment. Select it with the mouse, then press Ctrl+C on Windows, Command+C on macOS or Ctrl+Shift+C on Linux. (On Windows the backslashes in it are doubled. Copy them as they are.)

Now make another empty folder and copy the program into it. Leave `data` behind.

**Windows**

```powershell
mkdir ..\my-ai-2
Copy-Item my-ai.mjs, package.json, node_modules ..\my-ai-2 -Recurse
cd ..\my-ai-2
```

**macOS, Linux**

```sh
mkdir ../my-ai-2
cp -R my-ai.mjs package.json node_modules ../my-ai-2
cd ../my-ai-2
```

Put the memory back in. Between the quotes, paste what you copied:

```sh
node my-ai.mjs import --from "what you just copied"
```

**You should see** `"ok": true`.

Check it: open the program with `node my-ai.mjs` and type `/all`. If the first words and the later thought are both there, the move worked. Type `/quit`. From now on, talk to it in the new folder, and keep the old one for a few days before you delete it.

Another computer works the same way. Install Node there, carry `my-ai.mjs`, `package.json`, `node_modules` and the package in `moving` over on a USB stick, then `import`, with the place of the package on that computer between the quotes. Nothing has to be downloaded again.

**If it goes wrong**

- `File missing from export` or `Checksum mismatch`: the package was only partly copied. Nothing was written to the new folder. Copy the package again and repeat the `import`.
- `Not a whale-memory export directory`: the path is wrong. It has to go all the way to the folder whose name starts with `memory-backup-`.
- `Target already has data`: this folder already has a memory in it. Use an empty one.
- "The memory library is missing or incomplete": `node_modules` was only partly copied. Delete the new folder and copy again.

## 6. Put in a real model

Many models understand the same way of asking, called an OpenAI-compatible interface. If yours does, you connect it with three environment variables. These are settings you type in the terminal first; the program looks at them when it opens.

| Name | What to put in |
|---|---|
| `MY_AI_URL` | The address of the model, up to and including `/v1` |
| `MY_AI_MODEL` | The name of the model |
| `MY_AI_KEY` | The API key. Leave it out if the model runs on your own computer |

Take [Ollama](https://ollama.com/) as an example. It is free and runs models on your own computer. Install it, then type `ollama pull qwen3:4b` to download a model. (This needs the internet and takes a few GB. If your computer has only 8 GB of memory, do not pick a bigger one.) Once it is downloaded, it works offline too.

**Windows**

```powershell
$env:MY_AI_URL = "http://localhost:11434/v1"
$env:MY_AI_MODEL = "qwen3:4b"
node my-ai.mjs
```

**macOS, Linux**

```sh
export MY_AI_URL="http://localhost:11434/v1"
export MY_AI_MODEL="qwen3:4b"
node my-ai.mjs
```

**You should see** `qwen3:4b, at http://localhost:11434/v1` at the end of the first line, where it used to say "the pretend one, offline". The lines written down are the same as before: you changed the model, not the memory. The first answer is slow, because the model has to be loaded first.

A real model puts things in its own words, and it can be wrong. When you are not sure, type `/all`: what follows `You said:` is exactly what you typed.

**If it goes wrong**

- The first line still says "the pretend one": `MY_AI_URL` is misspelled, or you typed it in another window. These settings only work in the window you typed them in, and they are gone when you close it.
- `ECONNREFUSED`: nothing is listening at that address. Ollama is not running. Start it and say the line again.
- `404`: the `/v1` is missing from the address, or the name of the model is wrong. `ollama list` shows the ones you have.
- `401`: the key is wrong.
- The line that failed was not written down. Say it again once things work.
- To go back to the pretend model, close this window, open a new one and go back to this folder.

**Before you use an online model, know this**: every time you say something, that line, the memories it found and the latest part of your conversation are sent to that address. If you do not want that, use a model on your own computer.

If the model needs a key, add one more line like the ones above: `$env:MY_AI_KEY = "your key"` on Windows, `export MY_AI_KEY="your key"` on macOS and Linux. Do not write the key into `my-ai.mjs`: if you give the program to someone later, the key goes with it.

### If the interface is different, replace the whole function

Only one function in `my-ai.mjs` touches the model: `think`. It gets a list of messages and gives back one reply. Your model can be anything, written in any language, as long as it can do that. If it is a Python program, there is a ready-made version in the [example's README](../../examples/my-own-ai/README.md#english).

Try it, to see what it is given. First keep a copy of the original:

```sh
cp my-ai.mjs my-ai-old.mjs
```

Open `my-ai.mjs` as in step 2. Delete everything from the line `async function think` down to the first `}` below it that has no space in front, and put this in its place (in `nano`, Ctrl+K deletes a line):

```js
async function think(messages) {
  const memories = messages[0].content // the first one: its character, and the memories it found
  const line = messages.at(-1).content // the last one: the line you just typed
  return `You said "${line}". These are the memories I was given: ${memories}`
}
```

Save it, type `node my-ai.mjs` and ask about the stone. The model is gone, and the blue stone is still there. To go back to the original, type `cp my-ai-old.mjs my-ai.mjs`.

## 7. When the network is off, or this project is gone

Turn off the network and chat again as in steps 3 and 4. It still remembers. Step 5 needs no network either; if you do it again, give the new folder a name you have not used, such as `my-ai-3`. Everything it needs is in this one folder, and it does not go online to look for anything else.

So make a copy of the whole folder, keep it somewhere else, and open the copy once to look at `/all`. Keep the Node installer as well, for the day you change computers. If one day nobody looks after this project any more and the download sites are gone, you can still open it and pick up where you left off yesterday.

**What you can take with you**

- **The memory**: the `data` folder. It is plain text, one event per line, and any text editor opens it. Your words are in `data/plugin-data/biomimetic-memory/self-experience.jsonl`.
- **The program**: `my-ai.mjs`. Change it any way you like.
- **The memory library**: the `node_modules` folder. It is plain text as well and works on Windows, macOS and Linux. It is MIT licensed: you may keep it, change it and put it in your own things.
- **A book you can simply read**: `node my-ai.mjs book --out my-book.md --title "What Lamp wrote down" --lang en` puts the whole memory into one document that needs no program at all.

**What you cannot take or do yet**

- A real model is not in this folder. On another computer you install and download it separately.
- If you chat on two computers, the two memories cannot be merged afterwards.
- Chats from other apps cannot be brought in directly.
- The files are not encrypted, and neither are the packages. Anyone who gets them can read them. If you give the program to someone, do not give them `data`.
- It searches by words. If you said "stone" then and ask about "that little treasure" now, it may not find it.

## Where to go next

After `node my-ai.mjs` you can type the commands that come with the memory library. `<id>` is the number of an event; the first command shows it. When you fill it in, replace the angle brackets too.

| What you want | What to type |
|---|---|
| See the latest events with their numbers | `node my-ai.mjs read --limit 20` |
| Seal an event so it is no longer found (nothing is deleted) | `node my-ai.mjs seal --id <id>` |
| Read a sealed event yourself | `node my-ai.mjs read --id <id> --sealed true` |
| Unseal it, so it can be found again | `node my-ai.mjs unseal --id <id>` |
| Make regular backups (the last 7 are kept) | `node my-ai.mjs backup --out ../backups` |
| See all the commands | `node my-ai.mjs --help` |

Sealing covers that one event only. If other lines mention it, or one of its answers read it out, seal those too. Where the help page says `whale-memory`, type `node my-ai.mjs`.

- The small client and its test: [examples/my-own-ai](../../examples/my-own-ai/README.md)
- You already use an app such as Claude Desktop or Cursor and want to give it a memory: [connect your client](connect.md)
- You want to help with this project: [contributing](../../CONTRIBUTING.md#english)

### If you write programs

To put the memory into your own agent, you do not need this small client. Import the library directly:

```js
import { selfExperience as memory, searchMemory, waking } from 'whale-memory-core'

const root = './xiaozhou'                                   // data root
const dir = './xiaozhou/plugin-data/biomimetic-memory'      // memory directory
const { id } = memory.addExperience(dir, { text: 'Read the lighthouse chapter today', thought: 'Is it cold, living there alone?' })
memory.reviseExperience(dir, { id, thought: 'Now I know: he was afraid the ships could not see the light' })
const found = searchMemory(dir, 'What was in the lighthouse chapter?', { allows: () => true, lang: 'en' }) // give found.text to the model as it is
const morning = waking.buildWakingBlock(root, 'local:owner', { lang: 'en' }) // a short block for the first conversation of the day: yesterday's entries, what is unfinished
```

Hold to three rules:

1. **Know whose conversation it is.** Use different session keys for one-to-one conversations and group chats, and decide in `allows` what may be read. The waking block is for one-to-one conversations only.
2. **Give it fewer writing tools in group chats.** Other people may talk it into writing things down.
3. **If nothing is found, it says it does not remember.** Put that in the prompt; do not let the model make things up.

`searchMemory` is still experimental: its name and options may change, so pin the version of the package.

Next: [pitfalls](pitfalls.md), [limits](limits.md), and the [integration guide](../integrate-zh.md) (Chinese). The command line is covered in [adapters/README.md](../../adapters/README.md) (Chinese).
