/**
 * Pure ES module for the EAP Exam Trainer:
 * 1. 4-Day Compressed 3-Box Leitner SRS + Zero-Migration Firestore CSV Sync Codec
 * 2. Hard-Distractor Part I Selector
 * 3. Stratified, Anti-Leak & Weak-Weighted Mock Exam Pool Builder
 * 4. Jan 4 Countdown Quota Planner & 5-Min 15-Q Weak-Mix Micro-Sprint Queue
 *
 * Zero DOM / window assumptions: runs identically in Node.js tests, live PWA, and OSS repo.
 */

const VALID_TOKEN_RE = /^[a-zA-Z0-9_-]+$/;
const SRS_SUFFIX_RE = /^([a-zA-Z0-9_-]+)-([12])([0-9a-z])$/;
const TWIN_SOURCE_RE = /^(.*#\d+)[ab]$/i;
const SRS_EPOCH_UTC_MS = Date.UTC(2026, 11, 30); // 2026-12-30
const DAY_MS = 86400000;
const BOX1_DUE_MS = 12 * 3600 * 1000;
const BOX2_DUE_MS = 44 * 3600 * 1000;

function defaultShuffle(arr) {
  const copy = Array.isArray(arr) ? arr.slice() : [];
  for (let i = copy.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

function clampInt(val, min, max, fallback = 0) {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.trunc(n)));
}

function parseCalendarDayUtcMs(input) {
  if (typeof input === 'string') {
    const trimmed = input.trim();
    const ymd = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (ymd) {
      return Date.UTC(Number(ymd[1]), Number(ymd[2]) - 1, Number(ymd[3]));
    }
  }
  const d = input instanceof Date ? input : new Date(input);
  if (Number.isNaN(d.getTime())) return Number.NaN;
  return Date.UTC(d.getFullYear(), d.getMonth(), d.getDate());
}

function toIdSet(input) {
  const out = new Set();
  if (!input) return out;
  if (input instanceof Set) {
    for (const v of input) {
      if (typeof v === 'string' && v.trim()) out.add(v.trim());
    }
    return out;
  }
  if (Array.isArray(input)) {
    for (const v of input) {
      if (typeof v === 'string' && v.trim()) {
        out.add(v.trim());
      } else if (v && typeof v === 'object') {
        const id = String(v.questionId || v.id || '').trim();
        if (id) out.add(id);
      }
    }
    return out;
  }
  if (typeof input === 'object') {
    for (const [k, v] of Object.entries(input)) {
      if (v && k.trim()) out.add(k.trim());
    }
  }
  return out;
}

function toIdList(input) {
  const out = [];
  if (!input) return out;
  if (input instanceof Set) {
    for (const v of input) {
      if (typeof v === 'string' && v.trim()) out.push(v.trim());
    }
    return out;
  }
  if (Array.isArray(input)) {
    for (const v of input) {
      if (typeof v === 'string' && v.trim()) {
        out.push(v.trim());
      } else if (v && typeof v === 'object') {
        const id = String(v.questionId || v.id || '').trim();
        if (id) out.push(id);
      }
    }
    return out;
  }
  if (typeof input === 'object') {
    for (const [k, v] of Object.entries(input)) {
      if (v && k.trim()) out.push(k.trim());
    }
  }
  return out;
}

// ============================================================================
// 1. 4-Day Compressed 3-Box Leitner SRS + Zero-Migration Sync Codec
// ============================================================================

/**
 * Computes the SRS epoch day index: days since 2026-12-30, clamped to 0..35.
 * Each integer 0..35 maps cleanly to a single lowercase base36 char ('0'-'z').
 *
 * @param {Date|number|string} [date=new Date()]
 * @returns {number} Integer in [0, 35]
 */
export function getSrsDayIndex(date = new Date()) {
  const dayUtcMs = parseCalendarDayUtcMs(date);
  if (Number.isNaN(dayUtcMs)) return 0;
  const diffDays = Math.floor((dayUtcMs - SRS_EPOCH_UTC_MS) / DAY_MS);
  return Math.max(0, Math.min(35, diffDays));
}

function encodeDayChar(day) {
  return clampInt(day, 0, 35, 0).toString(36);
}

function isValidRawId(id) {
  return (
    typeof id === 'string' &&
    id.length > 0 &&
    VALID_TOKEN_RE.test(id) &&
    !id.startsWith('u-') &&
    !SRS_SUFFIX_RE.test(id)
  );
}

function normalizeSrsMetaEntry(entry, defaultBox = 3) {
  if (!entry || typeof entry !== 'object') {
    return { box: defaultBox, day: 0 };
  }
  const box = clampInt(entry.box, 0, 3, defaultBox);
  const day = Number.isFinite(Number(entry.day))
    ? clampInt(entry.day, 0, 35, 0)
    : Number.isFinite(Number(entry.ts)) && Number(entry.ts) > 0
      ? getSrsDayIndex(new Date(Number(entry.ts)))
      : 0;
  const out = { box, day };
  if (Number.isFinite(Number(entry.ts)) && Number(entry.ts) > 0) {
    out.ts = Math.trunc(Number(entry.ts));
  }
  return out;
}

/**
 * Encodes mastered, uncertain, and Leitner box metadata into a single compact
 * Firestore-safe CSV string matching `^[a-zA-Z0-9_,-]*$`.
 *
 * Token encoding:
 * - Box 0 (uncertain & not mastered): `u-<id>`
 * - Box 1 (mastered & box === 1):     `<id>-1<d>`
 * - Box 2 (mastered & box === 2):     `<id>-2<d>`
 * - Box 3 (mastered & box >= 3/none): `<id>`
 *
 * @param {Record<string, any>} masteredMap
 * @param {Record<string, any>} uncertainMap
 * @param {Record<string, {box?: number, day?: number, ts?: number}>} [srsMetaMap={}]
 * @param {number} [maxBytes=8000]
 * @returns {string}
 */
export function encodeSrsSyncCsv(masteredMap, uncertainMap, srsMetaMap = {}, maxBytes = 8000) {
  const limit = Number.isFinite(Number(maxBytes)) ? Math.max(0, Math.trunc(Number(maxBytes))) : 8000;
  if (limit === 0) return '';

  const mMap = masteredMap && typeof masteredMap === 'object' ? masteredMap : {};
  const uMap = uncertainMap && typeof uncertainMap === 'object' ? uncertainMap : {};
  const sMap = srsMetaMap && typeof srsMetaMap === 'object' ? srsMetaMap : {};

  const tokenById = new Map();

  for (const id of Object.keys(mMap)) {
    if (!mMap[id] || !isValidRawId(id)) continue;
    const meta = sMap[id];
    const box = meta && typeof meta === 'object' ? Number(meta.box) : 3;
    let token = id;
    if (box === 1 || box === 2) {
      const dayVal = Number.isFinite(Number(meta.day))
        ? meta.day
        : Number.isFinite(Number(meta.ts)) && Number(meta.ts) > 0
          ? getSrsDayIndex(new Date(Number(meta.ts)))
          : 0;
      token = `${id}-${box}${encodeDayChar(dayVal)}`;
    }
    if (VALID_TOKEN_RE.test(token)) {
      tokenById.set(id, token);
    }
  }

  for (const id of Object.keys(uMap)) {
    if (!uMap[id] || tokenById.has(id) || !isValidRawId(id)) continue;
    const token = `u-${id}`;
    if (VALID_TOKEN_RE.test(token)) {
      tokenById.set(id, token);
    }
  }

  const tokens = Array.from(tokenById.values()).sort();
  const out = [];
  let len = 0;
  for (const token of tokens) {
    const add = out.length ? token.length + 1 : token.length;
    if (len + add > limit) break;
    out.push(token);
    len += add;
  }
  return out.join(',');
}

/**
 * Decodes a synced SRS CSV string back into `{ mastered, uncertain, srsMeta }`.
 * Fully backwards-compatible with legacy plain `<id>` and `u-<id>` tokens.
 *
 * @param {string} csv
 * @returns {{ mastered: Record<string, boolean>, uncertain: Record<string, boolean>, srsMeta: Record<string, {box: number, day: number}> }}
 */
export function decodeSrsSyncCsv(csv) {
  const mastered = {};
  const uncertain = {};
  const srsMeta = {};

  if (!csv || typeof csv !== 'string') {
    return { mastered, uncertain, srsMeta };
  }

  const upsertMastered = (id, box, day) => {
    mastered[id] = true;
    const prev = srsMeta[id];
    if (!prev || box > prev.box || (box === prev.box && day > prev.day)) {
      srsMeta[id] = { box, day };
    }
  };

  for (const raw of csv.split(',')) {
    const token = raw.trim();
    if (!token || !VALID_TOKEN_RE.test(token)) continue;

    if (token.startsWith('u-')) {
      const id = token.slice(2);
      if (id && VALID_TOKEN_RE.test(id)) {
        uncertain[id] = true;
      }
      continue;
    }

    const srsMatch = token.match(SRS_SUFFIX_RE);
    if (srsMatch) {
      const id = srsMatch[1];
      const box = Number(srsMatch[2]);
      const day = parseInt(srsMatch[3], 36);
      if (id && VALID_TOKEN_RE.test(id) && !Number.isNaN(day)) {
        upsertMastered(id, box, clampInt(day, 0, 35, 0));
      }
      continue;
    }

    upsertMastered(token, 3, 0);
  }

  for (const id of Object.keys(mastered)) {
    delete uncertain[id];
  }

  return { mastered, uncertain, srsMeta };
}

function pickHigherSrsMeta(a, b) {
  if (!a && !b) return { box: 3, day: 0 };
  if (!a) return normalizeSrsMetaEntry(b, 3);
  if (!b) return normalizeSrsMetaEntry(a, 3);

  const na = normalizeSrsMetaEntry(a, 3);
  const nb = normalizeSrsMetaEntry(b, 3);

  if (na.box !== nb.box) return na.box > nb.box ? na : nb;
  if (na.day !== nb.day) return na.day > nb.day ? na : nb;

  const tsA = na.ts || 0;
  const tsB = nb.ts || 0;
  return tsA >= tsB ? na : nb;
}

/**
 * Union-merges `{ mastered, uncertain, srsMeta }` safely across devices (e.g. iPhone & iPad).
 * Pure function: does not mutate `cloud` or `local`.
 *
 * @param {{ mastered?: Record<string, any>, uncertain?: Record<string, any>, srsMeta?: Record<string, any> } | null | undefined} cloud
 * @param {{ mastered?: Record<string, any>, uncertain?: Record<string, any>, srsMeta?: Record<string, any> } | null | undefined} local
 * @returns {{ mastered: Record<string, boolean>, uncertain: Record<string, boolean>, srsMeta: Record<string, {box: number, day: number, ts?: number}> }}
 */
export function mergeSrsStates(cloud, local) {
  const cM = cloud?.mastered && typeof cloud.mastered === 'object' ? cloud.mastered : {};
  const cU = cloud?.uncertain && typeof cloud.uncertain === 'object' ? cloud.uncertain : {};
  const cS = cloud?.srsMeta && typeof cloud.srsMeta === 'object' ? cloud.srsMeta : {};

  const lM = local?.mastered && typeof local.mastered === 'object' ? local.mastered : {};
  const lU = local?.uncertain && typeof local.uncertain === 'object' ? local.uncertain : {};
  const lS = local?.srsMeta && typeof local.srsMeta === 'object' ? local.srsMeta : {};

  const mastered = {};
  const uncertain = {};
  const srsMeta = {};

  const allIds = new Set([
    ...Object.keys(cM),
    ...Object.keys(cU),
    ...Object.keys(lM),
    ...Object.keys(lU),
  ]);

  for (const id of allIds) {
    const inCloudMastered = Boolean(cM[id]);
    const inLocalMastered = Boolean(lM[id]);

    if (inCloudMastered || inLocalMastered) {
      mastered[id] = true;
      if (inCloudMastered && inLocalMastered) {
        srsMeta[id] = pickHigherSrsMeta(cS[id] || { box: 3, day: 0 }, lS[id] || { box: 3, day: 0 });
      } else if (inCloudMastered) {
        srsMeta[id] = normalizeSrsMetaEntry(cS[id], 3);
      } else {
        srsMeta[id] = normalizeSrsMetaEntry(lS[id], 3);
      }
      continue;
    }

    if (cU[id] || lU[id]) {
      uncertain[id] = true;
      const cMeta = cS[id]?.box === 0 ? cS[id] : null;
      const lMeta = lS[id]?.box === 0 ? lS[id] : null;
      if (cMeta || lMeta) {
        srsMeta[id] = pickHigherSrsMeta(cMeta, lMeta);
        srsMeta[id].box = 0;
      }
    }
  }

  return { mastered, uncertain, srsMeta };
}

/**
 * Checks whether a mastered SRS item is currently due for review.
 * - Box 1: due if `ts` exists and `nowMs - ts >= 12h`, OR `getSrsDayIndex(now) > entry.day`
 * - Box 2: due if `ts` exists and `nowMs - ts >= 44h`, OR `getSrsDayIndex(now) - entry.day >= 2`
 * - Box 3 / Box 0 / missing: false
 *
 * @param {string} qid
 * @param {Record<string, {box?: number, day?: number, ts?: number}>} srsMeta
 * @param {number} [nowMs=Date.now()]
 * @returns {boolean}
 */
export function isSrsItemDue(qid, srsMeta, nowMs = Date.now()) {
  if (!qid || !srsMeta || typeof srsMeta !== 'object') return false;
  const entry = srsMeta[qid];
  if (!entry || typeof entry !== 'object') return false;

  const box = Number(entry.box);
  if (box !== 1 && box !== 2) return false;

  const now = Number.isFinite(Number(nowMs)) ? Number(nowMs) : Date.now();
  const hasTs = typeof entry.ts === 'number' && Number.isFinite(entry.ts) && entry.ts > 0;
  const hasDay = typeof entry.day === 'number' && Number.isFinite(entry.day);
  const todayDay = getSrsDayIndex(new Date(now));

  if (box === 1) {
    if (hasTs && now - entry.ts >= BOX1_DUE_MS) return true;
    if (hasDay && todayDay > entry.day) return true;
    return false;
  }

  // box === 2
  if (hasTs && now - entry.ts >= BOX2_DUE_MS) return true;
  if (hasDay && todayDay - entry.day >= 2) return true;
  return false;
}

/**
 * Records a study outcome for `qid` and updates the 3-Box Leitner state maps.
 * Mutates provided `stateMaps.{mastered, uncertain, srsMeta}` in place (initializing if absent)
 * and returns a transition summary `{ qid, prevBox, box, day, ts, mastered, uncertain, srsMeta }`.
 *
 * @param {string} qid
 * @param {'wrong'|'hint'|'hesitant'|'requeue-pass'|'cold-pass'|'due-pass'|'manual-uncertain'|'force-mastered'} outcome
 * @param {{ mastered?: Record<string, boolean>, uncertain?: Record<string, boolean>, srsMeta?: Record<string, any>, sameSessionRequeue?: boolean, isRequeue?: boolean }} stateMaps
 * @param {number} [nowMs=Date.now()]
 */
export function recordSrsOutcome(qid, outcome, stateMaps = {}, nowMs = Date.now()) {
  const maps = stateMaps && typeof stateMaps === 'object' ? stateMaps : {};
  const mastered = maps.mastered && typeof maps.mastered === 'object' ? maps.mastered : (maps.mastered = {});
  const uncertain = maps.uncertain && typeof maps.uncertain === 'object' ? maps.uncertain : (maps.uncertain = {});
  const srsMeta = maps.srsMeta && typeof maps.srsMeta === 'object' ? maps.srsMeta : (maps.srsMeta = {});

  const ts = Number.isFinite(Number(nowMs)) ? Math.trunc(Number(nowMs)) : Date.now();
  const day = getSrsDayIndex(new Date(ts));

  if (!qid || typeof qid !== 'string') {
    return { qid: '', prevBox: null, box: null, day, ts, mastered, uncertain, srsMeta };
  }

  const prevMeta = srsMeta[qid];
  let prevBox = null;
  if (mastered[qid]) {
    prevBox = prevMeta && Number.isFinite(Number(prevMeta.box))
      ? clampInt(prevMeta.box, 1, 3, 3)
      : 3;
  } else if (uncertain[qid]) {
    prevBox = 0;
  } else if (prevMeta && Number.isFinite(Number(prevMeta.box))) {
    prevBox = clampInt(prevMeta.box, 0, 3, 0);
  }

  let newBox = prevBox;

  if (outcome === 'wrong' || outcome === 'hint' || outcome === 'manual-uncertain') {
    newBox = 0;
    uncertain[qid] = true;
    delete mastered[qid];
    srsMeta[qid] = { box: 0, day, ts };
  } else if (outcome === 'hesitant' || outcome === 'requeue-pass') {
    newBox = 1;
    mastered[qid] = true;
    delete uncertain[qid];
    srsMeta[qid] = { box: 1, day, ts };
  } else if (outcome === 'due-pass') {
    if (prevBox === 1) {
      newBox = 2;
    } else if (prevBox === 2 || prevBox === 3) {
      newBox = 3;
    } else {
      newBox = 2;
    }
    mastered[qid] = true;
    delete uncertain[qid];
    srsMeta[qid] = { box: newBox, day, ts };
  } else if (outcome === 'cold-pass') {
    const isSameSession = Boolean(maps.sameSessionRequeue || maps.isRequeue);
    if (prevBox === 0 && isSameSession) {
      newBox = 1;
    } else if (prevBox === 3) {
      newBox = 3;
    } else if (prevBox === 2 && isSrsItemDue(qid, srsMeta, ts)) {
      newBox = 3;
    } else {
      // Unseen -> Box 2 (48h pre-exam sweep), Box 0 cold-retest -> Box 2, Box 1 -> Box 2, non-due Box 2 -> Box 2
      newBox = 2;
    }
    mastered[qid] = true;
    delete uncertain[qid];
    srsMeta[qid] = { box: newBox, day, ts };
  } else if (outcome === 'force-mastered') {
    newBox = 3;
    mastered[qid] = true;
    delete uncertain[qid];
    srsMeta[qid] = { box: 3, day, ts };
  }

  return { qid, prevBox, box: newBox, day, ts, mastered, uncertain, srsMeta };
}

/**
 * Returns sorted due SRS question IDs (Box 1 before Box 2, oldest due first, deterministic ID tiebreak).
 *
 * @param {Record<string, any>} masteredMap
 * @param {Record<string, {box?: number, day?: number, ts?: number}>} srsMeta
 * @param {number} [nowMs=Date.now()]
 * @returns {string[]}
 */
export function getDueSrsIds(masteredMap, srsMeta, nowMs = Date.now()) {
  if (!masteredMap || typeof masteredMap !== 'object' || !srsMeta || typeof srsMeta !== 'object') {
    return [];
  }
  const due = [];
  for (const id of Object.keys(masteredMap)) {
    if (masteredMap[id] && isSrsItemDue(id, srsMeta, nowMs)) {
      due.push(id);
    }
  }
  due.sort((a, b) => {
    const ma = srsMeta[a] || {};
    const mb = srsMeta[b] || {};
    const boxDiff = (Number(ma.box) || 9) - (Number(mb.box) || 9);
    if (boxDiff !== 0) return boxDiff;
    const dayDiff = (Number(ma.day) || 0) - (Number(mb.day) || 0);
    if (dayDiff !== 0) return dayDiff;
    const tsDiff = (Number(ma.ts) || 0) - (Number(mb.ts) || 0);
    if (tsDiff !== 0) return tsDiff;
    return a < b ? -1 : a > b ? 1 : 0;
  });
  return due;
}

// ============================================================================
// 2. Hard-Distractor Part I Selector
// ============================================================================

function normalizePos(rawPos) {
  const p = String(rawPos || '').trim().toLowerCase();
  if (!p) return '';
  if (p === 'n' || p === 'noun') return 'noun';
  if (p === 'v' || p === 'verb') return 'verb';
  if (p === 'adj' || p === 'adjective' || p === 'a') return 'adj';
  if (p === 'adv' || p === 'adverb') return 'adv';
  return p;
}

function inferPart1Pos(item) {
  const ans = String(item?.answer || '').trim().toLowerCase();
  const defL = String(item?.def || '').trim().toLowerCase();
  const zh = String(item?.zh || '').trim();

  // 1. Adverbs
  if (
    ans.endsWith('ly') &&
    (/地([；;（(]|$)/.test(zh) || /^(in (a|an|the) |clearly\b|habitually\b)/.test(defL))
  ) {
    return 'adv';
  }

  // 2. Strong noun definition cues (checked before zh 的 for cases like affirmative/prepublication)
  if (
    /^(a|an|the)\s+/.test(defL) ||
    /^(sb\.|sth\.)\s+/.test(defL) ||
    /^(end of|mutual effect|insight|nonprofessional|non-objective|groceries|seasoning|microscopic|distinction|danger|counteraction|exposure|opponent|supporter|choice;|viewpoint|gas,|atmosphere|requirement|domain|food,|matter |general applicability|substance that)/.test(defL)
  ) {
    return 'noun';
  }

  // 3. Explicit noun suffix `-ance/-ence` when zh is not adjective
  if (/(ance|ence)$/.test(ans) && !/的([；;（(]|$)/.test(zh)) {
    return 'noun';
  }

  // 4. Strong verb definition cues
  if (
    /^(\(cause |to |hide |overstate\b|direct |manage;|suppose;|cause |mention\b|form;|allocate\b|give;|unveil\b|start;|be |illustrate\b|limit |use up\b|convey |secure |stop |continue |make |add |distribute |gradually |guess |think |weaken |appear |spread |give |send |get )/.test(defL)
  ) {
    return 'verb';
  }

  // 5. Strong adjective cues
  if (
    /^(existing|solving|coming|before |easy |showing|extremely|not done|without |having |different;|unplanned|causing |protected |consisting|carrying|producing|very |planned |relating |unknown |according |intended |designed |informed |expecting |willing |based on|deviating|capable of|practical|able to|spreading|strict\b)/.test(defL) ||
    /的([；;（(]|$)/.test(zh)
  ) {
    return 'adj';
  }

  // 6. Morphological fallback on answer
  if (ans.endsWith('ly')) return 'adv';
  if (/(tion|sion|ment|ness|ity|age|ance|ence|ism|ist|ship|ure|hood|ology)$/.test(ans)) return 'noun';
  if (/(ize|ise|ify)$/.test(ans)) return 'verb';
  if (/(ive|ous|able|ible|al|ic|ary|ory|ful|less|ant|ent)$/.test(ans)) return 'adj';
  return 'noun';
}

function resolvePart1Pos(item, p1MetaMap) {
  const metaPos = normalizePos(p1MetaMap?.[item?.id]?.pos);
  if (metaPos) return metaPos;
  return inferPart1Pos(item);
}

/**
 * Selects up to `count` (default 3) challenging distractors for a Part I word-definition item.
 * Priority tiers:
 * 1. Precomputed `lookalikes` from `p1MetaMap[item.id]` with same POS
 * 2. Same POS + same unit
 * 3. Same POS across all Part I items
 * 4. Fallback: any distinct answer with non-matching definition
 *
 * Never returns duplicate answers or items with matching definitions.
 *
 * @param {object} item
 * @param {Array<object>} allPart1
 * @param {Record<string, {pos?: string, unit?: any, answer?: string, lookalikes?: string[]}>} [p1MetaMap={}]
 * @param {Function} [shuffleFn]
 * @param {number} [count=3]
 * @returns {string[]}
 */
export function selectP1Distractors(item, allPart1, p1MetaMap = {}, shuffleFn = defaultShuffle, count = 3) {
  const pool = Array.isArray(allPart1) ? allPart1 : [];
  const metaMap = p1MetaMap && typeof p1MetaMap === 'object' ? p1MetaMap : {};
  const shuffle = typeof shuffleFn === 'function' ? shuffleFn : defaultShuffle;
  const targetCount = Math.max(0, Math.trunc(Number(count) || 0));

  if (!item || pool.length === 0 || targetCount === 0) return [];

  const ansKey = String(item.answer || '').trim().toLowerCase();
  const defKey = String(item.def || '').trim().toLowerCase();
  const targetPos = resolvePart1Pos(item, metaMap);
  const targetUnit = String(metaMap[item.id]?.unit ?? item.unit ?? '');

  const seenAns = new Set(ansKey ? [ansKey] : []);
  const seenDef = new Set(defKey ? [defKey] : []);
  const picked = [];

  const canPick = (cand) => {
    if (!cand || cand.id === item.id) return false;
    const ak = String(cand.answer || '').trim().toLowerCase();
    const dk = String(cand.def || '').trim().toLowerCase();
    if (!ak || seenAns.has(ak)) return false;
    if (dk && seenDef.has(dk)) return false;
    return true;
  };

  const takeFrom = (candidates) => {
    if (picked.length >= targetCount || candidates.length === 0) return;
    for (const cand of shuffle(candidates)) {
      if (!canPick(cand)) continue;
      const ak = String(cand.answer || '').trim().toLowerCase();
      const dk = String(cand.def || '').trim().toLowerCase();
      seenAns.add(ak);
      if (dk) seenDef.add(dk);
      picked.push(cand.answer);
      if (picked.length >= targetCount) break;
    }
  };

  // Index by id and lowercase answer for resolving lookalikes
  const byId = new Map();
  const byAns = new Map();
  for (const x of pool) {
    if (x?.id) byId.set(String(x.id), x);
    const ak = String(x?.answer || '').trim().toLowerCase();
    if (ak && !byAns.has(ak)) byAns.set(ak, x);
  }

  // Tier 1: precomputed lookalikes from p1MetaMap with same POS
  // (bias toward top-3 closest lookalikes while rotating the rest for drill variety)
  const rawLookalikes = Array.isArray(metaMap[item.id]?.lookalikes) ? metaMap[item.id].lookalikes : [];
  const lookalikeSamePos = [];
  const lookalikeOtherPos = [];
  for (const ref of rawLookalikes) {
    const key = String(ref || '').trim();
    if (!key) continue;
    const cand = byId.get(key) || byAns.get(key.toLowerCase());
    if (!cand || cand.id === item.id) continue;
    if (resolvePart1Pos(cand, metaMap) === targetPos) {
      lookalikeSamePos.push(cand);
    } else {
      lookalikeOtherPos.push(cand);
    }
  }
  if (lookalikeSamePos.length > targetCount) {
    const topSlice = lookalikeSamePos.slice(0, Math.min(3, lookalikeSamePos.length));
    const restSlice = lookalikeSamePos.slice(topSlice.length);
    const maxTop = Math.max(1, targetCount - 1);
    for (const cand of shuffle(topSlice)) {
      if (picked.length >= maxTop) break;
      if (!canPick(cand)) continue;
      const ak = String(cand.answer || '').trim().toLowerCase();
      const dk = String(cand.def || '').trim().toLowerCase();
      seenAns.add(ak);
      if (dk) seenDef.add(dk);
      picked.push(cand.answer);
    }
    takeFrom(restSlice);
    takeFrom(topSlice);
  } else {
    takeFrom(lookalikeSamePos);
  }

  // Tier 2: same POS + same unit
  if (picked.length < targetCount) {
    const samePosSameUnit = pool.filter(
      (x) =>
        x &&
        x.id !== item.id &&
        resolvePart1Pos(x, metaMap) === targetPos &&
        String(metaMap[x.id]?.unit ?? x.unit ?? '') === targetUnit
    );
    takeFrom(samePosSameUnit);
  }

  // Tier 3: same POS across all Part I
  if (picked.length < targetCount) {
    const samePosAll = pool.filter(
      (x) => x && x.id !== item.id && resolvePart1Pos(x, metaMap) === targetPos
    );
    takeFrom(samePosAll);
  }

  // Tier 4: fallback any distinct answer/def (preferring lookalikes & same unit first)
  if (picked.length < targetCount) {
    takeFrom(lookalikeOtherPos);
  }
  if (picked.length < targetCount) {
    const sameUnitRest = pool.filter(
      (x) => x && x.id !== item.id && String(metaMap[x.id]?.unit ?? x.unit ?? '') === targetUnit
    );
    takeFrom(sameUnitRest);
  }
  if (picked.length < targetCount) {
    takeFrom(pool);
  }

  return picked;
}

// ============================================================================
// 3. Stratified, Anti-Leak & Weak-Weighted Mock Exam Pool Builder
// ============================================================================

/**
 * Extracts twin-blank base key for sources ending in `#<digits>[ab]` (e.g. `'U1#1a'` -> `'U1#1'`).
 * Returns `null` if the source is not a twin-blank pair.
 *
 * @param {string} source
 * @returns {string|null}
 */
export function getTwinBaseKey(source) {
  const s = String(source || '').trim();
  const match = s.match(TWIN_SOURCE_RE);
  return match ? match[1] : null;
}

function extractP3Prefix(source) {
  return String(source || '').split(/\s*[#·:]\s*/)[0].trim();
}

function sampleWithoutReplacement(pool, count, { weakWeighted, getWeight, shuffleFn }) {
  const avail = shuffleFn(pool);
  if (count <= 0 || avail.length === 0) return [];
  if (avail.length <= count) return avail.slice();
  if (!weakWeighted) return avail.slice(0, count);

  const remaining = avail.slice();
  const picked = [];
  while (picked.length < count && remaining.length > 0) {
    let totalWeight = 0;
    for (const item of remaining) {
      totalWeight += Math.max(0.01, Number(getWeight(item)) || 1);
    }
    let r = Math.random() * totalWeight;
    let chosenIdx = remaining.length - 1;
    for (let i = 0; i < remaining.length; i += 1) {
      r -= Math.max(0.01, Number(getWeight(remaining[i])) || 1);
      if (r <= 0) {
        chosenIdx = i;
        break;
      }
    }
    picked.push(remaining[chosenIdx]);
    remaining.splice(chosenIdx, 1);
  }
  return picked;
}

function allocateEvenQuotas(stratumCapacities, totalTarget, shuffleFn) {
  const keys = Object.keys(stratumCapacities);
  const quotas = {};
  for (const k of keys) quotas[k] = 0;
  if (keys.length === 0 || totalTarget <= 0) return quotas;

  let remaining = totalTarget;
  let active = keys.filter((k) => stratumCapacities[k] > 0);

  while (remaining > 0 && active.length > 0) {
    const base = Math.floor(remaining / active.length);
    if (base > 0) {
      let progressed = false;
      for (const k of active) {
        const room = stratumCapacities[k] - quotas[k];
        const add = Math.min(room, base);
        if (add > 0) {
          quotas[k] += add;
          remaining -= add;
          progressed = true;
        }
      }
      if (!progressed) break;
    } else {
      const order = shuffleFn(active);
      for (const k of order) {
        if (remaining <= 0) break;
        if (quotas[k] < stratumCapacities[k]) {
          quotas[k] += 1;
          remaining -= 1;
        }
      }
      break;
    }
    active = active.filter((k) => quotas[k] < stratumCapacities[k]);
  }

  return quotas;
}

function countNonCollidingCapacity(pool, pickedIds, usedTwinKeys) {
  const localTwins = new Set();
  let count = 0;
  for (const x of pool) {
    if (!x || pickedIds.has(x.id)) continue;
    const twinKey = getTwinBaseKey(x.source);
    if (twinKey) {
      if (usedTwinKeys.has(twinKey) || localTwins.has(twinKey)) continue;
      localTwins.add(twinKey);
      count += 1;
    } else {
      count += 1;
    }
  }
  return count;
}

function pickAntiLeakP3(pool, count, { pickedIds, usedTwinKeys, weakWeighted, getWeight, shuffleFn }) {
  const picked = [];
  if (count <= 0) return picked;

  while (picked.length < count) {
    const eligible = pool.filter((x) => {
      if (!x || pickedIds.has(x.id)) return false;
      const twinKey = getTwinBaseKey(x.source);
      if (twinKey && usedTwinKeys.has(twinKey)) return false;
      return true;
    });
    if (eligible.length === 0) break;

    const [chosen] = sampleWithoutReplacement(eligible, 1, {
      weakWeighted,
      getWeight,
      shuffleFn,
    });
    if (!chosen) break;
    picked.push(chosen);
    pickedIds.add(chosen.id);
    const twinKey = getTwinBaseKey(chosen.source);
    if (twinKey) usedTwinKeys.add(twinKey);
  }

  return picked;
}

/**
 * Builds a stratified, anti-leak, optionally weak-weighted mock exam question pool.
 * - Part I (up to 15): evenly stratified across available units (e.g. 5/5/5 for U1/U3/U5).
 * - Part II (up to 10): stratified 7 odd + 3 grp (dynamically adapts to OSS bank).
 * - Part III (up to 15): strictly max 1 question per twin-blank base key (0% answer-leak!),
 *   guarantees >= 2 Colloc + >= 2 P180 + balanced units where available.
 * - Part IV (up to 3 passages / 15 Qs): shuffles every question's options via `shuffleFn`.
 * - Weak weighting (when `weakWeighted=true`): Mistakes (4x) > Uncertain/Due (3x) > Unseen (2x) > Mastered (1x).
 *
 * @param {object} opts
 * @returns {{ questions: Array<object>, secOffsets: {p1: number, p2: number, p3: number, p4: number}, maxScores: {p1: number, p2: number, p3: number, p4: number, total: number} }}
 */
export function buildStratifiedMockQuestions({
  bank,
  makeP1,
  makeP2,
  makeP3,
  shuffleFn = defaultShuffle,
  mistakes = {},
  uncertain = {},
  dueIds = [],
  mastered = {},
  weakWeighted = false,
} = {}) {
  const shuffle = typeof shuffleFn === 'function' ? shuffleFn : defaultShuffle;
  const mistakeSet = toIdSet(mistakes);
  const uncertainSet = toIdSet(uncertain);
  const dueSet = toIdSet(dueIds);
  const masteredSet = toIdSet(mastered);

  const getWeight = (item) => {
    const id = item?.id;
    if (!id) return 1;
    if (mistakeSet.has(id)) return 4;
    if (uncertainSet.has(id) || dueSet.has(id)) return 3;
    if (!masteredSet.has(id)) return 2;
    return 1;
  };

  const sampleOpts = { weakWeighted: Boolean(weakWeighted), getWeight, shuffleFn: shuffle };

  // --- Part I (up to 15, evenly stratified by unit) ---
  const part1Bank = Array.isArray(bank?.part1) ? bank.part1 : [];
  const p1Target = Math.min(15, part1Bank.length);
  const p1ByUnit = {};
  for (const item of part1Bank) {
    const uKey = String(item?.unit ?? 'other');
    if (!p1ByUnit[uKey]) p1ByUnit[uKey] = [];
    p1ByUnit[uKey].push(item);
  }
  const p1Caps = {};
  for (const uKey of Object.keys(p1ByUnit).sort()) {
    p1Caps[uKey] = p1ByUnit[uKey].length;
  }
  const p1Quotas = allocateEvenQuotas(p1Caps, p1Target, shuffle);
  const pickedP1 = [];
  for (const uKey of Object.keys(p1Quotas)) {
    const quota = p1Quotas[uKey];
    if (quota > 0) {
      pickedP1.push(...sampleWithoutReplacement(p1ByUnit[uKey], quota, sampleOpts));
    }
  }
  const q1 = shuffle(pickedP1).map((x) => {
    const built = typeof makeP1 === 'function' ? makeP1(x) : { ...x, part: 'p1' };
    return { ...built, unit: x.unit, pts: 1, sec: 1 };
  });

  // --- Part II (up to 10, stratified 7 odd + 3 grp, dynamic adaptation) ---
  const part2Bank = Array.isArray(bank?.part2) ? bank.part2 : [];
  const p2Target = Math.min(10, part2Bank.length);
  const p2GrpPool = [];
  const p2OddPool = [];
  for (const item of part2Bank) {
    if (String(item?.id || '').startsWith('p2_grp')) {
      p2GrpPool.push(item);
    } else {
      p2OddPool.push(item);
    }
  }
  let oddQuota = Math.min(7, p2OddPool.length, p2Target);
  let grpQuota = Math.min(p2Target - oddQuota, p2GrpPool.length);
  if (oddQuota + grpQuota < p2Target) {
    const rem = p2Target - oddQuota - grpQuota;
    oddQuota += Math.min(rem, p2OddPool.length - oddQuota);
  }
  const pickedP2 = [
    ...sampleWithoutReplacement(p2OddPool, oddQuota, sampleOpts),
    ...sampleWithoutReplacement(p2GrpPool, grpQuota, sampleOpts),
  ];
  const q2 = shuffle(pickedP2).map((x) => {
    const built = typeof makeP2 === 'function' ? makeP2(x) : { ...x, part: 'p2' };
    return { ...built, pts: 1, sec: 2 };
  });

  // --- Part III (up to 15, strictly 0 twin-blank collisions, >=2 Colloc, >=2 P180, unit balanced) ---
  const part3Bank = Array.isArray(bank?.part3) ? bank.part3 : [];
  const p3PickedIds = new Set();
  const usedTwinKeys = new Set();
  const maxUniqueP3 = countNonCollidingCapacity(part3Bank, p3PickedIds, usedTwinKeys);
  const p3Target = Math.min(15, maxUniqueP3);

  const collocPool = [];
  const p180Pool = [];
  const unitPools = {};
  for (const item of part3Bank) {
    const pref = extractP3Prefix(item?.source);
    if (pref === 'Colloc') {
      collocPool.push(item);
    } else if (pref === 'P180') {
      p180Pool.push(item);
    } else {
      const uKey = pref || 'Other';
      if (!unitPools[uKey]) unitPools[uKey] = [];
      unitPools[uKey].push(item);
    }
  }

  const p3Ctx = {
    pickedIds: p3PickedIds,
    usedTwinKeys,
    weakWeighted: Boolean(weakWeighted),
    getWeight,
    shuffleFn: shuffle,
  };

  const pickedP3 = [];
  // 1. Guarantee >= 2 Colloc where available
  const collocQuota = Math.min(2, p3Target - pickedP3.length, countNonCollidingCapacity(collocPool, p3PickedIds, usedTwinKeys));
  pickedP3.push(...pickAntiLeakP3(collocPool, collocQuota, p3Ctx));

  // 2. Guarantee >= 2 P180 where available
  const p180Quota = Math.min(2, p3Target - pickedP3.length, countNonCollidingCapacity(p180Pool, p3PickedIds, usedTwinKeys));
  pickedP3.push(...pickAntiLeakP3(p180Pool, p180Quota, p3Ctx));

  // 3. Evenly stratify remaining slots across available unit pools (U1..U6, etc.)
  const remAfterSpecials = p3Target - pickedP3.length;
  if (remAfterSpecials > 0) {
    const unitCaps = {};
    for (const uKey of Object.keys(unitPools).sort()) {
      unitCaps[uKey] = countNonCollidingCapacity(unitPools[uKey], p3PickedIds, usedTwinKeys);
    }
    const unitQuotas = allocateEvenQuotas(unitCaps, remAfterSpecials, shuffle);
    for (const uKey of Object.keys(unitQuotas)) {
      if (unitQuotas[uKey] > 0) {
        pickedP3.push(...pickAntiLeakP3(unitPools[uKey], unitQuotas[uKey], p3Ctx));
      }
    }
  }

  // 4. Top up any remaining slots (e.g. OSS bank where Colloc has 3rd item) without twin collisions
  if (pickedP3.length < p3Target) {
    pickedP3.push(...pickAntiLeakP3(part3Bank, p3Target - pickedP3.length, p3Ctx));
  }

  const q3 = shuffle(pickedP3).map((x) => {
    const built = typeof makeP3 === 'function' ? makeP3(x) : { ...x, part: 'p3' };
    return { ...built, source: built.source ?? x.source, pts: 1, sec: 3 };
  });

  // --- Part IV (up to 3 passages / 15 Qs, every question's options shuffled) ---
  const part4Bank = Array.isArray(bank?.part4) ? bank.part4 : [];
  const selectedPassages = part4Bank.length <= 3
    ? part4Bank
    : sampleWithoutReplacement(part4Bank, 3, {
        weakWeighted: false,
        getWeight: () => 1,
        shuffleFn: shuffle,
      });

  const q4 = [];
  selectedPassages.forEach((p, pi) => {
    const qs = Array.isArray(p?.questions) ? p.questions : [];
    qs.forEach((q, qi) => {
      q4.push({
        id: q.id,
        part: 'p4',
        sec: 4,
        pts: 2,
        passageIdx: pi,
        type: q.type || '',
        meta: `Part IV · Passage ${pi + 1} Q${qi + 1} (${q.type})`,
        instruction: 'Read the passage and choose the best choice (2 pts):',
        passage: p,
        evidence_para: q.evidence_para,
        prompt: q.prompt,
        promptZh: q.promptZh || '',
        options: shuffle(Array.isArray(q.options) ? q.options.slice() : []),
        answer: q.answer,
        explain: q.explain,
      });
    });
  });

  const questions = [...q1, ...q2, ...q3, ...q4];
  const secOffsets = {
    p1: 0,
    p2: q1.length,
    p3: q1.length + q2.length,
    p4: q1.length + q2.length + q3.length,
  };
  const p1Max = q1.reduce((sum, q) => sum + (Number(q.pts) || 1), 0);
  const p2Max = q2.reduce((sum, q) => sum + (Number(q.pts) || 1), 0);
  const p3Max = q3.reduce((sum, q) => sum + (Number(q.pts) || 1), 0);
  const p4Max = q4.reduce((sum, q) => sum + (Number(q.pts) || 2), 0);
  const maxScores = {
    p1: p1Max,
    p2: p2Max,
    p3: p3Max,
    p4: p4Max,
    total: p1Max + p2Max + p3Max + p4Max,
  };

  return { questions, secOffsets, maxScores };
}

// ============================================================================
// 4. Jan 4 Countdown Quota & 5-Min 15-Q Weak-Mix Micro-Sprint
// ============================================================================

/**
 * Computes the exam-countdown daily study quota plan.
 *
 * @param {object} [opts]
 * @returns {{ daysLeft: number, dailyTarget: number, remainingTotal: number, todayDone: number, pct: number, label: string }}
 */
export function computeCountdownPlan({
  examDateStr = '2027-01-04',
  objTotal = 0,
  objMastered = 0,
  memoTotal = 0,
  memoMastered = 0,
  dueCount = 0,
  uncertainCount = 0,
  todayDone = 0,
  now = new Date(),
} = {}) {
  const examUtcMs = parseCalendarDayUtcMs(examDateStr);
  const todayUtcMs = parseCalendarDayUtcMs(now);
  const rawDays = !Number.isNaN(examUtcMs) && !Number.isNaN(todayUtcMs)
    ? Math.round((examUtcMs - todayUtcMs) / DAY_MS)
    : 0;
  const daysLeft = Math.max(0, rawDays);
  const effectiveDays = Math.max(1, daysLeft);

  const safeObjTotal = Math.max(0, clampInt(objTotal, 0, 100000, 0));
  const safeObjMastered = Math.min(safeObjTotal, Math.max(0, clampInt(objMastered, 0, 100000, 0)));
  const safeMemoTotal = Math.max(0, clampInt(memoTotal, 0, 100000, 0));
  const safeMemoMastered = Math.min(safeMemoTotal, Math.max(0, clampInt(memoMastered, 0, 100000, 0)));
  const safeDue = Math.max(0, clampInt(dueCount, 0, 100000, 0));
  const safeUncertain = Math.max(0, clampInt(uncertainCount, 0, 100000, 0));
  const safeTodayDone = Math.max(0, clampInt(todayDone, 0, 100000, 0));

  const remainingObj = Math.max(0, safeObjTotal - safeObjMastered);
  const remainingMemo = Math.max(0, safeMemoTotal - safeMemoMastered);
  const rawUnmastered = remainingObj + remainingMemo;
  const remainingTotal = rawUnmastered + safeDue;

  let dailyTarget = 0;
  if (remainingTotal > 0 || safeTodayDone > 0) {
    const baselineQuota = Math.ceil((rawUnmastered + safeTodayDone) / effectiveDays) + safeDue;
    const minUrgent = safeDue + safeUncertain;
    const maxReasonable = remainingTotal + safeTodayDone;
    dailyTarget = Math.min(maxReasonable, Math.max(minUrgent, baselineQuota));
    if (remainingTotal > 0 && dailyTarget < 15) {
      dailyTarget = Math.min(maxReasonable, 15);
    }
  }

  const pct = dailyTarget <= 0
    ? (remainingTotal === 0 ? 100 : 0)
    : Math.max(0, Math.min(100, Math.round((safeTodayDone / dailyTarget) * 100)));

  const mMatch = String(examDateStr || '2027-01-04').match(/^(\d{4})-(\d{2})-(\d{2})$/);
  const shortDate = mMatch ? `${Number(mMatch[2])}/${Number(mMatch[3])}` : '1/4';
  const label = daysLeft > 0
    ? `距 ${shortDate} 剩 ${daysLeft} 天 · 今日 ${safeTodayDone}/${dailyTarget}`
    : `今天 ${shortDate} 决战 · 今日 ${safeTodayDone}/${dailyTarget}`;

  return {
    daysLeft,
    dailyTarget,
    remainingTotal,
    todayDone: safeTodayDone,
    pct,
    label,
  };
}

/**
 * Builds a 5-minute weak-mix micro-sprint queue (Part I–III only for 1-screen mobile speed).
 * Priority order:
 * 1. Due SRS (`⏰到期复习`)
 * 2. Mistakes (`✗高频错题`)
 * 3. Uncertain (`🎲蒙对复测`)
 * 4. Unseen sorted by descending `crossPartMap[id]?.score` (`🔥跨卷母词` when score >= 3, else `🆕新题`)
 *
 * Deduplicates IDs across all buckets and caps at `size` (default 15).
 *
 * @param {object} opts
 * @returns {Array<object>}
 */
export function buildMicroSprintQueue({
  dueIds = [],
  mistakeIds = [],
  uncertainIds = [],
  unseenIds = [],
  crossPartMap = {},
  lookupQuestionById,
  shuffleFn = defaultShuffle,
  size = 15,
} = {}) {
  const cap = Math.max(0, clampInt(size, 0, 500, 15));
  if (cap === 0 || typeof lookupQuestionById !== 'function') return [];

  const shuffle = typeof shuffleFn === 'function' ? shuffleFn : defaultShuffle;
  const cpMap = crossPartMap && typeof crossPartMap === 'object' ? crossPartMap : {};
  const seen = new Set();
  const queue = [];

  const tryPush = (qid, sprintTag, sprintTagType) => {
    if (queue.length >= cap) return;
    if (!qid || seen.has(qid) || /^r\d+_q\d+$/i.test(qid)) return;
    seen.add(qid);
    const q = lookupQuestionById(qid);
    if (!q || !['p1', 'p2', 'p3'].includes(q.part)) return;
    queue.push({
      ...q,
      id: q.id || qid,
      sprintTag,
      sprintTagType,
    });
  };

  // Bucket 1: Due SRS (preserve overdue priority order)
  for (const id of toIdList(dueIds)) {
    if (queue.length >= cap) break;
    tryPush(id, '⏰到期复习', 'due');
  }

  // Bucket 2: Mistakes (preserve caller priority order, e.g. wrongCount desc)
  for (const id of toIdList(mistakeIds)) {
    if (queue.length >= cap) break;
    tryPush(id, '✗高频错题', 'mistake');
  }

  // Bucket 3: Uncertain (shuffle so cold retest order stays fresh)
  if (queue.length < cap) {
    for (const id of shuffle(toIdList(uncertainIds))) {
      if (queue.length >= cap) break;
      tryPush(id, '🎲蒙对复测', 'uncertain');
    }
  }

  // Bucket 4: Unseen sorted by descending crossPartMap[id]?.score (jitter within equal scores)
  if (queue.length < cap) {
    const scoreBuckets = new Map();
    for (const id of toIdList(unseenIds)) {
      if (!id || seen.has(id) || /^r\d+_q\d+$/i.test(id)) continue;
      const score = Number(cpMap[id]?.score) || 0;
      if (!scoreBuckets.has(score)) scoreBuckets.set(score, []);
      scoreBuckets.get(score).push(id);
    }
    const sortedScores = Array.from(scoreBuckets.keys()).sort((a, b) => b - a);
    for (const score of sortedScores) {
      if (queue.length >= cap) break;
      const tag = score >= 3 ? '🔥跨卷母词' : '🆕新题';
      const tagType = score >= 3 ? 'super' : 'new';
      for (const id of shuffle(scoreBuckets.get(score))) {
        if (queue.length >= cap) break;
        tryPush(id, tag, tagType);
      }
    }
  }

  return queue;
}
