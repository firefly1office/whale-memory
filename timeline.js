// Fictional snapshots for the browser. The corresponding library calls run in
// tests/autobiographical-demo.test.mjs, with a temporary store and no model.
const copy = {
  zh: {
    kicker: '自传体记忆　/　虚构演示',
    title: '守灯人为什么留灯？',
    lede: '读完同一个故事，她改了两次主意。把时间拨回初读那天，看看当时的她怎么想。',
    drag: '拖动滑块或选择日期',
    reset: '从头看 ↺',
    days: ['11 月 14 日', '11 月 16 日', '11 月 18 日', '11 月 19 日'],
    stages: ['初读', '改观', '再读', '想象'],
    heading: '读书笔记',
    entries: [
      '我以为守灯人怕黑。',
      '现在觉得，她是在给晚归的船留灯。',
      '我发现，守灯人也可能怕黑。'
    ],
    hints: [
      '这时只写下了最初的想法。往后拖，看看两天后发生了什么。',
      '新想法成了后记。往前拖，试试能不能提前看到这条后记。',
      '同一件事已经有了不同的理解。试试封存这条笔记，再往回翻。',
      '展开想象抽屉。愿望单独存放，不会作为已经发生的经历出现。'
    ],
    seal: '封存笔记',
    unseal: '解除封存',
    hidden: '当前的封存决定同样适用于回看。解除封存后，笔记会按所选日期重新出现。',
    empty: '这一天没有可见的读书笔记。',
    drawer: '想象抽屉',
    dream: '明年想去看那座灯塔。',
    noDream: '截至这一天，抽屉还是空的。',
    disclosure: '页面用虚构数据模拟读取规则。操作只在本页生效，刷新即可重置。',
    source: '查看核心库的验证代码 ↗',
    connect: '接到我的 AI ↗',
    guide: 'docs/connect-zh.md'
  },
  en: {
    kicker: 'Autobiographical memory / Fictional demo',
    title: 'Why keep the light on?',
    lede: 'She changed her mind twice about the same story. Rewind to see what she thought on the very first day.',
    drag: 'Drag or pick a date',
    reset: 'Start over ↺',
    days: ['Nov 14', 'Nov 16', 'Nov 18', 'Nov 19'],
    stages: ['First read', 'Reconsider', 'Reread', 'Imagine'],
    heading: 'Reading note',
    entries: [
      'I assumed the keeper was afraid of the dark.',
      'Now I think she was keeping the lamp on for the boats that come back late.',
      'I realized the keeper might be afraid of the dark, too.'
    ],
    hints: [
      'Only the first thought is on record. Move forward to see what changes two days later.',
      'The new thought became a later note. Rewind to see whether it appears before it was written.',
      'Both changes of mind are on record. Seal the note, then rewind.',
      'Open the imagination drawer. A wish stays separate from the record of what happened.'
    ],
    seal: 'Seal note',
    unseal: 'Unseal note',
    hidden: 'Sealing applies even when looking back. Unseal the note to see the version for the selected date.',
    empty: 'No reading note is visible on this date.',
    drawer: 'Imagination drawer',
    dream: 'I want to visit that lighthouse next year.',
    noDream: 'The drawer is still empty on this date.',
    disclosure: 'This page simulates the reading rules with fictional data. Changes stay on this page and reset on reload.',
    source: 'View the library tests ↗',
    connect: 'Connect my AI ↗',
    guide: 'docs/en/connect.md'
  }
}

const byId = id => document.getElementById(id)
const slider = byId('date')
let language = location.hash === '#en' ? 'en' : 'zh'
let sealed = false

function render() {
  const t = copy[language]
  const day = Number(slider.value)
  slider.style.setProperty('--progress', (day / Number(slider.max)) * 100 + '%')
  slider.setAttribute('aria-valuetext', t.days[day] + ' · ' + t.stages[day])
  for (const [i, button] of [...byId('ticks').children].entries()) {
    if (i === day) button.setAttribute('aria-current', 'date')
    else button.removeAttribute('aria-current')
  }
  byId('dateHeading').textContent = t.heading + ' · ' + t.days[day]
  byId('seal').textContent = sealed ? t.unseal : t.seal
  byId('seal').setAttribute('aria-pressed', String(sealed))
  const list = byId('entries')
  list.replaceChildren()
  if (sealed) {
    const empty = document.createElement('p')
    empty.className = 'empty'
    empty.textContent = t.empty
    list.append(empty)
  } else {
    t.entries.slice(0, day + 1).forEach((text, i) => {
      const row = document.createElement('div')
      row.className = 'entry'
      const key = document.createElement('small')
      key.textContent = i === 0 ? 'then' : 'later[' + (i - 1) + ']'
      const thought = document.createElement('p')
      thought.textContent = text
      row.append(key, thought)
      list.append(row)
    })
  }
  byId('imagined').textContent = day === 3 ? t.dream : t.noDream
  byId('hint').textContent = sealed ? t.hidden : t.hints[day]
}

function selectDay(i) {
  slider.value = i
  render()
}

function translate() {
  const t = copy[language]
  document.documentElement.lang = language === 'zh' ? 'zh-CN' : 'en'
  document.title = t.title + ' · whale-memory'
  byId('lang').textContent = language === 'zh' ? 'English' : '中文'
  byId('lang').lang = language === 'zh' ? 'en' : 'zh-CN'
  byId('guide').href = 'https://github.com/firefly1office/whale-memory/blob/main/' + t.guide
  for (const el of document.querySelectorAll('[data-i18n]')) el.textContent = t[el.dataset.i18n]
  byId('ticks').replaceChildren()
  t.days.forEach((date, i) => {
    const button = document.createElement('button')
    const event = document.createElement('span')
    event.textContent = t.stages[i]
    button.append(date, event)
    button.onclick = () => selectDay(i)
    byId('ticks').append(button)
  })
  render()
}

slider.oninput = render
byId('seal').onclick = () => {
  sealed = !sealed
  render()
}
byId('reset').onclick = () => {
  sealed = false
  byId('drawer').open = false
  selectDay(0)
}
byId('lang').onclick = () => {
  language = language === 'zh' ? 'en' : 'zh'
  history.replaceState(null, '', '#' + language)
  translate()
}
translate()
byId('viewer').hidden = false
