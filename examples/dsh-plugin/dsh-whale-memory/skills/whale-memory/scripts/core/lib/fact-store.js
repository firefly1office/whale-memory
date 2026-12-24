/**
 * 事实卡存储：把「关于他的稳定事实」单独放一个文件，不混进事件卡库。
 *
 * 为什么单独放：事件库是她记忆的主干，改格式风险高；事实卡是补充层，
 * 坏了删掉就行，不影响她原来的记忆。
 *
 * 文件：<dir>/fact-cards.jsonl，一行一条，便于人工查看和手改。
 */
import { clipText } from './text-boundary.js';
import fs from 'node:fs';
import path from 'node:path';
import { withFileLock, withWriteLock, writeFileAtomic } from './file-lock.js';
import { classifyEntry } from './storage-files.js';
import { decodeUtf8 } from './entry-input.js';

const FILE = 'fact-cards.jsonl';

function fileOf(dir) {
  return path.join(String(dir || ''), FILE);
}

// 上次写到一半崩掉留下的临时文件：拿到锁以后清掉（锁保证没有别的写者在用）。
// 只清 writeFileAtomic 自己会起的名字（fact-cards.jsonl.tmp-<进程号>-<UUID>，普通文件）——
// 以前按前缀清，会把你自己放在旁边、名字恰好以 fact-cards.jsonl.tmp- 开头的文件也删掉。
function cleanupTemps(file) {
  const dir = path.dirname(file);
  const prefix = path.basename(file) + '.tmp-';
  let entries = [];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const e of entries) {
    if (!e.name.startsWith(prefix) || !e.isFile()) continue;
    const hit = classifyEntry(e.name, 'file');
    if (!hit || hit.category !== 'runtime') continue;
    try { fs.rmSync(path.join(dir, e.name), { force: true }); } catch { /* 下一轮再清 */ }
  }
}

// 单值事实：同一个主体的同一类只有一个当前值，按**本库抽取器**的口径来定——
//   项目名（「项目叫 X」）、住哪（「住在 X」）、叫什么（「我叫 X」）、谁是谁（「我的爸爸叫 X」）。
// **预算不进这一类**：它把预算/成本/报价/工资合成一个 kind，两个值不是同一个槽位，新说的一样不算更正。
// 同理，喜好不进：一个人可以同时喜欢火锅和黄焖鸡。
const SINGLE_VALUED_KINDS = new Set(['project', 'place', 'name', 'relation']);

// 置信度的半衰期：一条事实 180 天没再出现，可信度按一半衰减。
const CONFIDENCE_HALF_LIFE_DAYS = 180;

const PROVENANCE = ['roleplay', 'bot-inference', 'reported', 'self-report', 'tool-observation', 'user-confirmed'];
// 事实关于谁：写了 subject 就按它；没写、但知道是哪个人说的，就按 personId 分开，
// 否则两个人各说一句「我住在 X」，后说的会把先说的那个人的顶成旧值。
const subjectText = (f) => String(f.subject || '').trim();
// 名字恰好写成 person:… 的要让开，不然会和按 personId 分的撞成一个人。
const ownerOf = (f) => subjectText(f).replace(/^(?=(person|subject):)/, 'subject:') || (f.personId ? `person:${f.personId}` : '');
const familyOf = (f) => `${f.kind}|${ownerOf(f)}`;

/**
 * 一条事实现在有多可信（0–1）。**算出来的，不落盘**：count / ts / sources 才是原始证据。
 *
 * - 说过几次：1 次 0.5、2 次 0.75、3 次 0.875（1 - 0.5^n），再加就饱和
 * - 换过会话也算数：来源多于一个 +0.15
 * - 时间：180 天没再出现，按一半衰减；没有时间的旧卡按一半算，不当成新鲜
 *
 * @param {object} fact 一条事实卡
 * @param {{now?:number}} [options]
 * @returns {number} 0–1，三位小数
 */
export function confidenceOf(fact, { now = Date.now() } = {}) {
  if (!fact) return 0;
  const n = Math.max(1, Number(fact.count) || 1);
  const sources = Array.isArray(fact.sources) && fact.sources.length
    ? fact.sources
    : (fact.chatKey ? [fact.chatKey] : []);
  const evidence = Math.min(1, (1 - 0.5 ** n) + (new Set(sources.filter(Boolean)).size > 1 ? 0.15 : 0));
  const ts = Number(fact.ts) || 0;
  const fresh = ts > 0
    ? Math.pow(0.5, Math.max(0, (now - ts) / 86400000) / CONFIDENCE_HALF_LIFE_DAYS)
    : 0.5;
  const conf = evidence * fresh;
  return Math.round(Math.min(1, Math.max(0, conf)) * 1000) / 1000;
}

