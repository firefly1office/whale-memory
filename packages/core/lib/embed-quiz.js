// 头一回用某个向量模型，先考它认不认得中文、英文。每种十对短句，一对两句意思一样、用字尽量不重：拿一句去对面十句里找最像的，
// 两头各找十次。二十次里中不到十次，就是不认得，照它排比只看字面还差（只懂英文的模型接了中文的库，就是这样）。
// 只拦得住完全不认得的；认得、但不够好的，拦不住。句子都是编的。
const PASS = 10
export const QUIZ = {
  zh: [
    ['昨晚翻来覆去到三点都没合眼', '失眠了一整夜'],
    ['把猫送去医院打针', '给小咪接种了疫苗'],
    ['这个月工资还没发下来', '老板拖欠薪水'],
    ['外婆做的红烧肉特别香', '姥姥厨艺很好'],
    ['我跟她分手了', '这段恋情结束'],
    ['手机屏幕摔碎了', '电话掉地上裂开一道缝'],
    ['明天要坐高铁去上海', '隔天乘动车到魔都'],
    ['他数学考了满分', '儿子算术得到一百'],
    ['最近一直在减肥，晚上不吃饭', '想瘦一点，每天省掉夜里那顿'],
    ['楼上邻居半夜还在放音乐', '隔壁太吵，害得人睡不着']
  ],
  en: [
    ["I couldn't sleep at all last night", 'Insomnia kept me up until dawn'],
    ['We took the cat in for her shots', 'The kitten got vaccinated at the vet'],
    ['My paycheck is late again', "The boss still hasn't paid our salary"],
    ["Grandma's stew is the best", 'Nobody cooks like my grandmother'],
    ['She and I broke up', 'Our relationship is over'],
    ['I dropped my phone and the screen shattered', 'The display on this mobile is cracked'],
    ['Taking the train to Boston tomorrow', 'Travelling by rail to Massachusetts in the morning'],
    ['He got a perfect score in math', 'My son aced the algebra exam'],
    ["I'm trying to lose weight, so no dinner", 'On a diet, skipping the evening meal'],
    ['The upstairs neighbors play music at midnight', 'People above us are far too noisy after dark']
  ]
}

/** 问句算哪种话：有汉字就算中文，别的都算英文 */
export const languageOf = (text) => /\p{Script=Han}/u.test(text) ? 'zh' : 'en'

const dot = (a, b) => a.reduce((sum, x, i) => sum + x * b[i], 0)

// from 的每一句去 to 里找最像的，找到自己那一句的有几次。有并列的不算中：不认得的字，在有些模型眼里全是同一个，好些话一模一样
function hits(from, to) {
  return from.filter((a, i) => a && to[i] && to.every((b, j) => j === i || !b || dot(a, b) < dot(a, to[i]))).length
}

/** embed：收一批字，还一批向量，都归一过，算不出的那句给 null，赶上服务出错的给 undefined。回来的是 { zh, en }，认得就是 true */
export async function quiz(embed) {
  const answers = await embed(Object.values(QUIZ).flat(2))
  // 没答全就不下结论，及不及格都说不准（少一句，并列的也少一句）：结论会存下来，宁可下回重考
  if (answers.includes(undefined)) throw Error('quiz interrupted')
  const known = {}
  for (const [language, pairs] of Object.entries(QUIZ)) {
    const mine = answers.splice(0, pairs.length * 2)
    const [left, right] = [0, 1].map((side) => mine.filter((_, i) => i % 2 === side))
    known[language] = hits(left, right) + hits(right, left) >= PASS
  }
  return known
}
