// Shared smart proficiency analytics engine (runs in both Node.js backend API and browser client)

export function extractP3Prefix(source) {
  return String(source || '').split(/\s*[#·:]\s*/)[0].trim();
}

function p3UnitLabel(prefix) {
  if (/^U\d+$/.test(prefix)) return `Unit ${prefix.slice(1)}`;
  if (prefix === 'P180') return 'P180 正式词';
  if (prefix === 'Colloc') return '学术错搭排雷';
  return prefix || '其他';
}

const P1_ADV_WORDS = new Set(['optimally', 'explicitly', 'routinely']);
const P1_NOUN_WORDS = new Set([
  'laypeople', 'bias', 'foodstuff', 'spice', 'bacteria', 'hazard', 'agent',
  'standpoint', 'aura', 'realm', 'feed', 'residue', 'respondent', 'supplement',
  'protagonist', 'antagonist', 'disposal', 'protocol', 'motive', 'motivation',
  'dose', 'ring', 'fax', 'mate', 'offspring', 'lichen', 'episode', 'impasse',
  'overview', 'prerequisite', 'countermeasure', 'submarine', 'doomsday', 'decay',
  'trace', 'coverage', 'leakage', 'mortality', 'validity', 'maturity', 'proximity',
  'cautiousness', 'generalizability', 'perception', 'proportion', 'interaction',
  'integration', 'disintegration', 'insertion', 'deletion', 'infection',
  'accumulation', 'distribution', 'differentiation', 'suppression', 'absorption',
  'fabrication', 'falsification', 'accordance', 'mechanism', 'conception',
  'alternative', 'maximum', 'irradiation',
]);
const P1_VERB_WORDS = new Set([
  'administer', 'constitute', 'appoint', 'graze', 'betray', 'initiate', 'transfer',
  'guarantee', 'wean', 'shroud', 'assume', 'presume', 'speculate', 'render',
  'assign', 'distribute', 'construct', 'undertake', 'undermine', 'exaggerate',
  'mislead', 'disclose', 'localize', 'intervene', 'persist', 'deplete', 'stunt',
  'exemplify', 'accompany', 'destine', 'refer', 'rank', 'suspect', 'allocate',
]);
const P1_ADJ_WORDS = new Set([
  'gloomy', 'novel', 'unintended', 'immune', 'clandestine', 'deliberate', 'privy',
  'pragmatic', 'detrimental', 'prepublication', 'rational', 'affirmative',
  'reproductive', 'anonymous', 'methodological', 'consequential', 'catastrophic',
  'endemic', 'external', 'internal', 'amenable', 'fragmented', 'ambiguous',
  'vital', 'prior', 'involuntary', 'optimistic', 'borderline', 'indicative',
  'accessible', 'prevalent', 'regulatory', 'deceptive', 'pregnant', 'inherent',
]);

export function inferPart1Pos(item) {
  const w = String(item?.answer || '').trim().toLowerCase();
  const d = String(item?.def || '').trim().toLowerCase();
  const zh = String(item?.zh || '').trim();

  if (P1_ADV_WORDS.has(w)) return 'adv';
  if (/^(in a |in an |clearly and |as a regular|at the best)/.test(d)) return 'adv';
  if (w.endsWith('ly') && !/^(apply|reply|supply|rely|ally|comply|imply)$/.test(w)) return 'adv';

  // Definition syntax overrides for dual-POS words (e.g., feed, mate, trace, supplement, decay, maximum)
  if (
    /^(food,|a |an |the |sb\.|sth\.|someone |something |one |microscopic|groceries|seasoning|danger|substance|viewpoint|atmosphere|domain|matter |non-objective|nonprofessional|living |exposure to|general applicability)/.test(
      d
    )
  ) {
    return 'noun';
  }
  if (/^(to |add |be |\(cause |cause |make |hide |suppose|think |give |take |spread |weaken |get |appear |send |manage|form;|start;|unveil|convey|secure|gradually |distribute |put |keep |remove |change )/.test(d)) {
    return 'verb';
  }

  if (P1_ADJ_WORDS.has(w)) return 'adj';
  if (P1_VERB_WORDS.has(w)) return 'verb';
  if (P1_NOUN_WORDS.has(w)) return 'noun';

  if (/(^|[；;])adv\./.test(zh)) return 'adv';
  if (/(^|[；;])adj\./.test(zh)) return 'adj';
  if (/(^|[；;])v\./.test(zh)) return 'verb';
  if (/(^|[；;])n\./.test(zh)) return 'noun';

  if (/(tion|sion|ment|ity|ness|ance|ence|ism|ist|age|ship|hood)$/.test(w)) return 'noun';
  if (/(ous|ive|al|ic|able|ible|ful|less|ary|ory|ent|ant)$/.test(w)) return 'adj';
  if (/^(having |not |able |unable |very |relating |planned |intended |designed |protected |informed |existing |without )/.test(d)) {
    return 'adj';
  }
  return 'verb';
}

function levenshtein(a, b) {
  const m = a.length;
  const n = b.length;
  if (!m) return n;
  if (!n) return m;
  let prev = new Array(n + 1);
  let curr = new Array(n + 1);
  for (let j = 0; j <= n; j += 1) prev[j] = j;
  for (let i = 1; i <= m; i += 1) {
    curr[0] = i;
    const ca = a.charCodeAt(i - 1);
    for (let j = 1; j <= n; j += 1) {
      const cost = ca === b.charCodeAt(j - 1) ? 0 : 1;
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
    }
    [prev, curr] = [curr, prev];
  }
  return prev[n];
}

function sharedPrefixLen(a, b) {
  const lim = Math.min(a.length, b.length);
  let k = 0;
  while (k < lim && a.charCodeAt(k) === b.charCodeAt(k)) k += 1;
  return k;
}

function sharedSuffixLen(a, b) {
  const lim = Math.min(a.length, b.length);
  let k = 0;
  while (k < lim && a.charCodeAt(a.length - 1 - k) === b.charCodeAt(b.length - 1 - k)) k += 1;
  return k;
}

const STOP_STEMS = new Set([
  'that', 'this', 'with', 'from', 'into', 'have', 'been', 'were', 'they', 'their',
  'them', 'then', 'than', 'what', 'when', 'where', 'which', 'while', 'about', 'after',
  'also', 'more', 'most', 'much', 'many', 'some', 'such', 'only', 'other', 'over',
  'under', 'very', 'well', 'will', 'would', 'could', 'should', 'must', 'being',
  'between', 'through', 'during', 'before', 'without', 'within', 'against', 'among',
  'because', 'however', 'although', 'though', 'rather', 'there', 'these', 'those',
  'your', 'ours', 'make', 'made', 'take', 'took', 'give', 'gave', 'used', 'using',
  'does', 'done', 'each', 'both', 'same', 'just', 'like', 'even', 'still', 'here',
  'part', 'unit', 'word', 'task', 'study', 'stud', 'research', 'people', 'person',
  'thing', 'things', 'time', 'year', 'years', 'often', 'less', 'high', 'good',
]);

function stemWord(raw) {
  let w = String(raw || '')
    .toLowerCase()
    .replace(/^[^a-z]+|[^a-z]+$/g, '');
  if (w.length < 4) return w;
  if (w.endsWith('ies') && w.length >= 6) return `${w.slice(0, -3)}y`;
  if (w.endsWith('ied') && w.length >= 6) return `${w.slice(0, -3)}y`;
  if (w.endsWith('ing') && w.length >= 7) {
    const base = w.slice(0, -3);
    if (base.length >= 4 && base[base.length - 1] === base[base.length - 2]) return base.slice(0, -1);
    return base;
  }
  if (w.endsWith('ed') && w.length >= 6) {
    const base = w.slice(0, -2);
    if (base.length >= 4 && base[base.length - 1] === base[base.length - 2]) return base.slice(0, -1);
    return base;
  }
  if (w.endsWith('es') && w.length >= 6 && /(sh|ch|ss|x|z)es$/.test(w)) return w.slice(0, -2);
  if (w.endsWith('s') && !w.endsWith('ss') && !w.endsWith('us') && !w.endsWith('is') && w.length >= 5) {
    return w.slice(0, -1);
  }
  return w;
}

function extractEnglishStems(text) {
  const words = String(text || '').match(/[A-Za-z][A-Za-z-]{3,}/g) || [];
  const out = new Set();
  for (const raw of words) {
    const st = stemWord(raw);
    if (st.length >= 4 && !STOP_STEMS.has(st)) out.add(st);
    if (raw.includes('-')) {
      for (const seg of raw.split('-')) {
        const sst = stemWord(seg);
        if (sst.length >= 4 && !STOP_STEMS.has(sst)) out.add(sst);
      }
    }
  }
  return out;
}

export const IMRD_BUCKET_ORDER = [
  'Introduction',
  'Methods',
  'Results',
  'Discussion',
  'Conclusion',
  'Vocabulary',
  'Hedging',
];

const IMRD_LABELS = {
  Introduction: '引言动机 (Introduction)',
  Methods: '研究方法 (Methods)',
  Results: '核心发现 (Results)',
  Discussion: '讨论推理 (Discussion)',
  Conclusion: '主旨结论 (Conclusion)',
  Vocabulary: '语境猜词 (Vocabulary)',
  Hedging: '作者态度 (Hedging)',
  General: '综合理解 (General)',
};

export function normalizeP4ImrdBucket(rawType) {
  const s = String(rawType || '').trim();
  const m = s.match(/\(([^)]+)\)/);
  const tag = (m ? m[1] : s).trim().toLowerCase();
  if (tag.includes('intro')) return 'Introduction';
  if (tag.includes('method')) return 'Methods';
  if (tag.includes('result')) return 'Results';
  if (tag.includes('discuss')) return 'Discussion';
  if (tag.includes('conclu')) return 'Conclusion';
  if (tag.includes('vocab')) return 'Vocabulary';
  if (tag.includes('hedg') || tag.includes('attit')) return 'Hedging';
  if (/动机|原因|背景|引言/.test(s)) return 'Introduction';
  if (/方法|实验|设计/.test(s)) return 'Methods';
  if (/发现|数据|结果|对比/.test(s)) return 'Results';
  if (/推理|讨论|建议/.test(s)) return 'Discussion';
  if (/主旨|结论|对策/.test(s)) return 'Conclusion';
  if (/词义|词汇/.test(s)) return 'Vocabulary';
  if (/态度|立场/.test(s)) return 'Hedging';
  return 'General';
}

function buildP1Meta(bank) {
  const p1List = bank?.part1 || [];
  const p2List = bank?.part2 || [];
  const p1Meta = {};

  // Build co-occurrence set from Part II options/syns so semantic neighbors in P2 rank higher as lookalikes
  const p2Neighbors = new Map();
  for (const q of p2List) {
    const opts = (q.options || []).map((o) => String(o).trim().toLowerCase());
    for (const a of opts) {
      if (!p2Neighbors.has(a)) p2Neighbors.set(a, new Set());
      for (const b of opts) {
        if (b !== a) p2Neighbors.get(a).add(b);
      }
    }
  }

  const prepared = p1List.map((item) => ({
    id: String(item.id),
    unit: Number(item.unit) || 0,
    answer: String(item.answer || '').trim(),
    ansLower: String(item.answer || '').trim().toLowerCase(),
    defLower: String(item.def || '').trim().toLowerCase(),
    pos: inferPart1Pos(item),
  }));

  for (const a of prepared) {
    const scored = [];
    const p2Set = p2Neighbors.get(a.ansLower);
    for (const b of prepared) {
      if (b.id === a.id || b.ansLower === a.ansLower || b.defLower === a.defLower) continue;
      const maxLen = Math.max(a.ansLower.length, b.ansLower.length) || 1;
      const dist = levenshtein(a.ansLower, b.ansLower);
      const sim = 1 - dist / maxLen;
      const pref = sharedPrefixLen(a.ansLower, b.ansLower);
      const suf = sharedSuffixLen(a.ansLower, b.ansLower);
      const samePos = a.pos === b.pos;
      const sameUnit = a.unit === b.unit;
      const inSameP2 = !!(p2Set && p2Set.has(b.ansLower));

      let score = sim * 100;
      if (pref >= 3) score += pref * 6;
      if (suf >= 3) score += suf * 3;
      if (inSameP2) score += 45;
      if (sameUnit) score += 8;
      // Strongly prefer same-POS lookalikes so distractor selectors get hard same-POS twins first
      if (samePos) score += 35;

      if (sim >= 0.45 || pref >= 3 || inSameP2 || (samePos && (sim >= 0.30 || pref >= 2 || suf >= 2))) {
        scored.push({ id: b.id, score, samePos });
      }
    }
    scored.sort((x, y) => Number(y.samePos) - Number(x.samePos) || y.score - x.score || x.id.localeCompare(y.id));
    p1Meta[a.id] = {
      pos: a.pos,
      unit: a.unit,
      answer: a.answer,
      lookalikes: scored.slice(0, 8).map((x) => x.id),
    };
  }

  return p1Meta;
}

function buildDrillToMemoMap(bank, memo) {
  const drillToMemo = {};
  const addLink = (qid, mid) => {
    if (!qid || !mid) return;
    if (!drillToMemo[qid]) drillToMemo[qid] = [];
    if (!drillToMemo[qid].includes(mid)) drillToMemo[qid].push(mid);
  };

  const memoGroups = {};
  for (const sec of memo?.sections || []) {
    if (sec.id === 'order') continue;
    for (const grp of sec.groups || []) {
      memoGroups[grp.id] = grp.items || [];
    }
  }

  // 1. Part I: match by answer word in memo back ("word（中文）")
  const memoP1ByWord = new Map();
  for (const gid of ['g_p1_u1', 'g_p1_u3', 'g_p1_u5']) {
    for (const it of memoGroups[gid] || []) {
      const w = String(it.back || '').split(/[（(]/)[0].trim().toLowerCase();
      if (w) {
        if (!memoP1ByWord.has(w)) memoP1ByWord.set(w, []);
        memoP1ByWord.get(w).push(it.id);
      }
    }
  }
  for (const q of bank?.part1 || []) {
    const w = String(q.answer || '').trim().toLowerCase();
    for (const mid of memoP1ByWord.get(w) || []) addLink(String(q.id), mid);
  }

  // 2. Part II: odd / grp / app
  const memoP2OddIds = new Set((memoGroups.g_p2_odd || []).map((it) => it.id));
  const memoP2GrpIds = new Set((memoGroups.g_p2_grp || []).map((it) => it.id));
  const memoP2AppByTag = new Map();
  const memoP2AppByWord = new Map();
  for (const it of memoGroups.g_p2_app || []) {
    const tag = String(it.tag || '').trim().toLowerCase();
    if (tag) memoP2AppByTag.set(tag, it.id);
    const wMatch = String(it.back || '').match(/正式词：\s*([A-Za-z][A-Za-z -]*)/);
    if (wMatch) memoP2AppByWord.set(wMatch[1].trim().toLowerCase(), it.id);
  }
  for (const q of bank?.part2 || []) {
    const qid = String(q.id);
    if (qid.startsWith('p2_odd_')) {
      const mid = `m_${qid}`;
      if (memoP2OddIds.has(mid)) addLink(qid, mid);
    } else if (qid.startsWith('p2_grp_')) {
      const mid = `m_${qid}`;
      if (memoP2GrpIds.has(mid)) addLink(qid, mid);
    } else if (qid.startsWith('p2_app_')) {
      const srcTag = String(q.source || '').trim().toLowerCase();
      if (memoP2AppByTag.has(srcTag)) {
        addLink(qid, memoP2AppByTag.get(srcTag));
      } else {
        for (const s of q.syns || []) {
          const mid = memoP2AppByWord.get(String(s).trim().toLowerCase());
          if (mid) addLink(qid, mid);
        }
      }
    }
  }

  // 3. Part III: Colloc + Unit sentences + P180
  const memoCollocList = (memoGroups.g_p3_colloc || []).map((it) => {
    const mBad = String(it.front || '').match(/❌\s*严禁错搭：\s*([^\s(（|]+(?:\s+[a-z]+)?)/i);
    return {
      id: it.id,
      frontLower: String(it.front || '').toLowerCase(),
      badLower: mBad ? mBad[1].trim().toLowerCase() : '',
    };
  });

  const memoSentByTag = new Map();
  const memoP180Sent = [];
  for (const it of memoGroups.g_p3_sent || []) {
    const tag = String(it.tag || '').trim();
    if (tag) memoSentByTag.set(tag, it.id);
    if (tag.startsWith('P180')) {
      const backWords = String(it.back || '')
        .split('/')
        .map((s) => s.trim().toLowerCase())
        .filter(Boolean);
      memoP180Sent.push({ id: it.id, backWords, frontLower: String(it.front || '').toLowerCase() });
    }
  }

  for (const q of bank?.part3 || []) {
    const qid = String(q.id);
    const src = String(q.source || '').trim();
    if (src.startsWith('Colloc')) {
      const ansLower = String(q.answer || '').trim().toLowerCase();
      const anchorMatch = String(q.sentence || '').match(/"([^"]+)"/);
      const anchorLower = anchorMatch ? anchorMatch[1].trim().toLowerCase() : '';
      let matched = memoCollocList.find(
        (c) => c.badLower === ansLower && (!anchorLower || c.frontLower.includes(anchorLower))
      );
      if (!matched) {
        matched = memoCollocList.find((c) => c.frontLower.includes(ansLower) && (!anchorLower || c.frontLower.includes(anchorLower)));
      }
      if (matched) addLink(qid, matched.id);
    } else if (src.startsWith('P180')) {
      const ansLower = String(q.answer || '').trim().toLowerCase();
      const sentPrefix = String(q.sentence || '')
        .toLowerCase()
        .replace(/_{2,}/g, '')
        .replace(/[^a-z ]/g, ' ')
        .trim()
        .slice(0, 24);
      let matched = memoP180Sent.find(
        (m) => m.backWords.includes(ansLower) && (!sentPrefix || m.frontLower.includes(sentPrefix.slice(0, 14)))
      );
      if (!matched) matched = memoP180Sent.find((m) => m.backWords.includes(ansLower));
      if (matched) addLink(qid, matched.id);
    } else {
      const baseTag = src.replace(/[ab]$/, '');
      const mid = memoSentByTag.get(baseTag) || memoSentByTag.get(src);
      if (mid) addLink(qid, mid);
    }
  }

  return drillToMemo;
}

function buildCrossPartIndex(bank, memo) {
  const p1ByStem = new Map();
  const p2ByStem = new Map();
  const p3ByStem = new Map();
  const p4ByStem = new Map();
  const p5ByStem = new Map();
  const p6ByStem = new Map();

  for (const q of bank?.part1 || []) {
    const st = stemWord(q.answer);
    if (st.length >= 4 && !STOP_STEMS.has(st)) {
      if (!p1ByStem.has(st)) {
        p1ByStem.set(st, { id: String(q.id), word: q.answer, zh: q.zh, unit: q.unit });
      }
    }
  }

  for (const q of bank?.part2 || []) {
    const syns = (q.syns || []).join(' / ');
    for (const opt of q.options || []) {
      const st = stemWord(opt);
      if (st.length >= 4 && !STOP_STEMS.has(st)) {
        if (!p2ByStem.has(st)) {
          p2ByStem.set(st, {
            id: String(q.id),
            word: opt,
            text: syns ? `${syns} (剔除 ${q.answer})` : `${(q.options || []).join(' / ')}`,
          });
        }
      }
    }
  }

  for (const q of bank?.part3 || []) {
    const ans = String(q.answer || '').trim();
    const st = stemWord(ans);
    if (st.length >= 4 && !STOP_STEMS.has(st) && !q.source?.startsWith('Colloc')) {
      if (!p3ByStem.has(st)) {
        const filled = String(q.sentence || '').replace(/_{2,}/g, ans);
        const snippet = filled.length > 64 ? `${filled.slice(0, 61)}…` : filled;
        p3ByStem.set(st, { id: String(q.id), source: q.source, word: ans, text: `${q.source}: ${snippet}` });
      }
    }
  }

  (bank?.part4 || []).forEach((passage, idx) => {
    const allText = [...(passage.paragraphs || []), ...(passage.questions || []).map((q) => `${q.prompt} ${(q.options || []).join(' ')}`)].join(' ');
    for (const st of extractEnglishStems(allText)) {
      if (!p4ByStem.has(st)) {
        p4ByStem.set(st, { idx, text: `Passage ${idx + 1} 阅读高频词` });
      }
    }
  });

  // Part V (24 sentences) & Part VI (3 model summaries) from memo
  for (const sec of memo?.sections || []) {
    if (sec.id === 'part5') {
      for (const grp of sec.groups || []) {
        if (grp.id !== 'g_p5_sent') continue;
        for (const it of grp.items || []) {
          const tag = String(it.tag || '').split('·')[0].trim();
          const swaps = String(it.note || '').match(/[A-Za-z][A-Za-z -]{1,28}→[A-Za-z][A-Za-z -]{1,28}/g) || [];
          const stems = new Set([...extractEnglishStems(it.front), ...extractEnglishStems(it.back)]);
          for (const st of stems) {
            if (p5ByStem.has(st)) continue;
            const matchedSwap = swaps.find((sw) => extractEnglishStems(sw).has(st));
            p5ByStem.set(st, {
              id: it.id,
              text: matchedSwap ? `${tag}: ${matchedSwap}` : `${tag} 改写原句高频词`,
            });
          }
        }
      }
    } else if (sec.id === 'part6') {
      for (const grp of sec.groups || []) {
        if (grp.id !== 'g_p6_essay') continue;
        (grp.items || []).forEach((it, idx) => {
          for (const st of extractEnglishStems(it.back)) {
            if (!p6ByStem.has(st)) {
              p6ByStem.set(st, { id: it.id, text: `Summary 范文 ${idx + 1} 用词` });
            }
          }
        });
      }
    }
  }

  function makeEntry(ownPart, candidateWords) {
    let best = null;
    for (const raw of candidateWords) {
      const st = stemWord(raw);
      if (st.length < 4 || STOP_STEMS.has(st)) continue;
      const parts = [ownPart];
      const links = [];

      if (ownPart !== 'P1' && p1ByStem.has(st)) {
        const hit = p1ByStem.get(st);
        parts.push('P1');
        links.push({ part: 'P1', label: `Part I U${hit.unit}`, text: `${hit.word}（${hit.zh}）` });
      }
      if (ownPart !== 'P2' && p2ByStem.has(st)) {
        const hit = p2ByStem.get(st);
        parts.push('P2');
        links.push({ part: 'P2', label: 'Part II 同义', text: hit.text });
      }
      if (ownPart !== 'P3' && p3ByStem.has(st)) {
        const hit = p3ByStem.get(st);
        parts.push('P3');
        links.push({ part: 'P3', label: 'Part III 单句', text: hit.text });
      }
      if (p5ByStem.has(st)) {
        const hit = p5ByStem.get(st);
        parts.push('P5');
        links.push({ part: 'P5', label: 'Part V 改写', text: hit.text });
      }
      if (p4ByStem.has(st)) {
        const hit = p4ByStem.get(st);
        parts.push('P4');
        links.push({ part: 'P4', label: 'Part IV 阅读', text: hit.text });
      }
      if (p6ByStem.has(st)) {
        const hit = p6ByStem.get(st);
        parts.push('P6');
        links.push({ part: 'P6', label: 'Part VI 摘要', text: hit.text });
      }

      const uniqueParts = [...new Set(parts)].sort();
      const entry = {
        score: uniqueParts.length,
        parts: uniqueParts,
        links: links.slice(0, 3),
      };
      if (!best || entry.score > best.score) best = entry;
    }
    return best || { score: 1, parts: [ownPart], links: [] };
  }

  const crossPart = {};
  for (const q of bank?.part1 || []) {
    crossPart[String(q.id)] = makeEntry('P1', [q.answer]);
  }
  for (const q of bank?.part2 || []) {
    crossPart[String(q.id)] = makeEntry('P2', [...(q.syns || []), q.answer]);
  }
  for (const q of bank?.part3 || []) {
    crossPart[String(q.id)] = makeEntry('P3', [q.answer]);
  }
  return crossPart;
}

export function buildBankIndex(bank, memo) {
  const p1 = (bank?.part1 || []).map((x) => ({
    id: String(x.id),
    unit: String(x.unit),
  }));
  const p2 = (bank?.part2 || []).map((x) => {
    const id = String(x.id);
    return {
      id,
      bucket: id.startsWith('p2_odd') ? 'odd' : id.startsWith('p2_app') ? 'app' : 'grp',
    };
  });
  const p3 = (bank?.part3 || []).map((x) => ({
    id: String(x.id),
    prefix: extractP3Prefix(x.source),
  }));
  const p4Imrd = {};
  const p4 = (bank?.part4 || []).map((p, idx) => {
    const questionIds = [];
    for (const q of p.questions || []) {
      const qid = String(q.id);
      questionIds.push(qid);
      p4Imrd[qid] = normalizeP4ImrdBucket(q.type);
    }
    return {
      idx,
      id: String(p.id || `r${idx + 1}`),
      title: String(p.title || `Passage ${idx + 1}`).slice(0, 80),
      ...(p.shortLabel ? { shortLabel: String(p.shortLabel).slice(0, 40) } : {}),
      ...(Array.isArray(p.paraRoles) && p.paraRoles.length
        ? { paraRoles: p.paraRoles.map((r) => String(r).slice(0, 24)) }
        : {}),
      questionIds,
    };
  });

  const memoSections = {};
  for (const sec of memo?.sections || []) {
    // Exclude navigation-only 'order' guide cards from mastery totals
    if (String(sec.id) === 'order') continue;
    const ids = [];
    const activeTargetIds = [];
    for (const grp of sec.groups || []) {
      for (const it of grp.items || []) {
        if (!it?.id) continue;
        const mid = String(it.id);
        ids.push(mid);
        if (sec.id === 'part5' && grp.id === 'g_p5_sent') {
          activeTargetIds.push(mid);
        } else if (sec.id === 'part6' && (mid.includes('tpl_a') || mid.includes('tpl_b') || mid.includes('essay'))) {
          activeTargetIds.push(mid);
        }
      }
    }
    memoSections[String(sec.id)] = {
      id: String(sec.id),
      shortLabel: String(sec.shortLabel || sec.id),
      ids,
      ...(activeTargetIds.length ? { activeTargetIds } : {}),
    };
  }

  const p1Meta = buildP1Meta(bank);
  const crossPart = buildCrossPartIndex(bank, memo);
  const drillToMemo = buildDrillToMemoMap(bank, memo);

  return {
    p1,
    p2,
    p3,
    p4,
    memoSections,
    p1Meta,
    crossPart,
    drillToMemo,
    p4Imrd,
  };
}

export function getProficiencyTier(score, started = true) {
  if (!started || score <= 0) {
    return { code: '--', label: '未启动', level: 'unstarted', colorVar: 'var(--muted)' };
  }
  if (score >= 85) {
    return { code: 'S', label: '考场稳拿', level: 'strong', colorVar: 'var(--success)' };
  }
  if (score >= 70) {
    return { code: 'A', label: '熟练冲高', level: 'strong', colorVar: 'var(--primary)' };
  }
  if (score >= 50) {
    return { code: 'B', label: '初步掌握', level: 'growing', colorVar: 'var(--primary)' };
  }
  if (score >= 25) {
    return { code: 'C', label: '薄弱待补', level: 'weak', colorVar: 'var(--warning)' };
  }
  return { code: 'D', label: '起步攻坚', level: 'weak', colorVar: 'var(--error)' };
}

function toIdSet(input) {
  const s = new Set();
  if (Array.isArray(input)) {
    for (const v of input) {
      if (typeof v === 'string' && v.trim()) s.add(v.trim());
    }
  } else if (input && typeof input === 'object') {
    for (const [k, v] of Object.entries(input)) {
      if (v) s.add(k);
    }
  }
  return s;
}

function normalizeMistakes(input, mistakeTimestamps = {}) {
  const arr = Array.isArray(input) ? input : Object.values(input || {});
  const out = [];
  for (const m of arr) {
    if (!m || typeof m !== 'object') continue;
    const qid = String(m.questionId || m.id || '').trim();
    if (!qid) continue;
    const tsRaw = mistakeTimestamps?.[qid] ?? m.updatedAtMs ?? (m.updatedAt?.seconds ? m.updatedAt.seconds * 1000 : 0);
    const updatedAtMs = Number.isFinite(Number(tsRaw)) && Number(tsRaw) > 0 ? Math.trunc(Number(tsRaw)) : 0;
    out.push({
      questionId: qid,
      part: ['p1', 'p2', 'p3', 'p4'].includes(m.part) ? m.part : 'p1',
      meta: String(m.meta || '').slice(0, 120),
      prompt: String(m.prompt || '').slice(0, 260),
      answer: String(m.answer || '').slice(0, 120),
      wrongCount: Math.max(1, Math.min(999, Math.trunc(Number(m.wrongCount) || 1))),
      updatedAtMs,
    });
  }
  return out;
}

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

function sanitizeFiniteNonNeg(val, max = 1000000) {
  const n = Number(val);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.min(max, Math.trunc(n));
}

function sanitizePartProgress(rawCorrect, rawTotal) {
  const total = sanitizeFiniteNonNeg(rawTotal);
  const correct = Math.min(total, sanitizeFiniteNonNeg(rawCorrect));
  return { correct, total };
}

function computeDefaultDaysLeft(now = new Date()) {
  const examUtc = Date.UTC(2027, 0, 4);
  const d = now instanceof Date ? now : new Date(now);
  const todayUtc = Number.isNaN(d.getTime())
    ? Date.UTC(2027, 0, 2)
    : Date.UTC(d.getFullYear(), d.getMonth(), d.getDate());
  const diffDays = Math.round((examUtc - todayUtc) / 86400000);
  return Math.max(0, Math.min(365, diffDays));
}

// Estimated minutes per remaining item for realistic 4-day sprint ROI (score-per-minute)
const MINS_PER_ITEM = {
  p1: 0.5,
  p2: 0.52,
  p3: 0.56,
  p4: 2.0,
  p5: 2.0,
  p6: 5.5,
};

export function analyzeProficiency(rawInput, catalog) {
  const progress = rawInput?.progress && typeof rawInput.progress === 'object' && !Array.isArray(rawInput.progress)
    ? rawInput.progress
    : {};
  const drillSet = toIdSet(rawInput?.drillMasteredIds ?? rawInput?.drillMastered);
  const rawUncertainSet = toIdSet(rawInput?.drillUncertainIds ?? rawInput?.drillUncertain);
  const uncertainSet = new Set([...rawUncertainSet].filter((id) => !drillSet.has(id)));
  const memoSet = toIdSet(rawInput?.memoMasteredIds ?? rawInput?.memoMastered);
  const starSet = toIdSet(rawInput?.memoStarredIds ?? rawInput?.memoStarred);
  const p5ActiveSet = toIdSet(rawInput?.p5ActiveIds);
  const p6ActiveSet = toIdSet(rawInput?.p6ActiveIds);
  const mistakeTimestamps =
    rawInput?.mistakeTimestamps && typeof rawInput.mistakeTimestamps === 'object' ? rawInput.mistakeTimestamps : {};
  const mistakes = normalizeMistakes(rawInput?.mistakes, mistakeTimestamps);
  const examAttempts = Array.isArray(rawInput?.examAttempts)
    ? rawInput.examAttempts.filter((a) => a && typeof a === 'object' && !Array.isArray(a))
    : [];
  const examAttemptTimestamps = Array.isArray(rawInput?.examAttemptTimestamps) ? rawInput.examAttemptTimestamps : [];
  const memoDailyCount = sanitizeFiniteNonNeg(rawInput?.memoDailyCount, 5000);
  const drillSrsDueCount = sanitizeFiniteNonNeg(rawInput?.drillSrsDueCount, 5000);
  const todayDoneCount = sanitizeFiniteNonNeg(
    rawInput?.todayDoneCount !== undefined ? rawInput.todayDoneCount : memoDailyCount,
    5000
  );
  const daysLeft =
    rawInput?.daysToExam !== undefined && rawInput?.daysToExam !== null && Number.isFinite(Number(rawInput.daysToExam))
      ? Math.max(0, Math.min(365, Math.trunc(Number(rawInput.daysToExam))))
      : computeDefaultDaysLeft();

  const mistakeByQid = new Map();
  const mistakesByPart = { p1: [], p2: [], p3: [], p4: [] };
  for (const m of mistakes) {
    mistakeByQid.set(m.questionId, m);
    if (mistakesByPart[m.part]) mistakesByPart[m.part].push(m);
  }

  const p1Items = catalog?.p1 || [];
  const p2Items = catalog?.p2 || [];
  const p3Items = catalog?.p3 || [];
  const p4Passages = catalog?.p4 || [];
  const p4Ids = p4Passages.flatMap((p) => p.questionIds || []);
  const p4Imrd = catalog?.p4Imrd || {};
  const memoSecs = catalog?.memoSections || {};
  const drillToMemo = catalog?.drillToMemo || {};

  function memoStatsFor(secId) {
    const sec = memoSecs[secId];
    if (!sec || !sec.ids.length) return { mastered: 0, total: 0, pct: 0, activeTargetIds: [] };
    let mastered = 0;
    for (const id of sec.ids) {
      if (memoSet.has(id)) mastered += 1;
    }
    return {
      mastered,
      total: sec.ids.length,
      pct: Math.round((mastered / sec.ids.length) * 100),
      activeTargetIds: Array.isArray(sec.activeTargetIds) && sec.activeTargetIds.length ? sec.activeTargetIds : sec.ids,
    };
  }

  const p1Prog = sanitizePartProgress(progress.p1Correct, progress.p1Total);
  const p2Prog = sanitizePartProgress(progress.p2Correct, progress.p2Total);
  const p3Prog = sanitizePartProgress(progress.p3Correct, progress.p3Total);
  const p4Prog = sanitizePartProgress(progress.p4Correct, progress.p4Total);

  // Objective part specs matching the real exam weights (70 pts total)
  const objSpecs = [
    {
      key: 'p1',
      name: 'Part I · 英英释义',
      shortName: 'Part I 释义',
      weight: 15,
      ids: p1Items.map((x) => x.id),
      correct: p1Prog.correct,
      total: p1Prog.total,
      memoKey: 'part1',
    },
    {
      key: 'p2',
      name: 'Part II · 非同义词',
      shortName: 'Part II 非同义',
      weight: 10,
      ids: p2Items.map((x) => x.id),
      correct: p2Prog.correct,
      total: p2Prog.total,
      memoKey: 'part2',
    },
    {
      key: 'p3',
      name: 'Part III · 单句与搭配',
      shortName: 'Part III 搭配',
      weight: 15,
      ids: p3Items.map((x) => x.id),
      correct: p3Prog.correct,
      total: p3Prog.total,
      memoKey: 'part3',
    },
    {
      key: 'p4',
      name: 'Part IV · 学术阅读',
      shortName: 'Part IV 阅读',
      weight: 30,
      ids: p4Ids,
      correct: p4Prog.correct,
      total: p4Prog.total,
      memoKey: 'part4',
    },
  ];

  const parts = [];
  let objMasteredTotal = 0;
  let objUncertainTotal = 0;
  let objBankTotal = 0;
  let totalAnswered = 0;
  let totalCorrect = 0;
  let estimated70 = 0;

  for (const sp of objSpecs) {
    const bankCount = sp.ids.length;
    let mastered = 0;
    let uncertainCount = 0;
    for (const id of sp.ids) {
      if (drillSet.has(id)) mastered += 1;
      else if (uncertainSet.has(id)) uncertainCount += 1;
    }
    objMasteredTotal += mastered;
    objUncertainTotal += uncertainCount;
    objBankTotal += bankCount;
    totalAnswered += sp.total;
    totalCorrect += sp.correct;

    const coveragePct = bankCount ? Math.round((mastered / bankCount) * 100) : 0;
    const rawAccPct = sp.total > 0 ? Math.round((sp.correct / sp.total) * 100) : 0;
    // Bayesian smoothing so 1/1 does not falsely read as 100% mastery
    const smoothedAcc = sp.total > 0 ? (sp.correct + 1.5) / (sp.total + 3) : 0;
    const smoothedAccPct = Math.round(smoothedAcc * 100);
    const ms = memoStatsFor(sp.memoKey);
    const partMistakes = mistakesByPart[sp.key] || [];
    const mistakeCount = partMistakes.length;
    const mistakeHits = partMistakes.reduce((a, m) => a + m.wrongCount, 0);

    const started = sp.total > 0 || mastered > 0 || uncertainCount > 0 || ms.mastered > 0;
    let proficiency = 0;
    if (started) {
      const accComponent = sp.total > 0 ? smoothedAccPct : Math.min(75, coveragePct);
      const penalty = Math.min(
        26,
        mistakeCount * 1.4 + Math.max(0, mistakeHits - mistakeCount) * 2.2 + uncertainCount * 1.1
      );
      proficiency = clamp(
        Math.round(coveragePct * 0.45 + accComponent * 0.45 + ms.pct * 0.1 - penalty),
        1,
        100
      );
    }

    // Realistic predicted score out of this part's exam weight (discounted slightly for uncertain guesses)
    let estScore = 0;
    if (sp.total > 0) {
      const effectiveRate = Math.max(smoothedAcc, (coveragePct / 100) * 0.78);
      const uncertainDiscount = bankCount ? Math.min(0.18, (uncertainCount / bankCount) * 0.45) : 0;
      estScore = sp.weight * clamp(effectiveRate - uncertainDiscount, 0, 1);
    } else if (mastered > 0) {
      estScore = sp.weight * clamp((coveragePct / 100) * 0.82, 0, 1);
    }
    estimated70 += estScore;

    const remItems = Math.max(0, bankCount - mastered);
    const mPerItem = MINS_PER_ITEM[sp.key] || 0.5;
    // Include unresolved mistakes & uncertain items in effort so nearly-finished parts with high mistakes do not falsely outrank untouched 30-pt sections
    const baseWorkItems = sp.key === 'p4'
      ? Math.min(remItems, 15) + Math.max(0, remItems - 15) * 0.35
      : remItems;
    const estMins = Math.max(10, Math.max(1, baseWorkItems) * mPerItem + mistakeCount * 0.5 + uncertainCount * 0.5);
    const expectedGain = sp.weight * ((100 - proficiency) / 100);
    const ptsPerMin = Number((expectedGain / estMins).toFixed(2));

    const tier = getProficiencyTier(proficiency, started);
    let statusText = '尚未开始，建议尽快破零';
    if (started) {
      if (mistakeCount >= 6 && rawAccPct < 65) {
        statusText = `错题积压 ${mistakeCount} 题且正确率 ${rawAccPct}%，需先清错题`;
      } else if (uncertainCount >= 3) {
        statusText = `有 ${uncertainCount} 题属蒙对/看提示答对，建议尽快裸考复测防虚假掌握`;
      } else if (coveragePct < 30 && sp.total > 0) {
        statusText = `已刷覆盖率 ${coveragePct}%，正确率 ${rawAccPct}%，继续扩面`;
      } else if (rawAccPct > 0 && rawAccPct < 65) {
        statusText = `正确率 ${rawAccPct}% 偏低，建议点题干中文提示结合词义巩固`;
      } else if (proficiency >= 80) {
        statusText = `熟练度稳固（覆盖 ${coveragePct}% · 正确率 ${rawAccPct || coveragePct}%）`;
      } else {
        statusText = `稳步提升中（覆盖 ${coveragePct}%，剩 ${Math.max(0, bankCount - mastered)} 题待攻克）`;
      }
    }

    parts.push({
      key: sp.key,
      name: sp.name,
      shortName: sp.shortName,
      weight: sp.weight,
      kind: 'objective',
      proficiency,
      tier,
      mastered,
      uncertainCount,
      total: bankCount,
      coveragePct,
      answered: sp.total,
      correct: sp.correct,
      accPct: rawAccPct,
      smoothedAccPct,
      memoMastered: ms.mastered,
      memoTotal: ms.total,
      memoCoveragePct: ms.pct,
      mistakeCount,
      mistakeHits,
      estScore: Number(estScore.toFixed(1)),
      ptsPerMin,
      statusText,
      action: { type: 'drill', part: sp.key, filter: 'all', label: started ? '去强化' : '去破零' },
    });
  }

  // Subjective Parts V (15%) & VI (15%) gated on active workbench completion:
  // Passive-only memo check-off caps proficiency at 65% (~9.8/15); active workbench unlocks full 100% (15/15).
  const subjSpecs = [
    {
      key: 'p5',
      name: 'Part V · 句子改写',
      shortName: 'Part V 改写',
      weight: 15,
      memoKey: 'part5',
      activeSet: p5ActiveSet,
    },
    {
      key: 'p6',
      name: 'Part VI · 摘要写作',
      shortName: 'Part VI 摘要',
      weight: 15,
      memoKey: 'part6',
      activeSet: p6ActiveSet,
    },
  ];

  let subjEst = 0;
  let p5ActiveMastered = 0;
  let p5ActiveTotal = 0;
  let p6ActiveMastered = 0;
  let p6ActiveTotal = 0;

  for (const sp of subjSpecs) {
    const ms = memoStatsFor(sp.memoKey);
    const targetIds = ms.activeTargetIds || [];
    const activeTotal = targetIds.length || ms.total;
    const targetSet = new Set(targetIds);
    let activeMastered = 0;
    for (const aid of sp.activeSet) {
      if (!targetSet.size || targetSet.has(aid) || memoSecs[sp.memoKey]?.ids?.includes(aid)) {
        activeMastered += 1;
      }
    }
    activeMastered = Math.min(activeTotal, activeMastered);
    const activePct = activeTotal > 0 ? Math.round((activeMastered / activeTotal) * 100) : 0;

    if (sp.key === 'p5') {
      p5ActiveMastered = activeMastered;
      p5ActiveTotal = activeTotal;
    } else {
      p6ActiveMastered = activeMastered;
      p6ActiveTotal = activeTotal;
    }

    const started = ms.mastered > 0 || activeMastered > 0;
    // Active completions also count toward baseline familiarity so 100% active => 100% proficiency (15/15)
    const effectiveBasePct = Math.max(ms.pct, activePct);
    const proficiency = started ? clamp(Math.round(effectiveBasePct * 0.65 + activePct * 0.35), 1, 100) : 0;
    const passiveCapApplied = ms.pct >= 65 && activePct < 100;
    const estScore = started ? sp.weight * clamp(proficiency / 100, 0, 1) : 0;
    subjEst += estScore;

    const remItems = Math.max(1, ms.total - Math.max(ms.mastered, activeMastered));
    const estMins = Math.max(10, remItems * (MINS_PER_ITEM[sp.key] || 2.0));
    const expectedGain = sp.weight * ((100 - proficiency) / 100);
    const ptsPerMin = Number((expectedGain / estMins).toFixed(2));

    const tier = getProficiencyTier(proficiency, started);
    let statusText = `背诵清单 0/${ms.total}，高性价比提分项`;
    if (started) {
      if (activePct >= 80) {
        statusText = `实战工坊已完成 ${activeMastered}/${activeTotal}（背诵 ${ms.mastered}/${ms.total}），考场稳拿`;
      } else if (passiveCapApplied) {
        statusText = `仅勾选背诵（上限 65%），完成实战工坊 (${activeMastered}/${activeTotal}) 可解锁满额 15 分`;
      } else {
        statusText = `已背 ${ms.mastered}/${ms.total} · 实战工坊 ${activeMastered}/${activeTotal}，建议边练边背`;
      }
    }

    parts.push({
      key: sp.key,
      name: sp.name,
      shortName: sp.shortName,
      weight: sp.weight,
      kind: 'subjective',
      proficiency,
      tier,
      mastered: ms.mastered,
      uncertainCount: 0,
      total: ms.total,
      coveragePct: ms.pct,
      activeMastered,
      activeTotal,
      activePct,
      passiveCapApplied,
      answered: 0,
      correct: 0,
      accPct: 0,
      smoothedAccPct: 0,
      memoMastered: ms.mastered,
      memoTotal: ms.total,
      memoCoveragePct: ms.pct,
      mistakeCount: 0,
      mistakeHits: 0,
      estScore: Number(estScore.toFixed(1)),
      ptsPerMin,
      statusText,
      action: { type: 'memo', secId: sp.memoKey, label: started ? '去实战工坊' : '去背+实战' },
    });
  }

  // Fine-grained unit / sub-topic heatmap
  const units = [];

  function pushObjectiveUnit(id, part, partLabel, label, qIds, action) {
    const total = qIds.length;
    if (!total) return;
    let mastered = 0;
    let uncertainCount = 0;
    let mistakeCount = 0;
    let mistakeHits = 0;
    for (const qid of qIds) {
      if (drillSet.has(qid)) mastered += 1;
      else if (uncertainSet.has(qid)) uncertainCount += 1;
      const m = mistakeByQid.get(qid);
      if (m) {
        mistakeCount += 1;
        mistakeHits += m.wrongCount;
      }
    }
    const coveragePct = Math.round((mastered / total) * 100);
    const started = mastered > 0 || mistakeCount > 0 || uncertainCount > 0;
    const penalty = Math.min(
      40,
      mistakeCount * 4 + Math.max(0, mistakeHits - mistakeCount) * 4 + uncertainCount * 2.5
    );
    const proficiency = started ? clamp(Math.round(coveragePct - penalty * 0.6), 1, 100) : 0;
    const tier = getProficiencyTier(proficiency, started);
    units.push({
      id,
      part,
      partLabel,
      label,
      mastered,
      uncertainCount,
      total,
      coveragePct,
      mistakeCount,
      mistakeHits,
      proficiency,
      level: tier.level,
      tier,
      action,
    });
  }

  // Part I units
  const p1Units = [...new Set(p1Items.map((x) => x.unit))].sort((a, b) => Number(a) - Number(b));
  for (const u of p1Units) {
    const ids = p1Items.filter((x) => x.unit === u).map((x) => x.id);
    pushObjectiveUnit(`p1_u${u}`, 'p1', 'Part I', `Unit ${u}`, ids, {
      type: 'drill',
      part: 'p1',
      filter: u,
    });
  }

  // Part II buckets (odd / grp / app)
  const p2OddIds = p2Items.filter((x) => x.bucket === 'odd').map((x) => x.id);
  const p2GrpIds = p2Items.filter((x) => x.bucket === 'grp').map((x) => x.id);
  const p2AppIds = p2Items.filter((x) => x.bucket === 'app').map((x) => x.id);
  if (p2OddIds.length) {
    pushObjectiveUnit('p2_odd', 'p2', 'Part II', '原书非同义', p2OddIds, {
      type: 'drill',
      part: 'p2',
      filter: 'odd',
    });
  }
  if (p2GrpIds.length) {
    pushObjectiveUnit('p2_grp', 'p2', 'Part II', '同义词群混测', p2GrpIds, {
      type: 'drill',
      part: 'p2',
      filter: 'grp',
    });
  }
  if (p2AppIds.length) {
    pushObjectiveUnit('p2_app', 'p2', 'Part II', 'Appendix I 正式词', p2AppIds, {
      type: 'drill',
      part: 'p2',
      filter: 'app',
    });
  }

  // Part III prefixes
  const p3Prefs = [...new Set(p3Items.map((x) => x.prefix).filter(Boolean))];
  for (const pref of p3Prefs) {
    const ids = p3Items.filter((x) => x.prefix === pref).map((x) => x.id);
    pushObjectiveUnit(`p3_${pref}`, 'p3', 'Part III', p3UnitLabel(pref), ids, {
      type: 'drill',
      part: 'p3',
      filter: pref,
    });
  }

  // Part IV passages (supports 3 or 6+ passages and optional shortLabel)
  for (const p of p4Passages) {
    const pLabel = p.shortLabel ? `Passage ${p.idx + 1} · ${p.shortLabel}` : `Passage ${p.idx + 1}`;
    pushObjectiveUnit(`p4_p${p.idx}`, 'p4', 'Part IV', pLabel, p.questionIds, {
      type: 'reading',
      readingIdx: p.idx,
    });
  }

  // Part IV 7-bucket IMRD reading skill diagnosis
  const imrdBucketsMap = new Map();
  for (const qid of p4Ids) {
    const bucket = p4Imrd[qid] || 'General';
    if (!imrdBucketsMap.has(bucket)) {
      imrdBucketsMap.set(bucket, {
        bucket,
        label: IMRD_LABELS[bucket] || bucket,
        total: 0,
        mastered: 0,
        uncertain: 0,
        mistakes: 0,
        mistakeHits: 0,
      });
    }
    const entry = imrdBucketsMap.get(bucket);
    entry.total += 1;
    if (drillSet.has(qid)) entry.mastered += 1;
    else if (uncertainSet.has(qid)) entry.uncertain += 1;
    const m = mistakeByQid.get(qid);
    if (m) {
      entry.mistakes += 1;
      entry.mistakeHits += m.wrongCount;
    }
  }
  const imrdSkills = [...imrdBucketsMap.values()]
    .sort((a, b) => {
      const ia = IMRD_BUCKET_ORDER.indexOf(a.bucket);
      const ib = IMRD_BUCKET_ORDER.indexOf(b.bucket);
      return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib);
    })
    .map(({ mistakeHits, ...rest }) => {
      const hits = rest.mastered + rest.uncertain * 0.5;
      const denom = hits + mistakeHits;
      const accPct = denom > 0 ? Math.round((hits / denom) * 100) : 0;
      return { ...rest, accPct };
    });

  // Weighted overall proficiency (100% exam weighted) & objective proficiency (70% weighted)
  const overallScore = Math.round(parts.reduce((acc, p) => acc + (p.proficiency * p.weight) / 100, 0));
  const objParts = parts.filter((p) => p.kind === 'objective');
  const objWeightSum = objParts.reduce((a, p) => a + p.weight, 0) || 70;
  const objectiveProficiency = Math.round(
    objParts.reduce((acc, p) => acc + (p.proficiency * p.weight) / objWeightSum, 0)
  );

  // Memorization totals across all study sections (excluding 'order' guide cards)
  let memoMasteredTotal = 0;
  let memoTotal = 0;
  const allMirroredMemoIds = new Set();
  for (const mids of Object.values(drillToMemo)) {
    for (const mid of mids || []) allMirroredMemoIds.add(mid);
  }
  let nonMirroredRemainingMemo = 0;

  for (const [secId, sec] of Object.entries(memoSecs)) {
    if (secId === 'order') continue;
    memoTotal += sec.ids.length;
    for (const id of sec.ids) {
      if (memoSet.has(id)) {
        memoMasteredTotal += 1;
      } else if (!allMirroredMemoIds.has(id)) {
        nonMirroredRemainingMemo += 1;
      }
    }
  }

  const anyStarted =
    totalAnswered > 0 ||
    objMasteredTotal > 0 ||
    objUncertainTotal > 0 ||
    memoMasteredTotal > 0 ||
    p5ActiveMastered > 0 ||
    p6ActiveMastered > 0;
  const overallTier = getProficiencyTier(overallScore, anyStarted);

  // Stubborn mistakes sorted by wrongCount desc, then recency desc
  const stubbornMistakes = mistakes
    .slice()
    .sort(
      (a, b) =>
        b.wrongCount - a.wrongCount ||
        (b.updatedAtMs || 0) - (a.updatedAtMs || 0) ||
        a.questionId.localeCompare(b.questionId)
    )
    .slice(0, 8);
  const stubbornCount = mistakes.filter((m) => m.wrongCount >= 2).length;

  // Mock exam trajectory insights (sanitized against non-finite values)
  let mockInsights = null;
  if (examAttempts.length > 0) {
    const scores = examAttempts.map((a) => clamp(sanitizeFiniteNonNeg(a.totalScore, 70), 0, 70));
    const latest = examAttempts[0];
    const prev = examAttempts[1];
    const latestTotal = scores[0];
    const bestScore = Math.max(...scores);
    const avgScore = Number((scores.reduce((a, b) => a + b, 0) / scores.length).toFixed(1));
    const delta = prev ? latestTotal - scores[1] : null;
    const totalDur = examAttempts.reduce((a, x) => a + sanitizeFiniteNonNeg(x.durationSeconds, 86400), 0);
    const totalAns = examAttempts.reduce((a, x) => a + sanitizeFiniteNonNeg(x.answeredCount, 500), 0);
    const avgSecsPerQ = totalAns > 0 ? Math.round(totalDur / totalAns) : null;
    const ts0 = Number(examAttemptTimestamps[0] || 0);
    const latestAttemptTs = Number.isFinite(ts0) && ts0 > 0 ? Math.trunc(ts0) : null;

    const pRates = [
      { label: 'Part I', rate: sanitizeFiniteNonNeg(latest.part1Score, 15) / 15 },
      { label: 'Part II', rate: sanitizeFiniteNonNeg(latest.part2Score, 10) / 10 },
      { label: 'Part III', rate: sanitizeFiniteNonNeg(latest.part3Score, 15) / 15 },
      { label: 'Part IV', rate: sanitizeFiniteNonNeg(latest.part4Score, 30) / 30 },
    ].sort((a, b) => a.rate - b.rate);

    mockInsights = {
      count: examAttempts.length,
      latestScore: latestTotal,
      bestScore,
      avgScore,
      delta,
      avgSecsPerQ,
      weakestPartLabel: pRates[0]?.label || '',
      latestAttemptTs,
    };
  }

  // Countdown daily quota planner (aligned identically with computeCountdownPlan in src/modules/srs_sprint.js)
  const remainingObj = Math.max(0, objBankTotal - objMasteredTotal);
  const remainingMemo = Math.max(0, memoTotal - memoMasteredTotal);
  const uniqueRemaining = remainingObj + nonMirroredRemainingMemo;
  const remainingTotal = uniqueRemaining + drillSrsDueCount;
  let dailyTarget = 0;
  if (remainingTotal > 0 || todayDoneCount > 0) {
    const effectiveDays = Math.max(1, daysLeft);
    const baselineQuota = Math.ceil((uniqueRemaining + todayDoneCount) / effectiveDays) + drillSrsDueCount;
    const minUrgent = drillSrsDueCount + objUncertainTotal;
    const maxReasonable = remainingTotal + todayDoneCount;
    dailyTarget = Math.min(maxReasonable, Math.max(minUrgent, baselineQuota));
    if (remainingTotal > 0 && dailyTarget < 15) {
      dailyTarget = Math.min(maxReasonable, 15);
    }
  }
  const countdownPlan = {
    daysLeft,
    remainingObj,
    remainingMemo,
    dueCount: drillSrsDueCount,
    dailyTarget,
    todayDone: todayDoneCount,
  };

  // Generate Top 3 highest-ROI actionable study recommendations with untouched/<20% part diversity
  const candidates = [];

  if (drillSrsDueCount > 0) {
    candidates.push({
      category: 'review',
      roi: 120 + Math.min(25, drillSrsDueCount * 2),
      badge: `防遗忘到期 · ${drillSrsDueCount} 题`,
      title: `复习 ${drillSrsDueCount} 道今日到期防遗忘题`,
      reason: `这些题正处于 12–48 小时记忆衰减临界点，趁遗忘前裸考复测 1 次即可稳固晋级至考场锁定态。`,
      action: { type: 'srs-due', label: '⏰ 开始到期防遗忘复习 →' },
    });
  }

  if (objUncertainTotal >= 2) {
    candidates.push({
      category: 'review',
      roi: 112 + Math.min(24, objUncertainTotal * 2.5),
      badge: `防虚假掌握 · ${objUncertainTotal} 题待裸考`,
      title: `复测 ${objUncertainTotal} 道「蒙对 / 看提示」不稳题`,
      reason: `这些题上次靠猜、看过提示或模考标记存疑，考场最易失手；不看提示独立答对即可正式晋级。`,
      action: { type: 'uncertain-retest', label: '🎲 开始裸考复测 →' },
    });
  }

  if (mistakes.length >= 4 || stubbornCount >= 2) {
    candidates.push({
      category: 'review',
      roi: 108 + Math.min(26, mistakes.length * 1.5 + stubbornCount * 4),
      badge: stubbornCount > 0 ? `高频雷区 · ${stubbornCount} 题连错` : `错题积压 · ${mistakes.length} 题`,
      title: `优先清空 ${mistakes.length} 道未消化错题`,
      reason:
        stubbornCount > 0
          ? `其中 ${stubbornCount} 道题已错 2 次以上，按错次与近期错误专攻最容易止损提分。`
          : `先把做错过的题答对移出，避免考前在同类词上反复丢分。`,
      action: { type: 'mistake-hardest', label: '🔥 专攻高频错题' },
    });
  }

  // Score-per-minute ROI across all 6 exam parts: expectedGainPts / estMinutesRemaining (with mistake effort included)
  const sortedPartsByRoi = parts
    .slice()
    .map((p) => {
      const gap = (100 - p.proficiency) / 100;
      const expectedGainPts = p.weight * gap;
      const effMastered = p.kind === 'subjective' ? Math.max(p.mastered, p.activeMastered || 0) : p.mastered;
      const remItems = Math.max(0, p.total - effMastered);
      const scale = p.proficiency > 0 ? Math.max(0.4, gap) : 1.0;
      const mPerItem = MINS_PER_ITEM[p.key] || 0.5;
      const roiWorkItems = p.key === 'p4'
        ? Math.min(remItems, 15) + Math.max(0, remItems - 15) * 0.35
        : remItems;
      const mistakeEffort = p.kind === 'objective' ? (p.mistakeCount || 0) * 0.5 + (p.uncertainCount || 0) * 0.5 : 0;
      const estMins = Math.max(10, Math.max(1, roiWorkItems) * mPerItem * scale + mistakeEffort);
      const isLowCoverage =
        p.kind === 'objective'
          ? p.coveragePct < 20
          : Math.max(p.coveragePct, p.activePct || 0) < 20;
      const zeroBoost = p.proficiency === 0 ? 1.35 : isLowCoverage ? 1.2 : 1.0;
      const roi = (expectedGainPts / estMins) * zeroBoost * 140;
      return { p, roi, expectedGainPts, estMins, isLowCoverage };
    })
    .sort((a, b) => b.roi - a.roi);

  for (const { p, roi, estMins, isLowCoverage } of sortedPartsByRoi) {
    if (p.proficiency >= 85) continue;
    const minsLabel = Math.round(estMins);
    const category = isLowCoverage ? 'lowCoveragePart' : 'part';
    if (p.kind === 'objective') {
      const subUnits = units
        .filter((u) => u.part === p.key)
        .sort((a, b) => a.proficiency - b.proficiency || b.mistakeHits - a.mistakeHits);
      const targetUnit = subUnits[0];
      const rem = Math.max(0, p.total - p.mastered);
      const isReading = p.key === 'p4';
      candidates.push({
        category,
        partKey: p.key,
        roi,
        badge: `占 ${p.weight} 分 · 约 ${minsLabel} 分钟 · ${p.ptsPerMin} 分/分`,
        title:
          p.proficiency === 0
            ? `启动 ${p.shortName}（高时效大项）`
            : targetUnit
            ? `攻坚 ${p.shortName} · ${targetUnit.label}`
            : `提升 ${p.shortName}`,
        reason:
          p.proficiency === 0
            ? `该板块占总分 ${p.weight}% 仅 ${p.total} 题，单位时间提分效率突出，尽早开刷收益最高。`
            : targetUnit
            ? `${targetUnit.label} 仅掌握 ${targetUnit.mastered}/${targetUnit.total} 题${
                targetUnit.mistakeCount ? `（错题 ${targetUnit.mistakeCount} 道）` : ''
              }${targetUnit.uncertainCount ? `（不稳 ${targetUnit.uncertainCount} 题）` : ''}，全板块还剩 ${rem} 题未攻克。`
            : p.statusText,
        action: targetUnit
          ? {
              ...targetUnit.action,
              label: isReading ? `去刷 ${targetUnit.label} →` : `去练 ${targetUnit.label} →`,
            }
          : { ...p.action, label: `去刷 ${p.shortName} →` },
      });
    } else {
      candidates.push({
        category,
        partKey: p.key,
        roi,
        badge: `主观 ${p.weight} 分 · 实战 ${p.activeMastered}/${p.activeTotal} · ${p.ptsPerMin} 分/分`,
        title:
          p.proficiency === 0
            ? `开练 ${p.shortName} 核心模板与实战`
            : p.passiveCapApplied
            ? `解锁 ${p.shortName} 满额 15 分（差实战工坊）`
            : `补齐 ${p.shortName} 剩余条目与实战`,
        reason:
          p.key === 'p6'
            ? `Part VI 摘要仅 ${p.total} 条核心模板/范文却占 15 分（2.14 分/条），用 100–150 词红线工坊实战 3 篇提分性价比全场最高。`
            : `Part V 改写仅 ${p.total} 条却占 15 分（0.56 分/条），完成 24 句核心替换挖空/改写查重即可稳拿高分。`,
        action: { type: 'memo', secId: p.key === 'p5' ? 'part5' : 'part6', label: '去实战工坊 →' },
      });
    }
  }

  // Mock exam recommendation if user has practiced enough but hasn't done a timed mock
  const objCoveragePct = objBankTotal ? Math.round((objMasteredTotal / objBankTotal) * 100) : 0;
  if (examAttempts.length === 0 && (objCoveragePct >= 25 || totalAnswered >= 50)) {
    candidates.push({
      category: 'mock',
      roi: 78,
      badge: '考场节奏摸底',
      title: '完成 1 套 70 分全真限时模考',
      reason: `你已累计刷题 ${totalAnswered} 次（掌握 ${objMasteredTotal} 题），建议限时实测 1 套检验真实得分与答题节奏。`,
      action: { type: 'mock', label: '去测 70 分模考 →' },
    });
  }

  // Select Top 3: reserve >= 2 slots for untouched/<20% high-weight exam parts whenever >= 2 exist
  // so maintenance/mistake queues never crowd out untouched 30%-weight sections before the exam.
  const rankedCandidates = candidates.slice().sort((a, b) => b.roi - a.roi);
  const lowCovCandidates = rankedCandidates.filter((c) => c.category === 'lowCoveragePart');
  const selected = [];
  const chosenSet = new Set();
  const pushCandidate = (c) => {
    if (!c || chosenSet.has(c) || selected.length >= 3) return;
    chosenSet.add(c);
    selected.push(c);
  };

  if (lowCovCandidates.length >= 2) {
    // Guarantee top 2 untouched/<20% high-weight parts + top 1 highest-ROI other (e.g. review/mistake or 3rd untouched part)
    pushCandidate(lowCovCandidates[0]);
    pushCandidate(lowCovCandidates[1]);
    const topOther = rankedCandidates.find((c) => !chosenSet.has(c));
    pushCandidate(topOther);
  } else if (lowCovCandidates.length === 1) {
    pushCandidate(lowCovCandidates[0]);
    for (const c of rankedCandidates) {
      if (selected.length >= 3) break;
      pushCandidate(c);
    }
  } else {
    for (const c of rankedCandidates) {
      if (selected.length >= 3) break;
      pushCandidate(c);
    }
  }

  const recommendations = selected
    .sort((a, b) => b.roi - a.roi)
    .map(({ roi: _roi, category: _cat, partKey: _pk, ...rest }, idx) => ({ rank: idx + 1, ...rest }));

  return {
    engine: 'client',
    analyzedAt: new Date().toISOString(),
    overallScore,
    objectiveProficiency,
    tier: overallTier,
    estimated70: Number(estimated70.toFixed(1)),
    estimated100: Number((estimated70 + subjEst).toFixed(1)),
    totals: {
      objMastered: objMasteredTotal,
      objTotal: objBankTotal,
      objCoveragePct,
      uncertainCount: objUncertainTotal,
      srsDueCount: drillSrsDueCount,
      memoMastered: memoMasteredTotal,
      memoTotal,
      memoCoveragePct: memoTotal ? Math.round((memoMasteredTotal / memoTotal) * 100) : 0,
      memoStarred: starSet.size,
      memoDailyCount,
      p5ActiveMastered,
      p5ActiveTotal,
      p6ActiveMastered,
      p6ActiveTotal,
      totalAnswered,
      totalCorrect,
      overallAccPct: totalAnswered > 0 ? Math.round((totalCorrect / totalAnswered) * 100) : 0,
      unresolvedMistakes: mistakes.length,
      stubbornCount,
      mockCount: examAttempts.length,
    },
    parts,
    units,
    imrdSkills,
    countdownPlan,
    recommendations,
    stubbornMistakes,
    mockInsights,
  };
}