// confidence 是视图属性，不写进文件：否则落盘那一刻的数值会在半年后还当真。
function serializeFacts(rows, bad = []) {
  const lines = rows
    .map((f) => JSON.stringify(f, (key, value) => (key === 'confidence' ? undefined : value)))
    .join('\n');
  const text = lines ? `${lines}\n` : '';
  if (!bad.length) return text;
  // 坏行放在最前面：以后修好了，它仍算比后来存的那些早，不会反过来压过它们。
  return Buffer.concat([...bad.flatMap((line) => [line, Buffer.from('\n')]), Buffer.from(text, 'utf8')]);
}

// 看不懂的行（少个逗号、键名打错、写到一半断掉、有坏字节）单独收着原样字节，写回时要一起带上：
// 这个文件是给人手改的，改坏一个标点不该把那一行原文丢掉。
function readFacts(file) {
  const rows = [];
  const bad = [];
  if (!fs.existsSync(file)) return { rows, bad };
  const buf = fs.readFileSync(file);
  for (let start = 0; start < buf.length;) {
    const nl = buf.indexOf(10, start);
    let line = buf.subarray(start, nl < 0 ? buf.length : nl);
    start = nl < 0 ? buf.length : nl + 1;
    if (line.at(-1) === 13) line = line.subarray(0, -1);
    // 有坏字节的不能硬解：JSON 照样合法，写回去坏字节就成了 U+FFFD
    const text = decodeUtf8(line)?.trim();
    if (text === '') continue;
    let row = null;
    try { row = JSON.parse(text); } catch { /* 记进 bad */ }
    if (row && row.kind && row.value) rows.push({ ...row, confidence: confidenceOf(row) });
    else bad.push(line);
  }
  return { rows, bad };
}

/** 读全部事实卡；文件不存在返回空数组。每条都带一个算出来的 confidence（不落盘）。坏行跳过，不影响其他。 */
export function loadFacts(dir) {
  return readFacts(fileOf(dir)).rows;
}

/**
 * 合并写入：同 kind + value + 主体 只留一条，更新时间和次数，不重复堆积。
 * 主体必须进合并键：Alice 喜欢咖啡和 Bob 喜欢咖啡是两条事实，不能合成一个人。
 * subject 由调用方填（extractFacts 只在「我的朋友叫 X」这类关系里填）；没填时拿 personId 分人。
 *
 * 并发安全：整段「重读 → 合并 → 写回」都在 file-lock 里，写回走临时文件 + fsync + rename；
 * 并发写不会互相覆盖，写到一半崩掉也不会把正式文件写成半截。
 *
 * 文件里有看不懂的行：原样留着，条数放在 bad 里（没有就不带这个字段）。
 *
 * @param {object[]} facts
 * @param {{supersede?:boolean}} [options] supersede=false 时不标冲突（数据本来就脏的场景用）
 * @returns {{added:number, updated:number, bad?:number}}
 */
export function saveFacts(dir, facts, { supersede = true } = {}) {
  const dirPath = String(dir || '');
  const incoming = Array.isArray(facts) ? facts : [];
  if (!dirPath) {
    const merged = mergeFacts([], incoming, Date.now(), supersede);
    return { added: merged.added, updated: merged.updated };
  }
  const file = fileOf(dirPath);
  // 审23-阻断4：业务写先拿目录写锁（外锁 → 建目录 → 内锁），和导入换目录互斥
  return withWriteLock(dirPath, () => withFileLock(file + '.lock', () => {
    const { rows, bad } = readFacts(file);
    const merged = mergeFacts(rows, incoming, Date.now(), supersede);
    cleanupTemps(file);
    writeFileAtomic(file, serializeFacts(merged.rows, bad));
    return { added: merged.added, updated: merged.updated, ...(bad.length ? { bad: bad.length } : {}) };
  }), { create: true });
}

