# From an empty folder: a chat program that remembers yesterday

> English (this page) · [中文](../tutorial.md)

By the end you will have a small chat program on your computer. It writes down what you tell it. Close it, open it tomorrow, and it still remembers. If you change your mind, you add a new thought under the old one, and yesterday's words stay as they were.

You don't need an account or any programming experience. It's free. Once Node is installed, only step 1 needs the internet. (Step 6, a real model, is optional. It needs one more download.)

**To install and use it offline later, save three things while you're online.** If you only want to try it, skip this part and come back when you need it.

1. **The memory library package.** Once you have Node (see step 0), type `npm pack then-later` in the terminal. On Windows, type `npm.cmd pack then-later`. Keep the new `then-later-<version>.tgz` file in the current folder. It includes this tutorial.
2. **The Node installer.** Keep a copy for your computer so you can reinstall Node offline.
3. **The model files and the program that runs them.** For a real model, download both in step 6 and keep them together. Skip this item if you use the built-in pretend model.

Grey boxes hold **commands to type**. Type one line at a time and press Enter after each. You can also copy and paste them: Ctrl+V on Windows, Command+V on macOS, Ctrl+Shift+V on Linux.

> Text with a bar on its left is **what the screen will show**, even if it is in a grey box. Compare it with yours; don't type it. The only part you type there is what comes after `You:`.

## 0. Check that you have Node

Node runs the program. It is free. First open a terminal, the window where you type commands:

- **Windows**: press the Windows key, type `powershell`, press Enter. The line should start with `PS`.
- **macOS**: press Command+Space, type `terminal`, press Return (the Enter key on a Mac).
- **Linux**: look for "Terminal" in your list of applications.

Type this:

```sh
node -v
```

> **You should see** `v20` or a higher number, such as `v24.21.0`.

**If something is wrong**

