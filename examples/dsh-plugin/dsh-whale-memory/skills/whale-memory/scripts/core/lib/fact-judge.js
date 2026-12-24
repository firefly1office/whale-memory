/**
 * 事实判断：把一段对话交给模型，问「这里有没有值得长期记住的稳定事实」。
 *
 * 为什么不用规则：实测规则抽不出「黄焖鸡吧，下饭」「最爱的还是咸蛋黄焗南瓜」这类隐性说法，
 * 而它们恰恰是"她记得住人、记不住事"的缺口。
 *
 * 这一层只负责问和整理（不写存储）；写不写、写哪里由调用方决定。
 */

import { clipText } from './text-boundary.js';
const KINDS = ['project', 'budget', 'like', 'dislike', 'place', 'name', 'relation', 'goal', 'other'];

const SYSTEM = `你在帮一位 AI 陪伴者整理"关于对方的稳定事实"。
只从给出的对话里抽取：对方的项目/工作、金额与预算、喜恶（吃的、玩的、话题）、所在地、称呼、关系、长期打算。
硬规则：
1. 只抽稳定事实，不抽当下一句话的情绪、玩笑、假设和反问。
2. 必须能在原文里找到依据；quote 必须逐字取自该条消息。
3. 说话人自己说的事，subject 写 sender；别人问他、他确认的，也算。
4. 不确定就不抽。宁少勿错。
5. 输出 JSON：{"facts":[{"kind":"project|budget|like|dislike|place|name|relation|goal|other","value":"抽到的值（≤16字）","subject":"关于谁（用消息里的 sender 名字）","quote":"原文片段","ref":"该消息的 ref"}]}
没有就返回 {"facts":[]}。不要输出任何解释。`;

function contentOf(response) {
  const c = response?.choices?.[0]?.message?.content;
  if (typeof c === 'string') return c;
  if (Array.isArray(c)) return c.map((x) => (typeof x === 'string' ? x : x?.text || '')).join('');
  return '';
}

function parseJson(text, failMessage) {
  const raw = String(text || '').trim();
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start < 0 || end <= start) throw new Error(failMessage);
  return JSON.parse(raw.slice(start, end + 1));
}

// 引文和原文比对用：空白、全半角、引号写法、大小写是抄写时的差别，不算对不上；字和数字中间的标点一个都不能差。
const comparable = (s) => String(s || '').normalize('NFKC').replace(/[\s"'“”‘’「」『』]+/gu, '').toLowerCase();
// 模型抄到一半常补个省略号，抄完整句会补个句号：引文末尾的停顿不参加比对。
// 别的符号都要对得上：C 和 C#、5 和 5% 不是一回事，加个问号意思也变了。
const quoteKey = (s) => comparable(s).replace(/[。.…,、;:!~—-]+$/u, '');

/**
 * @param {object} opts
 * @param {Array<{ref:string, sender:string, text:string, ts:number}>} opts.messages
 * @param {Function} opts.chatCompletion
 * @returns {Promise<Array<object>>} 规范化后的事实
 */
export async function judgeFacts({ messages, chatCompletion, maxMessages = 40, logger = null } = {}) {
  const rows = (Array.isArray(messages) ? messages : [])
    .map((m, i) => ({
      ref: String(m.ref || `M${i + 1}`),
      sender: clipText(String(m.sender || ''), 20),
      text: clipText(String(m.text || '').replace(/\s+/g, ' ').trim(), 200),
      ts: Number(m.ts) || 0
    }))
    .filter((m) => m.text);
  if (!rows.length) return [];

  const batch = rows.slice(0, Math.max(1, Math.min(60, Number(maxMessages) || 40)));
  const response = await chatCompletion({
    messages: [
      { role: 'system', content: SYSTEM },
      { role: 'user', content: JSON.stringify(batch) }
    ],
    tools: null,
    temperature: 0.1,
    // 推理型模型会先想一大段，预算给小了 content 会是空的（实测 300 时全被思考吃掉）
    maxTokens: Math.max(1200, Math.min(3000, 800 + batch.length * 30))
  });

  const parsed = parseJson(contentOf(response), '模型未返回有效 JSON');
  const list = Array.isArray(parsed?.facts) ? parsed.facts : [];
  const byRef = new Map(batch.map((m) => [m.ref, m]));
  const out = [];
  for (const row of list) {
    const kind = String(row?.kind || '').toLowerCase();
    const value = clipText(String(row?.value || '').replace(/[\u0000-\u001f]/g, '').trim(), 20);
    if (!KINDS.includes(kind) || !value) continue;
    const subject = clipText(String(row?.subject || ''), 20);
    const quote = clipText(String(row?.quote || '').trim(), 80);
    // 引文必须整句能在对应消息里找到，否则这条不采信。只核开头几个字的话，后半句可以随便编。
    const key = quoteKey(row?.quote);
    const quotedIn = (m) => key !== '' && comparable(m.text).includes(key);
    let source = byRef.get(String(row?.ref || ''));
    if (source) {
      if (quote && !quotedIn(source)) source = null;
    } else {
      // 编号写错不等于话是编的：拿引文在这批消息里找，找到就认那条。
      // 几个人都说过这句、又没写是谁，就不猜。
      const hits = batch.filter(quotedIn);
      source = hits.find((m) => m.sender === subject) || hits[0];
      if (!subject && hits.some((m) => m.sender !== source.sender)) source = null;
    }
    if (!source) {
      logger?.warn?.('[fact-judge] 引文对不上原文，丢弃：', value);
      continue;
    }
    out.push({
      kind,
      value,
      subject: subject || source.sender,
      quote: quote || clipText(source.text, 40),
      ts: source.ts,
      ref: source.ref
    });
  }
  return out;
}

export { KINDS as FACT_KINDS };