function mergeFacts(existing, facts, now = Date.now(), supersede = true) {
  const keyOf = (f) => `${familyOf(f)}|${f.value}`;
  const byKey = new Map(existing.map((f) => [keyOf(f), f]));
  let added = 0;
  let updated = 0;
  for (const fact of Array.isArray(facts) ? facts : []) {
    if (!fact?.kind || !fact?.value) continue;
    if (fact.provenance !== undefined && !PROVENANCE.includes(fact.provenance)) {
      throw new TypeError('Unknown fact provenance');
    }
    const subject = subjectText(fact);
    const key = keyOf(fact);
    const chatKey = String(fact.chatKey || '');
    const cur = byKey.get(key);
    if (!cur) {
      byKey.set(key, {
        kind: fact.kind,
        ...(fact.provenance === undefined ? {} : { provenance: fact.provenance }),
        value: fact.value,
        subject,
        ...(!subject && fact.personId ? { personId: String(fact.personId) } : {}),
        quote: clipText(String(fact.quote || ''), 80),
        chatKey,
        sources: chatKey ? [chatKey] : [],
        ts: Number(fact.ts) || now,
        count: 1
      });
      added += 1;
      continue;
    }
    const strength = PROVENANCE.indexOf(fact.provenance ?? 'self-report');
    if (strength > PROVENANCE.indexOf(cur.provenance ?? 'self-report')) {
      if (fact.provenance === undefined) delete cur.provenance;
      else cur.provenance = fact.provenance;
    }
    cur.count = (Number(cur.count) || 1) + 1;
    // 会话来源单独留一份：同一主体在不同会话里说过，不能只记住最后一次。
    if (chatKey) {
      const sources = Array.isArray(cur.sources) ? cur.sources : (cur.chatKey ? [cur.chatKey] : []);
      if (!sources.includes(chatKey)) sources.push(chatKey);
      cur.sources = sources;
      cur.chatKey = chatKey;
    }
    const trackCurrent = supersede && SINGLE_VALUED_KINDS.has(fact.kind);
    const observedAt = Number(fact.ts) || (trackCurrent ? now : 0);
    if (observedAt >= (Number(cur.ts) || 0)) {
      cur.ts = observedAt || cur.ts;
      cur.quote = clipText(String(fact.quote || cur.quote || ''), 80);
      // 时间相同时按本次写入顺序选当前值；保存顺序也供下次读取使用。
      if (trackCurrent) {
        byKey.delete(key);
        byKey.set(key, cur);
      }
    }
    updated += 1;
  }
  // 单值事实：同一主体的同一类只留最新那条为当前值，旧的不删——留档，标 supersededBy。
  // 只对单值类做这件事：喜好可以同时有好几个，新说的一样不叫更正。
  // 抽取器本身给不出单值场景（值是一句话而不是一个名字）时，调用方传 supersede:false 关掉。
  const families = new Map();
  if (supersede) {
    for (const f of byKey.values()) {
      if (!SINGLE_VALUED_KINDS.has(f.kind)) continue;
      // 以前存下的卡没记是谁说的：它们照旧让位给任何一条更新的同类事实，
      // 不然升级以后，旧住处会和新住处并排当成现在。
      for (const family of new Set([familyOf(f), subjectText(f) ? familyOf(f) : `${f.kind}|`])) {
        const winner = families.get(family);
        if (!winner || (Number(f.ts) || 0) >= (Number(winner.ts) || 0)) families.set(family, f);
      }
    }
  }
  for (const f of byKey.values()) {
    const winner = families.get(familyOf(f));
    if (!winner) continue;
    if (f === winner) {
      delete f.supersededBy;
      delete f.supersededAt;
    } else if (f.supersededBy !== keyOf(winner)) {
      f.supersededBy = keyOf(winner);
      f.supersededAt = Number(winner.ts) || now;
    }
  }
  return { rows: [...byKey.values()], added, updated };
}

/** 这个值能不能安全地说出来：短、是名词短语、不含动词和否定。 */
function valueLooksSafe(fact) {
  const v = cleanValue(fact);
  if (!v || v.length > 12) return false;
  if (fact.kind === 'like' || fact.kind === 'dislike') {
    if (/[喜欢吃喝玩花叫是不别想看去来]/.test(v)) return false;
  }
  return true;
}

const KIND_LABEL = {
  project: '项目',
  budget: '预算',
  like: '喜欢',
  dislike: '不喜欢',
  place: '在',
  name: '称呼',
  relation: '关系',
  goal: '打算'
};

const SELF_NAMES = new Set(['我', '鲸', 'self', '小鲸鱼', '鲸鲸']);

/** 事实关于谁：关于她自己的用「你」，关于别人的用名字。 */
function subjectOf(fact) {
  const raw = String(fact?.subject || '').trim();
  if (!raw || SELF_NAMES.has(raw)) return '你';
  return clipText(raw, 12);
}

/** 模型常把整句塞进 value：「我爸爸是山中晨雾」。这里去掉多余的主语和系词。 */
function cleanValue(fact) {
  let v = String(fact?.value || '')
    .replace(/^(?:我|他|她|你)(?:的)?/, '')
    .replace(/^(?:是|叫|在)/, '')
    .trim();
  // 「不吃香菜」当 dislike 时，把否定词去掉，别渲染成「不喜欢不吃香菜」
  if (fact?.kind === 'dislike') v = v.replace(/^(?:不|别)(?:爱|喜欢|吃|喝|玩|看|要)?/, '').trim();
  // 值里带「不+动词」的，多半是句子不是名词短语，宁可不用
  if (/[不别][好吃玩喝看说想]/.test(v)) return '';
  return clipText(v, 20);
}