- It says `node` cannot be found: it is not installed yet. Open [the Node download page](https://nodejs.org/en/download) and click the button that says "Installer". Its name ends in `.msi` on Windows and in `.pkg` on macOS. Double-click the downloaded file and follow the steps. Ignore the box of commands on that page, unless you are on Linux: there, type those. Then close the terminal and open a new one.
- The number is lower than 20: that is too old. Download and install the new one the same way.

## 1. Make a folder and install the memory library

The memory library is a ready-made set of programs that writes things down and finds them again. You download it with `npm`, a tool that was installed together with Node.

Make the folder and go into it. Type these three lines on Windows, macOS or Linux.

```sh
cd ~
mkdir my-ai
cd my-ai
```

The first line takes you to your home folder. On most keyboards, type `~` with Shift and the key left of 1. The next two lines make the `my-ai` folder and take you into it.

Now download the library. Type just the line for your computer. The dot in the middle means "right here", so don't leave it out.

**Windows**

```powershell
npm.cmd install --prefix . then-later
```

**macOS and Linux**

```sh
npm install --prefix . then-later
```

> **You should see** `added 1 package` in the last few lines.

**Offline, with a package you saved earlier?** Type this line instead of the one above. First copy the `.tgz` file into `my-ai`; leave it packed. Replace `<version>`, including the brackets, with the number in the file name. For `then-later-0.48.0.tgz`, use `0.48.0`.

**Windows**

```powershell
npm.cmd install --offline --prefix . .\then-later-<version>.tgz
```

**macOS and Linux**

```sh
npm install --offline --prefix . ./then-later-<version>.tgz
```

To look at the folder, type `explorer .` on Windows, `open .` on macOS or `xdg-open .` on Linux.

**If something is wrong**

- `mkdir` says the folder already exists: you made it before. That's fine; go on with the next line.
- Windows says that running scripts is disabled on this system: you typed `npm`. Type `npm.cmd`.
- If you see `ETIMEDOUT`, `ECONNRESET` or `ENOTFOUND`, you are not connected. Try another network and type the download line again. If you have the package, use the offline line above.

## 2. Copy the program into your folder and open it

The chat program came with the library. Copy it, then start the copy. The first line prints nothing when it works.

```sh
cp node_modules/then-later/examples/my-ai.en.mjs my-ai.mjs
node my-ai.mjs
```

> **You should see**
>
> ```text
> Lamp is here. Lines of yours written down: 0. Model: the pretend one, offline
> Type to talk. End questions with a question mark. Commands start with a slash:
>   /hide    take back the line you just typed (/unhide returns it)
>   /later   then a sentence: what you think today about the thing it just remembered
>   /all     see everything written down
>   /quit    leave
> You:
> ```

The model is the part that thinks and talks, what people usually just call "the AI". You start with a **pretend model**. It can't think; it only reads out the memory it found, which makes it easy to see how the memory works. You put in a real one in step 6.

To see how the program is written, type `/quit` and then `notepad my-ai.mjs` (on macOS, `open -e my-ai.mjs`). It is about 150 lines long. The first block has its name and character. You can change them; the old memories stay.

**If something is wrong**

- If you see `Cannot find path`, `No such file` or `Cannot find module`, type `cd ~/my-ai` and try again. If that fails, reinstall the library as in step 1 and copy the program again.
- If you see `The memory library is missing or incomplete` or accidentally deleted `node_modules`, type `cd ~/my-ai`. Keep `data`. It holds your chats.

Put the package back in `my-ai`. To reinstall offline, replace `<version>`, including the brackets, with the number in the file name.

**Windows**

```powershell
npm.cmd install --offline --prefix . .\then-later-<version>.tgz
```

**macOS and Linux**

```sh
npm install --offline --prefix . ./then-later-<version>.tgz
```

If you don't have the package, download it as in step 1. Then type `node my-ai.mjs` again.

## 3. Day one: tell it something

Type after `You:` and press Enter:

> ```text
> You: I found a blue stone on the beach today and put it on the windowsill.
> Lamp: Got it. I wrote that down.
> You: /quit
> ```

`/quit` closes the program (Ctrl+C works too). What you said is already saved on your disk, in the new `data` folder inside `my-ai`.

As long as the line starts with `You:`, what you type is said to Lamp and written down, except lines that start with a slash. To type commands such as `node` or `cd`, `/quit` first.

**If something is wrong**

- If you made a mistake or typed a command after `You:`, type `/hide`. If you already quit, open the program again and type it there. This hides only the last line. It stays on disk. Type `/unhide` to bring it back.
- Earlier replies that repeated it are still there. They may still be sent to the model. Try `/hide keyword`. Replace `keyword` with a word from that line, like `/hide stone`. Each try hides one match. Repeat until you see `No line like that`.

## 4. Day two: open it again

It is more fun to wait until tomorrow, but you can also go on now. Go back to the folder and open it:

```sh
cd ~/my-ai
node my-ai.mjs
```

**Use a word you used before.** Lamp looks for the same words. Different wording can bring up the wrong memory or none at all. If you wrote "orange cat" and ask about a "kitten", Lamp may miss it. Ask again using "orange cat".

This time, use yesterday's word "stone".

> ```text
> You: What colour was that stone?
> Lamp: I remember. On 2026-12-24 20:30 you said: "I found a blue stone on the beach today and put it on the windowsill."
> ```

Suppose you've changed your mind today. Right after it answers, type `/later`, a space and what you think now. This goes under the thing it has just remembered:

> ```text
> You: /later Now I think it may be a piece of sea glass.
> (Added. Your first words have not changed: "I found a blue stone on the beach today and put it on the windowsill.")
> ```

Then type `/all` to see everything it has written down:

> ```text
> You: /all
> 2026-12-24 20:30  You said: I found a blue stone on the beach today and put it on the windowsill.
>     Its answer then: Got it. I wrote that down.
>     Later you added: Now I think it may be a piece of sea glass. (2026-12-25 09:10)
> 2026-12-25 09:09  You said: What colour was that stone?
>     Its answer then: I remember. On 2026-12-24 20:30 you said: "I found a blue stone on the beach today and put it on the windowsill."
> ```

(The dates will be your own.) Yesterday's words are exactly as you typed them, and today's thought comes after them. When you are done, type `/quit`.

**If something is wrong**

- You asked something, and it only says `Got it. I wrote that down.`: it didn't notice the question. Type `/hide` to put that line away, then ask again with a question mark at the end.
- It reads out an old question of yours as if it were the answer: type `/hide`, a space and the old question between the quotation marks, such as `/hide What colour was that stone?`. Then ask again.
- `/later` went under the wrong thing: it can't be taken back. Add one more `/later` to say so. Then ask about the thing you meant, and add your thought there.
- `The memory cannot be read`: most likely the power went out while the last line was being written. Do what the screen says, and copy the `data` folder before you change anything.
- `I found nothing that matches`: it looks for the same words. Use a word you used back then, such as "stone".
- You told it something, and it answered as if you had asked: the line looked like a question. No harm done; it is written down all the same.

## 5. Make a backup and practise moving

Make a backup of the memory first:

```sh
node my-ai.mjs backup --out ../backups
```

> **You should see** `"ok": true` in the second line.

`..` means "one level up". The backup is in a folder called `backups`, next to `my-ai`. Its name is `memory-backup-` and the date.

Now practise. Pretend this is another computer, and see whether the backup alone brings the memory back. (You can skip this and come back before you change computers.) Make a new folder next to the old one and copy in the program and the library, but not `data`:

```sh
mkdir ../my-ai-2
cp my-ai.mjs ../my-ai-2
cp -r node_modules ../my-ai-2
cd ../my-ai-2
```

Then import the backup, that is, bring it into this folder. Type the line below, but **press the Tab key before you press Enter**. Tab fills in the name of the backup.

```sh
node my-ai.mjs import --from ../backups/
```

> **You should see** `"ok": true` in the second line.

Open the program with `node my-ai.mjs` and type `/all`. If your first words and the later thought are both there, the practice worked.

Type `/quit`, then `cd ~/my-ai` to go back to the first folder, and keep chatting there. You don't need `my-ai-2` any more: type `explorer ..` (on macOS, `open ..`; on Linux, `xdg-open ..`) and delete it in the window that opens. Delete only that one; keep `my-ai` and `backups`.

### When you really change computers

1. On the old computer, make one more backup in the same way.
2. Copy three things to a USB stick: `my-ai.mjs`, the `node_modules` folder, and the folder with the latest date in `backups`.
3. On the new computer, install Node, open a terminal and type the first three lines of step 1. That makes `my-ai` and takes you into it.
4. Type `explorer .` (on macOS, `open .`) and copy the three things into the window that opens.
5. Type `node my-ai.mjs import --from memory-backup-`, press Tab to fill in the rest, then press Enter. When you see `"ok": true`, you have moved. From now on, chat on the new computer.

Apart from Node, nothing has to be downloaded again.

**If something is wrong**

- `File missing from export` or `Checksum mismatch`: the backup was not copied completely. The screen also says `WRITE_FAILED`, but it stopped before writing anything. Copy the backup again, then import it again.
- `Not a then-later export directory`: what comes after `--from` has to end with the full name that starts with `memory-backup-`. If Tab does nothing, type `ls ../backups` (on the new computer, just `ls`) to see the name, then type it yourself.
- `Target already has data`: there is already a memory in this folder. Use an empty one.
- `The memory library is missing or incomplete`: `node_modules` was not copied completely. Copy it again.

## 6. Put in a real model (optional)

What you have already works, so you can stop here.

To make it really talk, install [Ollama](https://ollama.com/) first. It runs a model on your own computer for free, and once the model is downloaded it works offline. The model below is a 2.5 GB download. If your computer has only 8 GB of RAM, don't choose a bigger one. (To see how much RAM you have: on Windows, Settings > System > About; on macOS, "About This Mac" in the Apple menu.)

After installing Ollama, close the terminal, open a new one and download the model (don't type this after `You:`):

```sh
ollama pull qwen3:4b
```

If it stops halfway, type the line again; it continues where it stopped.

When it is done, tell the chat program where the model is and what it is called, then open it:

**Windows**

```powershell
cd ~/my-ai
$env:MY_AI_URL = "http://localhost:11434/v1"
$env:MY_AI_MODEL = "qwen3:4b"
node my-ai.mjs
```

**macOS and Linux**

```sh
cd ~/my-ai
export MY_AI_URL="http://localhost:11434/v1"
export MY_AI_MODEL="qwen3:4b"
node my-ai.mjs
```

> **You should see** `qwen3:4b, at http://localhost:11434/v1` at the end of the first line, where it used to say `the pretend one, offline`. Your lines are all still there.

The first reply is the slowest. Without a separate graphics card it can take several minutes. While it is thinking, another dot appears after `Lamp:` every few seconds. Don't close it yet: if you close it before the answer appears, the line you just typed is not written down, and you will have to say it again.

A real model puts things in its own words, and it can get them wrong. When in doubt, type `/all`: after `You said:` are your own words, exactly as you typed them.

The two settings in the middle only work in this window. To go back to the pretend model, open a new window and type `cd ~/my-ai` and `node my-ai.mjs`.

**If something is wrong**

- It says `ollama` cannot be found: you have not opened a new terminal since installing it.
- The first line still says `the pretend one`: this is a different window. Type the two settings again.
- `ECONNREFUSED`: Ollama is not running. Open the Ollama app, then say it again.
- `404`: the name of the model is wrong. Type `ollama list` to see which ones you have.
- A line that failed was not written down. Once it works, say it again.

**To use an online model**, look for one with an "OpenAI-compatible API". Its website gives you three things: an address, the name of the model, and a key (an "API key", a long string that shows it is you). Fill them in as above, and type the key on a line of its own before `node my-ai.mjs`: `$env:MY_AI_KEY = "your key"` on Windows, `export MY_AI_KEY="your key"` on macOS and Linux.

- Never type the key after `You:`, because it would be written down and sent. Don't write it into `my-ai.mjs` either: if you give the program to someone, the key goes with it.
- `401` means the key is wrong. `404` means the name or the address is wrong; most addresses end in `/v1`.
- **Each time you say something, that line, the memories it found and the last few lines of your chat are sent to that address.** If you don't want that, use a model on your own computer.

## 7. What you can take with you, and what it can't do yet

Copy the whole `my-ai` folder and keep it with the files you saved at the start. The package doesn't contain your chats. To check that it works offline, disconnect and try steps 3 and 4 again with the pretend model.

**What you can take with you**

- **The memory**: the `data` folder. It is plain text that you can read in a text editor, but don't edit it. One wrong character can make it unreadable.
- **The program**: `my-ai.mjs`. Change it however you like.
- **The library**: the `node_modules` folder. The same copy works on Windows, macOS and Linux. The library and the program are both MIT licensed: you can keep them, change them and put them in your own projects.
- **A book you can read**: `node my-ai.mjs book --out my-book.md --title "What Lamp wrote down" --lang en` puts the whole memory into one document.

**What it can't do yet**

- It doesn't open with a double click. It needs the terminal.
- `/hide` doesn't delete. The line is still in `data` and in your backups. Removing it for good takes a few lines of code. See [erasing and auditing](https://github.com/firefly1office/then-later/blob/main/docs/erase-audit-zh.md) (in Chinese, requires an internet connection). So don't tell it passwords, ID numbers or anything else you may need to delete.
- A real model lives outside this folder. Take the model files and the program that runs them when you move.
- Two computers that each had their own chats can't be merged into one memory.
- It can't import your history from other chat apps.
- Nothing is encrypted, and neither are the backups. Anyone who has the files can read them. When you give the program to someone, don't include `data`.

## Where to go next

| What you want | What to type |
|---|---|
| Hide everything about one thing | In the chat, `/hide`, a space and a word or two, such as `/hide stone`. It hides one line at a time, including its own answers that repeat it. Go on until it says `No line like that` |
| See every line, hidden ones too | `node my-ai.mjs read --sealed true --limit 100` |
| Make regular backups (it keeps the last 7) | `node my-ai.mjs backup --out ../backups` |
| See the other commands | `node my-ai.mjs --help`. Where it says `then-later`, type `node my-ai.mjs` |

You need an internet connection to open these three guides.

- Use a different model, a Python program of your own, or the memory library inside your own program: [examples/my-own-ai](https://github.com/firefly1office/then-later/blob/main/examples/my-own-ai/README.md#english)
- Give a memory to an app you already use, such as Claude Desktop or Cursor: [connect your client](https://github.com/firefly1office/then-later/blob/main/docs/en/connect.md)
- Help with this project: [contributing](https://github.com/firefly1office/then-later/blob/main/CONTRIBUTING.md#english)

### For programmers: see what the model gets

In `my-ai.mjs`, only the function `think` touches the model. A list of messages goes in and one reply comes out. To see that list, replace the whole function with this:

```js
async function think(messages) {
  console.log(messages) // only shown on the screen, not written to the memory
  return 'I had a look.'
}
```

The first message is the character and the memories it found; the last one is the line you just typed. What you say while trying this out is written down too, so copy the folder as in step 5, tell it something there and then ask.