function renderText(fact) {
  const label = KIND_LABEL[fact.kind] || '记得';
  const who = subjectOf(fact);
  const value = cleanValue(fact) || clipText(String(fact?.value || ''), 20);
  if (fact.kind === 'relation') return who === '你' ? `你${value}` : `${who}${value}`;
  if (fact.kind === 'name') return who === '你' ? `别人叫你${value}` : `${who}叫${value}`;
  if (fact.kind === 'place') return who === '你' ? `你在${value}` : `${who}在${value}`;
  if (fact.kind === 'other') return who === '你' ? `你${value}` : `${who}${value}`;
  return who === '你' ? `你${label}${value}` : `${who}${label}${value}`;
}

/**
 * 挑和当前这句话最相关的事实。
 * 被更正掉的旧值（supersededBy）不再参与：旧值留着看历史，但不拿出来说。
 * @param {Array} facts
 * @param {string} query 当前消息
 * @param {{limit?:number, now?:number}} options
 */
export function relevantFacts(facts, query, { limit = 3, includeInferred = false } = {}) {
  const q = String(query || '');
  const list = Array.isArray(facts) ? facts : [];
  if (!list.length) return [];
  // 只讲当前语境相关的：关于她自己的，或者这句话里点到的。别人的事不往里塞。
  const SAFE_KINDS = new Set(['project', 'budget', 'like', 'dislike', 'place', 'name', 'relation']);
  const scoped = list.filter((fact) => {
    if (!SAFE_KINDS.has(String(fact.kind || ''))) return false;
    if (fact.provenance === 'roleplay' || (fact.provenance === 'bot-inference' && includeInferred !== true)) return false;
    if (fact.supersededBy) return false;
    if (!valueLooksSafe(fact)) return false;
    const who = String(fact.subject || '').trim();
    const isSelf = !who || ['我', '鲸', 'self', '小鲸鱼', '鲸鲸'].includes(who);
    if (isSelf) return true;
    return Boolean(q && fact.value && q.includes(String(fact.value).slice(0, 6)));
  });
  const asksName = /(叫|名字|谁|称呼|身份)/.test(q);
  const asksProject = /(项目|工程|做啥|做什么|在忙)/.test(q);
  const asksBudget = /(预算|钱|花|成本|价格)/.test(q);
  const scoped2 = scoped.filter((fact) => {
    const kind = String(fact.kind || '');
    if (kind === 'name') return asksName;
    if (kind === 'project') return asksProject || (q && q.includes(String(fact.value || '').slice(0, 4)));
    if (kind === 'budget') return asksBudget || (q && q.includes(String(fact.value || '').slice(0, 3)));
    if (kind === 'relation') return /(谁|爸|妈|女儿|关系|家人)/.test(q);
    return true;
  });
  const scored = scoped2.map((fact) => {
    let score = 0;
    const value = String(fact.value || '');
    if (q && value && q.includes(value)) score += 5;                    // 这句话直接提到了
    else if (q && value && [...value].filter((ch) => q.includes(ch)).length >= 2) score += 1;
    if (fact.kind === 'like' || fact.kind === 'dislike') score += 0.5;   // 口味类允许泛提示
    if (fact.kind === 'name' && asksName) score += 0.8;
    if (fact.kind === 'project' && asksProject) score += 0.8;
    if (fact.kind === 'budget' && asksBudget) score += 0.8;
    if (fact.kind === 'relation' && /(谁|爸|妈|女儿|关系|家人)/.test(q)) score += 0.8;
    const confidence = Number.isFinite(fact.confidence) ? fact.confidence : confidenceOf(fact);
    return { fact: { ...fact, confidence }, score, confidence };
  });
  // 门槛只按相关性；同样相关时才看可信度——说过三次的压过只说过一次的。
  scored.sort((a, b) => (b.score - a.score) || (b.confidence - a.confidence));
  return scored.filter((x) => x.score >= 0.6).slice(0, limit).map((x) => x.fact);
}

/** 渲染成一行提示词；没有事实返回空串。 */
export function renderFactsLine(facts, { lang = 'zh' } = {}) {
  const list = (Array.isArray(facts) ? facts : []).filter((f) => f?.kind && f?.value && f.provenance !== 'roleplay');
  if (!list.length) return '';
  const en = lang === 'en';
  const parts = list.slice(0, 3).map(fact => {
    const who = subjectOf(fact);
    const text = en ? (who === '你' ? 'you' : who) + ' — ' + fact.kind + ': ' + cleanValue(fact) : renderText(fact);
    if (fact.provenance === 'bot-inference') return text + (en ? ' (inferred, unconfirmed)' : '（推测，没确认）');
    if (fact.provenance === 'reported') return text + (en ? ' (reported by someone else)' : '（听别人说的）');
    return text;
  });
  // 两个人说了同一件事是两条卡，念出来一样的只念一遍
  const said = [...new Set(parts)];
  if (en) return '(You remember: ' + said.join('; ') + '.)';
  return `（你还记得：${said.join('；')}。）`;
}
