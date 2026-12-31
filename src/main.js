import './styles.css';
import BANK from './data/objective_bank.json';
import MEMO from './data/memorization_list.json';
import { analyzeProficiency, buildBankIndex } from '../lib/proficiency.js';
import {
  isCloudEnabled,
  auth,
  db,
  OperationType,
  handleFirestoreError,
  getStandaloneUrl,
  isEmbeddedPreview,
  signInWithGoogle,
  signOutUser,
  onAuthStateChanged,
  collection,
  doc,
  query,
  where,
  onSnapshot,
  setDoc,
  addDoc,
  deleteDoc,
  serverTimestamp,
} from './firebase.js';

// ===================== BANK & MEMO METADATA =====================
const P1_COUNT = BANK.part1.length;
const P2_COUNT = BANK.part2.length;
const P3_COUNT = BANK.part3.length;
const P4_PASSAGE_COUNT = BANK.part4.length;
const P4_COUNT = BANK.part4.reduce((sum, p) => sum + p.questions.length, 0);
const TOTAL_COUNT = P1_COUNT + P2_COUNT + P3_COUNT + P4_COUNT;

const MEMO_ALL_ITEMS = MEMO.sections.flatMap((sec) =>
  sec.groups.flatMap((grp) =>
    grp.items.map((item) => ({
      ...item,
      _secId: sec.id,
      _secLabel: sec.shortLabel,
      _grpId: grp.id,
      _grpTitle: grp.title,
    }))
  )
);
const MEMO_BY_ID = Object.fromEntries(MEMO_ALL_ITEMS.map((it) => [it.id, it]));
const MEMO_TOTAL = MEMO_ALL_ITEMS.length;
const BANK_CATALOG = buildBankIndex(BANK, MEMO);

// ===================== LOCAL STORAGE FALLBACK =====================
const LS_KEYS = {
  progress: 'eap_trainer_v1_progress',
  mistakes: 'eap_trainer_v1_mistakes',
  attempts: 'eap_trainer_v1_attempts',
  memoMastered: 'eap_memo_mastered_v1',
  memoStarred: 'eap_memo_starred_v1',
  memoDaily: 'eap_memo_daily_v1',
  memoPrefs: 'eap_memo_prefs_v1',
  drillMastered: 'eap_drill_mastered_v1',
  drillUncertain: 'eap_drill_uncertain_v1',
  drillPrefs: 'eap_drill_prefs_v1',
  drillSession: 'eap_drill_session_v1',
};

function emptyProgress() {
  return {
    p1Correct: 0, p1Total: 0,
    p2Correct: 0, p2Total: 0,
    p3Correct: 0, p3Total: 0,
    p4Correct: 0, p4Total: 0,
  };
}

function readLocalJson(key, fallback) {
  try {
    const raw = window.localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

function writeLocalJson(key, value) {
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Ignore quota or private-mode errors
  }
}

function todayKey() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function saveMemoMastered(map, sync = true) {
  writeLocalJson(LS_KEYS.memoMastered, map);
  if (sync) scheduleUserSync(true);
}

function saveMemoStarred(map, sync = true) {
  writeLocalJson(LS_KEYS.memoStarred, map);
  if (sync) scheduleUserSync(true);
}

function saveDrillMastered(map, sync = true) {
  writeLocalJson(LS_KEYS.drillMastered, map);
  if (sync) scheduleUserSync(true);
}

function saveDrillUncertain(map, sync = true) {
  writeLocalJson(LS_KEYS.drillUncertain, map);
  if (sync) scheduleUserSync(true);
}

function loadDrillPrefs() {
  const raw = readLocalJson(LS_KEYS.drillPrefs, {});
  return {
    autoNext: !!raw.autoNext,
    unseenFirst: raw.unseenFirst !== false,
  };
}

function saveDrillPrefs() {
  writeLocalJson(LS_KEYS.drillPrefs, {
    autoNext: !!state.drillAutoNext,
    unseenFirst: !!state.drillUnseenFirst,
  });
}

function loadDrillSession() {
  const raw = readLocalJson(LS_KEYS.drillSession, {});
  const validPart = ['p1', 'p2', 'p3', 'p4'].includes(raw.part) ? raw.part : 'p1';
  return {
    part: validPart,
    filter: typeof raw.filter === 'string' ? raw.filter : 'all',
    streak: typeof raw.streak === 'number' && raw.streak >= 0 ? raw.streak : 0,
    scopes: raw.scopes && typeof raw.scopes === 'object' ? raw.scopes : {},
  };
}

function saveDrillSession(sync = true) {
  const cur = loadDrillSession();
  const scopes = { ...cur.scopes };
  if (state.drillPart !== 'p4' && state.drillQueue.length) {
    const len = state.drillQueue.length;
    const curIdx = ((state.drillIdx % len) + len) % len;
    let persistIdx = curIdx;
    if (state.drillSelected !== null) {
      const nextUnseen = state.drillUnseenFirst ? findNextUnseenIdx(state.drillQueue, curIdx, false) : -1;
      persistIdx = nextUnseen >= 0 ? nextUnseen : (curIdx + 1) % len;
    }
    const scopeKey = `${state.drillPart}:${state.drillFilter}`;
    scopes[scopeKey] = {
      ids: state.drillQueue.map((q) => q.id),
      idx: persistIdx,
    };
  }
  writeLocalJson(LS_KEYS.drillSession, {
    part: state.drillPart,
    filter: state.drillFilter,
    streak: state.drillStreak,
    scopes,
  });
  if (sync) scheduleUserSync(false);
}

function loadMemoDaily() {
  const saved = readLocalJson(LS_KEYS.memoDaily, null);
  const t = todayKey();
  if (saved && saved.date === t && typeof saved.count === 'number') return saved;
  return { date: t, count: 0 };
}

function bumpMemoDailyCount(delta = 1) {
  const t = todayKey();
  if (state.memo.daily.date !== t) {
    state.memo.daily = { date: t, count: 0 };
  }
  state.memo.daily.count = Math.max(0, state.memo.daily.count + delta);
  writeLocalJson(LS_KEYS.memoDaily, state.memo.daily);
}

function loadMemoPrefs() {
  const raw = readLocalJson(LS_KEYS.memoPrefs, {});
  const validSec = raw.secId === '__starred__' || MEMO.sections.some((s) => s.id === raw.secId);
  return {
    secId: validSec ? raw.secId : MEMO.sections[0]?.id || '',
    grpId: typeof raw.grpId === 'string' ? raw.grpId : 'all',
    viewMode: raw.viewMode === 'card' ? 'card' : 'list',
    fcShuffle: !!raw.fcShuffle,
    fcAutoSpeak: !!raw.fcAutoSpeak,
    fcBatchSize: raw.fcBatchSize === 0 ? 0 : 15,
    fcSwap: !!raw.fcSwap,
    speechRate: [0.75, 0.95, 1.15].includes(raw.speechRate) ? raw.speechRate : 0.95,
  };
}

function saveMemoPrefs() {
  const m = state.memo;
  writeLocalJson(LS_KEYS.memoPrefs, {
    secId: m.secId,
    grpId: m.grpId,
    viewMode: m.viewMode,
    fcShuffle: m.fcShuffle,
    fcAutoSpeak: m.fcAutoSpeak,
    fcBatchSize: m.fcBatchSize,
    fcSwap: m.fcSwap,
    speechRate: m.speechRate,
  });
}

function memoStarredCount() {
  const st = state.memo.starred;
  return MEMO_ALL_ITEMS.reduce((acc, it) => acc + (st[it.id] ? 1 : 0), 0);
}

function memoMasteredCount(secId = null, grpId = null) {
  const m = state.memo.mastered;
  if (!secId) return MEMO_ALL_ITEMS.reduce((acc, it) => acc + (m[it.id] ? 1 : 0), 0);
  if (secId === '__starred__') {
    const st = state.memo.starred;
    return MEMO_ALL_ITEMS.reduce((acc, it) => acc + (st[it.id] && m[it.id] ? 1 : 0), 0);
  }
  const sec = MEMO.sections.find((s) => s.id === secId);
  if (!sec) return 0;
  if (grpId && grpId !== 'all') {
    const g = sec.groups.find((x) => x.id === grpId);
    return g ? g.items.reduce((a, it) => a + (m[it.id] ? 1 : 0), 0) : 0;
  }
  return sec.groups.reduce(
    (acc, g) => acc + g.items.reduce((a, it) => a + (m[it.id] ? 1 : 0), 0),
    0
  );
}

function memoSectionTotal(sec) {
  return sec.groups.reduce((acc, g) => acc + g.items.length, 0);
}

function formatMemoRichText(raw) {
  return esc(raw)
    .replace(/\[([^\]]+)\]/g, '<mark class="memo-hl">[$1]</mark>')
    .replace(/(❌[^|\n]*)/g, '<span class="memo-bad">$1</span>')
    .replace(/(✅[^|\n]*)/g, '<span class="memo-ok">$1</span>');
}

function cleanEnglishSpeechChunk(raw) {
  if (!raw) return '';
  const stripped = String(raw)
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/（[^）]*）/g, ' ')
    .replace(/\([^)]*[\u4e00-\u9fff][^)]*\)/g, ' ')
    .replace(/\//g, ', ');
  const parts = stripped.match(/[A-Za-z][A-Za-z0-9'’\-.,;:!? ]*/g);
  if (!parts) return '';
  const joined = parts.join(', ').replace(/\s+/g, ' ').replace(/\s*,\s*/g, ', ').trim();
  return /[A-Za-z]{2,}/.test(joined) ? joined : '';
}

function extractEnglishForSpeech(item) {
  if (!item) return '';
  const fromBack = cleanEnglishSpeechChunk(item.back);
  if (fromBack) return fromBack;
  return cleanEnglishSpeechChunk(item.front);
}

function speakEnglish(text, onDone = null) {
  if (!text || typeof window === 'undefined' || !('speechSynthesis' in window)) {
    if (onDone) setTimeout(onDone, 900);
    return;
  }
  try {
    window.speechSynthesis.cancel();
    const utter = new SpeechSynthesisUtterance(text);
    utter.lang = 'en-US';
    utter.rate = state.memo?.speechRate || 0.95;
    let finished = false;
    const finish = () => {
      if (finished) return;
      finished = true;
      if (onDone) onDone();
    };
    if (onDone) {
      utter.onend = finish;
      utter.onerror = finish;
      const estMs = Math.min(24000, Math.max(2500, text.length * 95));
      setTimeout(finish, estMs);
    }
    window.speechSynthesis.speak(utter);
  } catch {
    if (onDone) setTimeout(onDone, 900);
  }
}

let memoAutoPlayTimer = null;
let memoAutoPlayRunId = 0;
let drillAutoNextTimer = null;
let mockConfirmTimer = null;

function cancelDrillAutoNext() {
  if (drillAutoNextTimer) {
    clearTimeout(drillAutoNextTimer);
    drillAutoNextTimer = null;
  }
  if (state) state.drillAutoNextPending = false;
}

function cancelMockSubmitConfirm() {
  if (mockConfirmTimer) {
    clearTimeout(mockConfirmTimer);
    mockConfirmTimer = null;
  }
  if (state?.mock) state.mock.confirmSubmit = false;
}

function stopMemoAutoPlay() {
  memoAutoPlayRunId += 1;
  if (memoAutoPlayTimer) {
    clearTimeout(memoAutoPlayTimer);
    memoAutoPlayTimer = null;
  }
  if (state.memo) state.memo.fcAutoPlay = false;
  if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
    try { window.speechSynthesis.cancel(); } catch {}
  }
}

const INIT_MEMO_PREFS = loadMemoPrefs();
const INIT_DRILL_PREFS = loadDrillPrefs();
const INIT_DRILL_SESSION = loadDrillSession();

function getInitialMode() {
  try {
    const m = new URLSearchParams(window.location.search).get('mode');
    if (['drill', 'mock', 'memo', 'mistakes', 'stats'].includes(m)) return m;
  } catch {}
  return 'drill';
}

function detectPwaEnv() {
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent || '' : '';
  const isStandalone =
    (typeof window !== 'undefined' && window.matchMedia?.('(display-mode: standalone)')?.matches) ||
    (typeof navigator !== 'undefined' && navigator.standalone === true);
  const isAppleMobile =
    /iPhone|iPad|iPod/i.test(ua) ||
    (typeof navigator !== 'undefined' && navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const isIOSChrome = /CriOS/i.test(ua);
  const online = typeof navigator !== 'undefined' ? navigator.onLine !== false : true;
  return { isStandalone, isAppleMobile, isIOSChrome, online };
}

const INIT_PWA_ENV = detectPwaEnv();
let deferredInstallPrompt = null;
let waitingSwWorker = null;

// ===================== STATE =====================
const state = {
  user: null,
  authReady: !isCloudEnabled,
  authNotice: null, // { type: 'warn' | 'err', text, showStandaloneLink }
  syncNotice: null,
  theme: null, // null = system, 'light', 'dark'

  pwa: {
    isStandalone: INIT_PWA_ENV.isStandalone,
    isAppleMobile: INIT_PWA_ENV.isAppleMobile,
    isIOSChrome: INIT_PWA_ENV.isIOSChrome,
    online: INIT_PWA_ENV.online,
    canNativeInstall: false,
    showGuide: false,
    updateReady: false,
  },

  mode: getInitialMode(), // 'drill' | 'mock' | 'memo' | 'mistakes' | 'stats'

  progress: isCloudEnabled ? emptyProgress() : readLocalJson(LS_KEYS.progress, emptyProgress()),
  mistakes: isCloudEnabled ? {} : readLocalJson(LS_KEYS.mistakes, {}),
  examAttempts: isCloudEnabled ? [] : readLocalJson(LS_KEYS.attempts, []),

  // Active in-session drill state
  drillPart: INIT_DRILL_SESSION.part,
  drillFilter: INIT_DRILL_SESSION.filter,
  drillQueue: [],
  drillIdx: 0,
  drillStreak: INIT_DRILL_SESSION.streak,
  drillSelected: null,
  drillShowHint: false,
  drillShowZh: false,
  drillUsedHint: false,
  drillAutoNext: INIT_DRILL_PREFS.autoNext,
  drillUnseenFirst: INIT_DRILL_PREFS.unseenFirst,
  drillAutoNextPending: false,
  drillMastered: readLocalJson(LS_KEYS.drillMastered, {}),
  drillUncertain: readLocalJson(LS_KEYS.drillUncertain, {}),
  drillQuestionShownAt: Date.now(),
  drillLastResponseMs: 0,
  drillLastOutcome: null, // 'mastered' | 'graduated' | 'hint-uncertain' | 'manual-uncertain' | 'wrong' | null
  drillRequeueCurrent: false,
  proficiency: {
    report: null,
    signature: '',
    lastAttemptSig: '',
    loading: false,
    error: '',
  },

  // Part IV reading drill state
  readingIdx: 0,
  readingShowPassageMobile: true,
  readingShowZh: false,
  readingEvidencePara: -1,
  readingAnswers: {},
  readingRevealedZh: {},

  // Timed mock exam state
  mock: {
    questions: [],
    answers: {},
    flags: {},
    idx: 0,
    submitted: false,
    confirmSubmit: false,
    savedToCloud: false,
    showPassageZh: false,
    secsLeft: 65 * 60,
    running: false,
    timerId: null,
    result: null,
    secOffsets: { 1: 0, 2: 0, 3: 0, 4: 0 },
    maxScores: { s1: 15, s2: 10, s3: 15, s4: 30, total: 70 },
  },

  // Mistake notebook & uncertain retest drill state
  mistakeDrill: {
    active: false,
    mode: 'mistakes', // 'mistakes' | 'uncertain'
    queue: [],
    idx: 0,
    selected: null,
    showZh: false,
    usedHint: false,
  },

  // Memorization checklist state
  memo: {
    secId: INIT_MEMO_PREFS.secId,
    grpId: INIT_MEMO_PREFS.grpId,
    viewMode: INIT_MEMO_PREFS.viewMode, // 'list' | 'card'
    query: '',
    filter: 'all', // 'all' | 'unmastered' | 'mastered'
    hideAnswer: false,
    revealed: {},
    mastered: readLocalJson(LS_KEYS.memoMastered, {}),
    starred: readLocalJson(LS_KEYS.memoStarred, {}),
    daily: loadMemoDaily(),
    fcQueue: [],
    fcFlipped: false,
    fcShuffle: INIT_MEMO_PREFS.fcShuffle,
    fcAutoSpeak: INIT_MEMO_PREFS.fcAutoSpeak,
    fcBatchSize: INIT_MEMO_PREFS.fcBatchSize,
    fcSwap: INIT_MEMO_PREFS.fcSwap,
    fcAutoPlay: false,
    speechRate: INIT_MEMO_PREFS.speechRate,
    zenMode: false,
    fcSessionDone: 0,
    fcScopeKey: '',
  },
};

let unsubProgress = null;
let unsubMistakes = null;
let unsubAttempts = null;
let unsubUserSync = null;
let userSyncHydrated = false;
let userSyncWriteTimer = null;

const LAST_UID_KEY = 'eap_last_uid_v1';
const VALID_ID_RE = /^[a-zA-Z0-9_-]+$/;

function mapToCsv(map, maxBytes) {
  const ids = Object.keys(map || {}).filter((k) => map[k] && VALID_ID_RE.test(k));
  ids.sort();
  const out = [];
  let len = 0;
  for (const id of ids) {
    const add = out.length ? id.length + 1 : id.length;
    if (len + add > maxBytes) break;
    out.push(id);
    len += add;
  }
  return out.join(',');
}

function csvToMap(csv) {
  const m = {};
  if (!csv || typeof csv !== 'string') return m;
  csv.split(',').forEach((raw) => {
    const id = raw.trim();
    if (id && VALID_ID_RE.test(id)) m[id] = true;
  });
  return m;
}

function encodeDrillSyncCsv(masteredMap, uncertainMap, maxBytes) {
  const merged = {};
  Object.keys(masteredMap || {}).forEach((k) => {
    if (masteredMap[k] && VALID_ID_RE.test(k) && !k.startsWith('u-')) merged[k] = true;
  });
  Object.keys(uncertainMap || {}).forEach((k) => {
    if (uncertainMap[k] && !merged[k] && VALID_ID_RE.test(k) && !k.startsWith('u-')) {
      merged[`u-${k}`] = true;
    }
  });
  return mapToCsv(merged, maxBytes);
}

function decodeDrillSyncCsv(csv) {
  const mastered = {};
  const uncertain = {};
  if (!csv || typeof csv !== 'string') return { mastered, uncertain };
  csv.split(',').forEach((raw) => {
    const token = raw.trim();
    if (!token || !VALID_ID_RE.test(token)) return;
    if (token.startsWith('u-')) {
      const id = token.slice(2);
      if (id && VALID_ID_RE.test(id)) uncertain[id] = true;
    } else {
      mastered[token] = true;
    }
  });
  Object.keys(mastered).forEach((id) => { delete uncertain[id]; });
  return { mastered, uncertain };
}

function buildUserSyncPayload(uid) {
  const t = todayKey();
  const daily = state.memo.daily?.date === t ? state.memo.daily : { date: t, count: 0 };
  const validPart = ['p1', 'p2', 'p3', 'p4'].includes(state.drillPart) ? state.drillPart : 'p1';
  const safeFilter = String(state.drillFilter || 'all').slice(0, 48) || 'all';
  return {
    ownerId: uid,
    drillMasteredCsv: encodeDrillSyncCsv(state.drillMastered, state.drillUncertain, 8000),
    drillPart: validPart,
    drillFilter: safeFilter,
    drillStreak: Math.max(0, Math.min(10000, Math.trunc(Number(state.drillStreak) || 0))),
    drillIdx: Math.max(0, Math.min(10000, Math.trunc(Number(state.drillIdx) || 0))),
    memoMasteredCsv: mapToCsv(state.memo.mastered, 16000),
    memoStarredCsv: mapToCsv(state.memo.starred, 16000),
    memoDailyDate: t,
    memoDailyCount: Math.max(0, Math.min(5000, Math.trunc(Number(daily.count) || 0))),
    updatedAt: serverTimestamp(),
  };
}

async function persistUserSyncNow() {
  if (!isCloudEnabled || !db || !auth?.currentUser) return;
  if (userSyncWriteTimer) {
    clearTimeout(userSyncWriteTimer);
    userSyncWriteTimer = null;
  }
  const uid = auth.currentUser.uid;
  try {
    await setDoc(doc(db, 'userSync', uid), buildUserSyncPayload(uid));
  } catch (err) {
    try {
      handleFirestoreError(err, OperationType.WRITE, `userSync/${uid}`);
    } catch {
      // Non-fatal; localStorage copy remains intact
    }
  }
}

function scheduleUserSync(immediate = false) {
  if (!isCloudEnabled || !db || !auth?.currentUser || !userSyncHydrated) return;
  if (userSyncWriteTimer) {
    clearTimeout(userSyncWriteTimer);
    userSyncWriteTimer = null;
  }
  if (immediate) {
    persistUserSyncNow();
  } else {
    userSyncWriteTimer = setTimeout(() => {
      userSyncWriteTimer = null;
      persistUserSyncNow();
    }, 500);
  }
}

function esc(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function shuffle(arr) {
  const a = arr.slice();
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function canPersistPersonalData() {
  return !isCloudEnabled || !!auth?.currentUser;
}

// ===================== QUESTION BUILDERS =====================
function extractPart2Hint(explain) {
  const s = String(explain || '');
  let m = s.match(/解析：([^；;。]+)/);
  if (m) return `同义词群核心含义：${m[1].trim()}（找出偏离此义的 1 个词）`;
  m = s.match(/同属「[^（]+（([^）]+)）」/);
  if (m) return `同义词群核心含义：${m[1].trim()}（找出偏离此义的 1 个词）`;
  m = s.match(/均表[^「]*「([^」]+)」/);
  if (m) return `同义词群核心含义：${m[1].trim()}（找出偏离此义的 1 个词）`;
  return '';
}

const PROMPT_ZH_MAP = {};
BANK.part1.forEach((x) => { if (x.promptZh) PROMPT_ZH_MAP[x.id] = x.promptZh; });
BANK.part2.forEach((x) => { const h = extractPart2Hint(x.explain); if (h) PROMPT_ZH_MAP[x.id] = h; });
BANK.part3.forEach((x) => { if (x.promptZh) PROMPT_ZH_MAP[x.id] = x.promptZh; });
BANK.part4.forEach((p) => p.questions.forEach((q) => { if (q.promptZh) PROMPT_ZH_MAP[q.id] = q.promptZh; }));

function lookupPromptZh(id) {
  return PROMPT_ZH_MAP[id] || '';
}

function renderPromptZh(zh, isHint = false) {
  if (!zh) return '';
  return `<div class="prompt-zh ${isHint ? 'is-hint' : ''}"><strong>${isHint ? '💡 中文提示：' : '题干翻译：'}</strong>${esc(zh)}</div>`;
}

function getQuestionSpeechText(q, done = false) {
  if (!q) return '';
  if (q.part === 'p1') {
    return done && q.answer ? `${q.answer}. ${q.prompt}` : q.prompt;
  }
  if (q.part === 'p2') {
    const opts = q.options || q._options || [];
    return opts.join(', ');
  }
  if (q.part === 'p3') {
    const fill = done && q.answer ? q.answer : 'blank';
    return String(q.prompt || '').replace(/_{2,}/g, fill);
  }
  return q.prompt || '';
}

function makeP1(item) {
  const ansKey = String(item.answer || '').trim().toLowerCase();
  const defKey = String(item.def || '').trim().toLowerCase();
  const seenAns = new Set([ansKey]);
  const dists = [];
  for (const x of shuffle(BANK.part1)) {
    const ak = String(x.answer || '').trim().toLowerCase();
    const dk = String(x.def || '').trim().toLowerCase();
    if (!ak || seenAns.has(ak) || dk === defKey) continue;
    seenAns.add(ak);
    dists.push(x.answer);
    if (dists.length === 3) break;
  }
  return {
    id: item.id,
    part: 'p1',
    meta: `Part I · Unit ${item.unit} (${item.group})`,
    instruction: 'Choose the word that best matches the definition:',
    prompt: item.def,
    promptZh: item.promptZh || '',
    options: shuffle([item.answer, ...dists]),
    answer: item.answer,
    explain: `正确答案：${item.answer}（${item.zh}）= ${item.def}`,
  };
}

function makeP2(item) {
  return {
    id: item.id,
    part: 'p2',
    meta: `Part II · ${item.source}`,
    instruction: 'Choose the word which is NOT synonymous to the others:',
    prompt: '以下 4 个词中，哪一个「不是」其余三个词的同义词？',
    promptZh: extractPart2Hint(item.explain),
    options: shuffle(item.options),
    answer: item.answer,
    explain: item.explain,
  };
}

function makeP3(item) {
  const twinTag = /#\d+a$/.test(item.source) ? ' · 同句空1' : /#\d+b$/.test(item.source) ? ' · 同句空2' : '';
  return {
    id: item.id,
    part: 'p3',
    meta: `Part III · ${item.source}${twinTag}`,
    instruction: 'Choose the ONE choice that best completes the sentence:',
    prompt: item.sentence,
    promptZh: item.promptZh || '',
    clue: item.clue,
    options: shuffle(item.options),
    answer: item.answer,
    explain: `正确答案：${item.answer}。${item.explain}`,
  };
}

function lookupOptionsForMistake(m) {
  if (m.part === 'p1') {
    const found = BANK.part1.find((x) => x.id === m.questionId);
    if (found) return makeP1(found).options;
  } else if (m.part === 'p2') {
    const found = BANK.part2.find((x) => x.id === m.questionId);
    if (found) return shuffle(found.options);
  } else if (m.part === 'p3') {
    const found = BANK.part3.find((x) => x.id === m.questionId);
    if (found) return shuffle(found.options);
  } else if (m.part === 'p4') {
    for (const p of BANK.part4) {
      const q = p.questions.find((x) => x.id === m.questionId);
      if (q) return shuffle(q.options);
    }
  }
  return [m.answer];
}

function lookupQuestionById(qid) {
  const p1 = BANK.part1.find((x) => x.id === qid);
  if (p1) {
    const built = makeP1(p1);
    return { questionId: qid, ...built, _options: built.options };
  }
  const p2 = BANK.part2.find((x) => x.id === qid);
  if (p2) {
    const built = makeP2(p2);
    return { questionId: qid, ...built, _options: built.options };
  }
  const p3 = BANK.part3.find((x) => x.id === qid);
  if (p3) {
    const built = makeP3(p3);
    return { questionId: qid, ...built, _options: built.options };
  }
  for (let pi = 0; pi < BANK.part4.length; pi++) {
    const p = BANK.part4[pi];
    const q = p.questions.find((x) => x.id === qid);
    if (q) {
      return {
        questionId: qid,
        id: qid,
        part: 'p4',
        passageIdx: pi,
        meta: `Part IV · Passage ${pi + 1} (${q.type})`,
        prompt: q.prompt,
        answer: q.answer,
        explain: q.explain,
        _options: shuffle(q.options),
      };
    }
  }
  return null;
}

// ===================== CLOUD SYNC & STORAGE =====================
function teardownListeners() {
  unsubProgress?.();
  unsubMistakes?.();
  unsubAttempts?.();
  unsubUserSync?.();
  unsubProgress = null;
  unsubMistakes = null;
  unsubAttempts = null;
  unsubUserSync = null;
  userSyncHydrated = false;
  if (userSyncWriteTimer) {
    clearTimeout(userSyncWriteTimer);
    userSyncWriteTimer = null;
  }
}

function attachUserListeners(user) {
  if (!isCloudEnabled || !db) return;
  teardownListeners();
  const uid = user.uid;

  const prevUid = readLocalJson(LAST_UID_KEY, null);
  if (prevUid && prevUid !== uid) {
    state.drillMastered = {};
    state.drillUncertain = {};
    state.drillStreak = 0;
    state.memo.mastered = {};
    state.memo.starred = {};
    state.memo.daily = { date: todayKey(), count: 0 };
    saveDrillMastered({}, false);
    saveDrillUncertain({}, false);
    saveMemoMastered({}, false);
    saveMemoStarred({}, false);
    writeLocalJson(LS_KEYS.memoDaily, state.memo.daily);
    writeLocalJson(LS_KEYS.drillSession, {});
  }
  writeLocalJson(LAST_UID_KEY, uid);

  unsubProgress = onSnapshot(
    doc(db, 'studyProgress', uid),
    (snap) => {
      if (snap.exists()) {
        const d = snap.data();
        state.progress = {
          p1Correct: Number(d.p1Correct || 0),
          p1Total: Number(d.p1Total || 0),
          p2Correct: Number(d.p2Correct || 0),
          p2Total: Number(d.p2Total || 0),
          p3Correct: Number(d.p3Correct || 0),
          p3Total: Number(d.p3Total || 0),
          p4Correct: Number(d.p4Correct || 0),
          p4Total: Number(d.p4Total || 0),
        };
      } else {
        state.progress = emptyProgress();
      }
      render();
    },
    (err) => {
      try {
        handleFirestoreError(err, OperationType.GET, `studyProgress/${uid}`);
      } catch {
        state.syncNotice = '同步学习进度时遇到权限或网络问题，请稍后刷新重试。';
        render();
      }
    }
  );

  const qMistakes = query(collection(db, 'mistakes'), where('ownerId', '==', uid));
  unsubMistakes = onSnapshot(
    qMistakes,
    (snap) => {
      const next = {};
      snap.forEach((docSnap) => {
        const d = docSnap.data();
        next[d.questionId] = { docId: docSnap.id, ...d };
      });
      state.mistakes = next;
      render();
    },
    (err) => {
      try {
        handleFirestoreError(err, OperationType.LIST, 'mistakes');
      } catch {
        state.syncNotice = '读取云端错题本失败，请稍后重试。';
        render();
      }
    }
  );

  const qAttempts = query(collection(db, 'examAttempts'), where('ownerId', '==', uid));
  unsubAttempts = onSnapshot(
    qAttempts,
    (snap) => {
      const list = [];
      snap.forEach((docSnap) => {
        list.push({ id: docSnap.id, ...docSnap.data() });
      });
      list.sort((a, b) => (b.createdAt?.seconds || 0) - (a.createdAt?.seconds || 0));
      state.examAttempts = list;
      render();
    },
    (err) => {
      try {
        handleFirestoreError(err, OperationType.LIST, 'examAttempts');
      } catch {
        state.syncNotice = '读取历史模考记录失败，请稍后重试。';
        render();
      }
    }
  );

  unsubUserSync = onSnapshot(
    doc(db, 'userSync', uid),
    (snap) => {
      if (!snap.exists()) {
        userSyncHydrated = true;
        persistUserSyncNow();
        return;
      }
      if (userSyncHydrated && snap.metadata?.hasPendingWrites) {
        return;
      }
      const d = snap.data();
      const { mastered: cloudDrill, uncertain: cloudUncertain } = decodeDrillSyncCsv(d.drillMasteredCsv);
      const cloudMemo = csvToMap(d.memoMasteredCsv);
      const cloudStar = csvToMap(d.memoStarredCsv);
      const t = todayKey();
      const cloudDailyCount = d.memoDailyDate === t ? Number(d.memoDailyCount || 0) : 0;

      if (!userSyncHydrated) {
        const localDrillCount = Object.keys(state.drillMastered).length;
        const mergedDrill = { ...cloudDrill, ...state.drillMastered };
        const mergedUncertain = { ...cloudUncertain, ...state.drillUncertain };
        Object.keys(mergedDrill).forEach((id) => { delete mergedUncertain[id]; });
        const mergedMemo = { ...cloudMemo, ...state.memo.mastered };
        const mergedStar = { ...cloudStar, ...state.memo.starred };
        const localDailyCount = state.memo.daily?.date === t ? Number(state.memo.daily.count || 0) : 0;
        const mergedDailyCount = Math.max(cloudDailyCount, localDailyCount);

        const localHasExtra =
          Object.keys(mergedDrill).length > Object.keys(cloudDrill).length ||
          Object.keys(mergedUncertain).length > Object.keys(cloudUncertain).length ||
          Object.keys(mergedMemo).length > Object.keys(cloudMemo).length ||
          Object.keys(mergedStar).length > Object.keys(cloudStar).length ||
          mergedDailyCount > cloudDailyCount;

        const cloudAddedDrill = Object.keys(mergedDrill).length > localDrillCount;
        state.drillMastered = mergedDrill;
        state.drillUncertain = mergedUncertain;
        state.memo.mastered = mergedMemo;
        state.memo.starred = mergedStar;
        state.memo.daily = { date: t, count: mergedDailyCount };
        state.memo.fcScopeKey = '';

        saveDrillMastered(mergedDrill, false);
        saveDrillUncertain(mergedUncertain, false);
        saveMemoMastered(mergedMemo, false);
        saveMemoStarred(mergedStar, false);
        writeLocalJson(LS_KEYS.memoDaily, state.memo.daily);

        if (localDrillCount === 0 && (Object.keys(cloudDrill).length > 0 || Number(d.drillStreak || 0) > 0)) {
          if (['p1', 'p2', 'p3', 'p4'].includes(d.drillPart)) state.drillPart = d.drillPart;
          if (typeof d.drillFilter === 'string' && d.drillFilter) state.drillFilter = d.drillFilter;
          state.drillStreak = Math.max(state.drillStreak, Number(d.drillStreak || 0));
          rebuildDrillQueue(true, false);
        } else if (cloudAddedDrill && state.drillSelected === null && state.drillPart !== 'p4' && state.drillQueue.length) {
          const curQ = state.drillQueue[state.drillIdx % state.drillQueue.length];
          if (state.drillIdx === 0) {
            rebuildDrillQueue(true, false);
          } else if (state.drillUnseenFirst && curQ && state.drillMastered[curQ.id]) {
            const nextUnseen = findNextUnseenIdx(state.drillQueue, state.drillIdx, true);
            if (nextUnseen >= 0) {
              state.drillIdx = nextUnseen;
              saveDrillSession(false);
            }
          }
        }

        userSyncHydrated = true;
        if (localHasExtra) persistUserSyncNow();
        render();
      } else {
        const prevDrillCount = Object.keys(state.drillMastered).length;
        state.drillMastered = cloudDrill;
        state.drillUncertain = cloudUncertain;
        state.memo.mastered = cloudMemo;
        state.memo.starred = cloudStar;
        state.memo.daily = { date: t, count: cloudDailyCount };
        state.drillStreak = Number(d.drillStreak || 0);
        state.memo.fcScopeKey = '';

        saveDrillMastered(cloudDrill, false);
        saveDrillUncertain(cloudUncertain, false);
        saveMemoMastered(cloudMemo, false);
        saveMemoStarred(cloudStar, false);
        writeLocalJson(LS_KEYS.memoDaily, state.memo.daily);

        if (Object.keys(cloudDrill).length !== prevDrillCount && state.drillSelected === null) {
          if (state.drillUnseenFirst && state.drillPart !== 'p4' && state.drillQueue.length) {
            const curQ = state.drillQueue[state.drillIdx % state.drillQueue.length];
            if (curQ && state.drillMastered[curQ.id]) {
              const nextUnseen = findNextUnseenIdx(state.drillQueue, state.drillIdx, true);
              if (nextUnseen >= 0) state.drillIdx = nextUnseen;
            }
          }
          saveDrillSession(false);
        }
        render();
      }
    },
    (err) => {
      try {
        handleFirestoreError(err, OperationType.GET, `userSync/${uid}`);
      } catch {
        // Non-fatal fallback to localStorage
      }
    }
  );
}

if (isCloudEnabled && auth) {
  onAuthStateChanged(auth, (user) => {
    state.user = user;
    state.authReady = true;
    state.authNotice = null;
    if (user) {
      attachUserListeners(user);
    } else {
      teardownListeners();
      state.mistakes = {};
      state.examAttempts = [];
      state.progress = emptyProgress();
    }
    render();
  });
}

async function ensureSignedInForSave() {
  if (!isCloudEnabled) return { uid: 'local' };
  if (auth.currentUser) return auth.currentUser;
  const res = await signInWithGoogle();
  if (res.redirected) return null;
  if (res.user) {
    state.authNotice = null;
    return res.user;
  }
  state.authNotice = {
    type: res.needsStandalone ? 'warn' : 'err',
    text: res.needsStandalone
      ? '当前窗口拦截了登录弹窗或处于内嵌预览，请点击右侧按钮在浏览器新标签页打开后登录。'
      : `登录未完成（${res.errorCode || '请重试'}）。如刚上线，请等待约 60 秒后刷新重试。`,
    showStandaloneLink: res.needsStandalone,
  };
  render();
  return null;
}

async function persistProgressDelta(deltas) {
  const nextCounts = {
    p1Correct: Math.min(100000, state.progress.p1Correct + (deltas.p1Correct || 0)),
    p1Total: Math.min(100000, state.progress.p1Total + (deltas.p1Total || 0)),
    p2Correct: Math.min(100000, state.progress.p2Correct + (deltas.p2Correct || 0)),
    p2Total: Math.min(100000, state.progress.p2Total + (deltas.p2Total || 0)),
    p3Correct: Math.min(100000, state.progress.p3Correct + (deltas.p3Correct || 0)),
    p3Total: Math.min(100000, state.progress.p3Total + (deltas.p3Total || 0)),
    p4Correct: Math.min(100000, state.progress.p4Correct + (deltas.p4Correct || 0)),
    p4Total: Math.min(100000, state.progress.p4Total + (deltas.p4Total || 0)),
  };

  if (!isCloudEnabled) {
    state.progress = nextCounts;
    writeLocalJson(LS_KEYS.progress, nextCounts);
    render();
    return;
  }

  const user = auth.currentUser;
  if (!user) return;
  const uid = user.uid;
  try {
    await setDoc(doc(db, 'studyProgress', uid), {
      ownerId: uid,
      ...nextCounts,
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `studyProgress/${uid}`);
  }
}

async function saveMistakeDoc(q, requireSignIn = false) {
  const safeQid = String(q.id).replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 48);
  const prevCount = state.mistakes[safeQid]?.wrongCount || 0;
  const basePayload = {
    questionId: safeQid,
    part: q.part,
    meta: String(q.meta || '').slice(0, 160),
    prompt: String(q.prompt || '').slice(0, 800),
    answer: String(q.answer || '').slice(0, 240),
    explain: String(q.explain || '').slice(0, 800),
    wrongCount: Math.min(999, prevCount + 1),
  };

  if (!isCloudEnabled) {
    state.mistakes = {
      ...state.mistakes,
      [safeQid]: { docId: `local_${safeQid}`, ...basePayload, updatedAt: Date.now() },
    };
    writeLocalJson(LS_KEYS.mistakes, state.mistakes);
    render();
    return true;
  }

  const user = requireSignIn ? await ensureSignedInForSave() : auth.currentUser;
  if (!user) return false;
  const uid = user.uid;
  const docId = `${uid}_${safeQid}`;
  try {
    await setDoc(doc(db, 'mistakes', docId), {
      ownerId: uid,
      ...basePayload,
      updatedAt: serverTimestamp(),
    });
    return true;
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `mistakes/${docId}`);
  }
}

async function removeMistakeDoc(questionId) {
  if (!isCloudEnabled) {
    const next = { ...state.mistakes };
    delete next[questionId];
    state.mistakes = next;
    writeLocalJson(LS_KEYS.mistakes, state.mistakes);
    render();
    return;
  }

  const user = auth.currentUser;
  if (!user) return;
  const existing = state.mistakes[questionId];
  const docId = existing?.docId || `${user.uid}_${questionId}`;
  try {
    await deleteDoc(doc(db, 'mistakes', docId));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `mistakes/${docId}`);
  }
}

async function saveExamAttemptDoc(resObj, wrongList) {
  if (!isCloudEnabled) {
    const localRecord = {
      id: `local_${Date.now()}`,
      totalScore: resObj.total,
      part1Score: resObj.s1,
      part2Score: resObj.s2,
      part3Score: resObj.s3,
      part4Score: resObj.s4,
      maxTotal: resObj.maxTotal,
      maxS1: resObj.maxS1,
      maxS2: resObj.maxS2,
      maxS3: resObj.maxS3,
      maxS4: resObj.maxS4,
      answeredCount: resObj.answered,
      durationSeconds: resObj.elapsed,
      createdAt: { seconds: Math.floor(Date.now() / 1000) },
    };
    state.examAttempts = [localRecord, ...state.examAttempts].slice(0, 30);
    writeLocalJson(LS_KEYS.attempts, state.examAttempts);
    await persistProgressDelta(resObj.deltas);
    for (const wq of wrongList) {
      await saveMistakeDoc(wq, false);
    }
    state.mock.savedToCloud = true;
    state.syncNotice = '本次模考成绩与错题已保存至本地浏览器！';
    render();
    return true;
  }

  const user = await ensureSignedInForSave();
  if (!user) return false;
  const uid = user.uid;
  const payload = {
    ownerId: uid,
    totalScore: resObj.total,
    part1Score: resObj.s1,
    part2Score: resObj.s2,
    part3Score: resObj.s3,
    part4Score: resObj.s4,
    answeredCount: resObj.answered,
    durationSeconds: resObj.elapsed,
    createdAt: serverTimestamp(),
  };
  try {
    await addDoc(collection(db, 'examAttempts'), payload);
    await persistProgressDelta(resObj.deltas);
    for (const wq of wrongList) {
      await saveMistakeDoc(wq, false);
    }
    state.mock.savedToCloud = true;
    state.syncNotice = '本次模考成绩与错题已同步至你的账号！';
    render();
    return true;
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, 'examAttempts');
  }
}

async function resetCloudProgress() {
  if (!isCloudEnabled) {
    state.progress = emptyProgress();
    writeLocalJson(LS_KEYS.progress, state.progress);
    render();
    return;
  }

  const user = await ensureSignedInForSave();
  if (!user) return;
  const uid = user.uid;
  try {
    await setDoc(doc(db, 'studyProgress', uid), {
      ownerId: uid,
      ...emptyProgress(),
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `studyProgress/${uid}`);
  }
}

// ===================== DYNAMIC FILTERS & DRILL LOGIC =====================
function extractSourcePrefix(source) {
  return String(source || '').split(/\s*[·:]\s*/)[0].trim();
}

function buildDynamicFilters() {
  const p1Units = [...new Set(BANK.part1.map((x) => String(x.unit)))].sort((a, b) => Number(a) - Number(b));
  const p1Filters = [['all', `全部 ${P1_COUNT} 题`]].concat(
    p1Units.map((u) => [u, `Unit ${u} (${BANK.part1.filter((x) => String(x.unit) === u).length})`])
  );

  const oddCount = BANK.part2.filter((x) => x.id.startsWith('p2_odd')).length;
  const grpCount = BANK.part2.filter((x) => x.id.startsWith('p2_grp')).length;
  const p2Filters = [['all', `全部 ${P2_COUNT} 题`]];
  if (oddCount) p2Filters.push(['odd', `非同义专项 (${oddCount})`]);
  if (grpCount) p2Filters.push(['grp', `同义词群混测 (${grpCount})`]);

  const p3Prefixes = [...new Set(BANK.part3.map((x) => extractSourcePrefix(x.source)).filter(Boolean))];
  const p3Filters = [['all', `全部 ${P3_COUNT} 题`]].concat(
    p3Prefixes.map((pref) => [
      pref,
      `${pref} (${BANK.part3.filter((x) => extractSourcePrefix(x.source) === pref).length})`,
    ])
  );

  return { p1: p1Filters, p2: p2Filters, p3: p3Filters };
}

const FILTERS = buildDynamicFilters();

function findNextUnseenIdx(queue, startIdx, inclusive = false) {
  const len = queue.length;
  if (!len) return -1;
  const base = ((startIdx % len) + len) % len;
  const startStep = inclusive ? 0 : 1;
  for (let step = startStep; step < len + startStep; step++) {
    const i = (base + step) % len;
    if (!state.drillMastered[queue[i].id]) return i;
  }
  return -1;
}

function rebuildDrillQueue(forceReshuffle = false, syncToCloud = true) {
  cancelDrillAutoNext();
  if (state.drillPart === 'p4') {
    saveDrillSession(syncToCloud);
    return;
  }
  const validFilters = FILTERS[state.drillPart];
  if (validFilters && !validFilters.some(([v]) => v === state.drillFilter)) {
    state.drillFilter = 'all';
  }
  const f = state.drillFilter;
  let pool = [];
  if (state.drillPart === 'p1') {
    pool = BANK.part1.filter((x) => f === 'all' || String(x.unit) === f).map(makeP1);
  } else if (state.drillPart === 'p2') {
    pool = BANK.part2
      .filter((x) => f === 'all' || (f === 'odd' ? x.id.startsWith('p2_odd') : x.id.startsWith('p2_grp')))
      .map(makeP2);
  } else if (state.drillPart === 'p3') {
    pool = BANK.part3.filter((x) => f === 'all' || extractSourcePrefix(x.source) === f).map(makeP3);
  }

  const scopeKey = `${state.drillPart}:${state.drillFilter}`;
  const savedScope = !forceReshuffle ? loadDrillSession().scopes?.[scopeKey] : null;
  if (savedScope && Array.isArray(savedScope.ids) && savedScope.ids.length && pool.length) {
    const byId = new Map(pool.map((q) => [q.id, q]));
    const restored = [];
    const used = new Set();
    for (const id of savedScope.ids) {
      const q = byId.get(id);
      if (q && !used.has(id)) {
        restored.push(q);
        used.add(id);
      }
    }
    const extras = pool.filter((q) => !used.has(q.id));
    state.drillQueue = extras.length ? [...restored, ...shuffle(extras)] : restored;
    const savedIdx = Number(savedScope.idx);
    let idx = Number.isFinite(savedIdx) && savedIdx >= 0 ? savedIdx % state.drillQueue.length : 0;
    if (state.drillUnseenFirst && state.drillQueue[idx] && state.drillMastered[state.drillQueue[idx].id]) {
      const nextUnseen = findNextUnseenIdx(state.drillQueue, idx, true);
      if (nextUnseen >= 0) idx = nextUnseen;
    }
    state.drillIdx = idx;
  } else {
    if (state.drillUnseenFirst) {
      const unseen = pool.filter((x) => !state.drillMastered[x.id]);
      const seen = pool.filter((x) => !!state.drillMastered[x.id]);
      state.drillQueue = [...shuffle(seen), ...shuffle(unseen)];
      state.drillIdx = unseen.length ? seen.length : 0;
    } else {
      state.drillQueue = shuffle(pool);
      state.drillIdx = 0;
    }
  }

  state.drillSelected = null;
  state.drillShowHint = false;
  state.drillShowZh = false;
  state.drillUsedHint = false;
  state.drillRequeueCurrent = false;
  state.drillLastOutcome = null;
  state.drillLastResponseMs = 0;
  state.drillQuestionShownAt = Date.now();
  saveDrillSession(syncToCloud);
}

function markQuestionUncertain(qid, requeueCurrent = false) {
  if (!qid) return;
  delete state.drillMastered[qid];
  state.drillUncertain[qid] = true;
  if (requeueCurrent) state.drillRequeueCurrent = true;
  saveDrillMastered(state.drillMastered, false);
  saveDrillUncertain(state.drillUncertain, true);
}

function markQuestionMastered(qid) {
  if (!qid) return;
  state.drillMastered[qid] = true;
  delete state.drillUncertain[qid];
  state.drillRequeueCurrent = false;
  saveDrillMastered(state.drillMastered, false);
  saveDrillUncertain(state.drillUncertain, true);
}

function advanceDrill(delta) {
  cancelDrillAutoNext();
  const len = state.drillQueue.length;
  if (!len) return;
  const curIdx = ((state.drillIdx % len) + len) % len;
  if (delta > 0 && state.drillRequeueCurrent && len > 1) {
    const [curItem] = state.drillQueue.splice(curIdx, 1);
    const insertAt = Math.min(state.drillQueue.length, curIdx + 7);
    state.drillQueue.splice(insertAt, 0, curItem);
    const startIdx = curIdx % state.drillQueue.length;
    if (state.drillUnseenFirst) {
      const nextUnseen = findNextUnseenIdx(state.drillQueue, startIdx, true);
      state.drillIdx = nextUnseen >= 0 ? nextUnseen : startIdx;
    } else {
      state.drillIdx = startIdx;
    }
  } else if (delta > 0 && state.drillUnseenFirst) {
    const nextUnseen = findNextUnseenIdx(state.drillQueue, curIdx, false);
    state.drillIdx = nextUnseen >= 0 ? nextUnseen : (curIdx + delta + len) % len;
  } else {
    state.drillIdx = (curIdx + delta + len) % len;
  }
  state.drillSelected = null;
  state.drillShowHint = false;
  state.drillShowZh = false;
  state.drillUsedHint = false;
  state.drillRequeueCurrent = false;
  state.drillLastOutcome = null;
  state.drillLastResponseMs = 0;
  state.drillQuestionShownAt = Date.now();
  saveDrillSession();
  render();
}

async function answerDrill(opt) {
  if (state.drillSelected !== null) return;
  cancelDrillAutoNext();
  const q = state.drillQueue[state.drillIdx % state.drillQueue.length];
  state.drillSelected = opt;
  const ok = opt === q.answer;
  const elapsedMs = Math.max(0, Date.now() - (state.drillQuestionShownAt || Date.now()));
  state.drillLastResponseMs = elapsedMs;
  const usedHint = !!(state.drillUsedHint || state.drillShowZh || state.drillShowHint);
  const wasUncertain = !!state.drillUncertain[q.id];
  const slowMs = q.part === 'p3' ? 18000 : 12000;
  const hesitant = elapsedMs >= slowMs;

  state.drillStreak = ok ? state.drillStreak + 1 : 0;
  if (ok) {
    if (usedHint) {
      markQuestionUncertain(q.id, true);
      state.drillLastOutcome = 'hint-uncertain';
    } else {
      markQuestionMastered(q.id);
      state.drillLastOutcome = wasUncertain ? 'graduated' : 'mastered';
    }
  } else {
    if (state.drillMastered[q.id]) {
      delete state.drillMastered[q.id];
      saveDrillMastered(state.drillMastered, true);
    }
    state.drillRequeueCurrent = true;
    state.drillLastOutcome = 'wrong';
  }
  saveDrillSession();
  const shouldAutoNext = ok && !usedHint && state.drillAutoNext;
  state.drillAutoNextPending = shouldAutoNext;
  render();

  requestAnimationFrame(() => {
    const fb = document.querySelector('.one-screen-body .feedback');
    if (fb) {
      try {
        fb.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      } catch {}
    }
  });

  if (shouldAutoNext) {
    const expectedIdx = state.drillIdx;
    const delayMs = hesitant ? 1800 : 1050;
    drillAutoNextTimer = setTimeout(() => {
      drillAutoNextTimer = null;
      if (state.mode === 'drill' && state.drillPart !== 'p4' && state.drillIdx === expectedIdx && state.drillSelected !== null) {
        advanceDrill(1);
      }
    }, delayMs);
  }

  if (canPersistPersonalData()) {
    try {
      await persistProgressDelta({ [`${q.part}Total`]: 1, [`${q.part}Correct`]: ok ? 1 : 0 });
      if (!ok) await saveMistakeDoc(q, false);
    } catch {
      state.syncNotice = '同步答题记录时出错，请检查网络或重新登录。';
      render();
    }
  }
}

// ===================== MOCK EXAM LOGIC =====================
function initMockExam() {
  cancelMockSubmitConfirm();
  if (state.mock.timerId) clearInterval(state.mock.timerId);
  const q1 = shuffle(BANK.part1).slice(0, 15).map((x) => ({ ...makeP1(x), pts: 1, sec: 1 }));
  const q2 = shuffle(BANK.part2).slice(0, 10).map((x) => ({ ...makeP2(x), pts: 1, sec: 2 }));
  const q3 = shuffle(BANK.part3).slice(0, 15).map((x) => ({ ...makeP3(x), pts: 1, sec: 3 }));
  const q4 = [];
  BANK.part4.slice(0, 3).forEach((p, pi) => {
    p.questions.forEach((q, qi) => {
      q4.push({
        id: q.id,
        part: 'p4',
        sec: 4,
        pts: 2,
        meta: `Part IV · Passage ${pi + 1} Q${qi + 1} (${q.type})`,
        instruction: 'Read the passage and choose the best choice (2 pts):',
        passage: p,
        evidence_para: q.evidence_para,
        prompt: q.prompt,
        promptZh: q.promptZh || '',
        options: q.options,
        answer: q.answer,
        explain: q.explain,
      });
    });
  });

  const s1Max = q1.length;
  const s2Max = q2.length;
  const s3Max = q3.length;
  const s4Max = q4.length * 2;
  const secOffsets = {
    1: 0,
    2: q1.length,
    3: q1.length + q2.length,
    4: q1.length + q2.length + q3.length,
  };

  state.mock = {
    questions: [...q1, ...q2, ...q3, ...q4],
    answers: {},
    flags: {},
    idx: 0,
    submitted: false,
    confirmSubmit: false,
    savedToCloud: false,
    showPassageZh: false,
    secsLeft: 65 * 60,
    running: true,
    timerId: null,
    result: null,
    secOffsets,
    maxScores: { s1: s1Max, s2: s2Max, s3: s3Max, s4: s4Max, total: s1Max + s2Max + s3Max + s4Max },
  };
  state.mock.timerId = setInterval(() => {
    if (!state.mock.running || state.mock.submitted) return;
    state.mock.secsLeft = Math.max(0, state.mock.secsLeft - 1);
    const el = document.getElementById('mock-timer-val');
    if (el) el.textContent = fmtClock(state.mock.secsLeft);
    if (state.mock.secsLeft === 0) submitMock();
  }, 1000);
  render();
}

function fmtClock(secs) {
  const m = String(Math.floor(secs / 60)).padStart(2, '0');
  const s = String(secs % 60).padStart(2, '0');
  return `${m}:${s}`;
}

async function submitMock() {
  if (state.mock.submitted) return;
  cancelMockSubmitConfirm();
  state.mock.submitted = true;
  state.mock.running = false;

  let s1 = 0, s2 = 0, s3 = 0, s4 = 0, total = 0;
  const deltas = { p1Correct: 0, p1Total: 0, p2Correct: 0, p2Total: 0, p3Correct: 0, p3Total: 0, p4Correct: 0, p4Total: 0 };
  const wrongList = [];

  let newDrillState = false;
  let flaggedRightCount = 0;
  state.mock.questions.forEach((q, i) => {
    const ok = state.mock.answers[i] === q.answer;
    deltas[`${q.part}Total`] += 1;
    if (ok) {
      total += q.pts;
      deltas[`${q.part}Correct`] += 1;
      if (q.sec === 1) s1 += q.pts;
      if (q.sec === 2) s2 += q.pts;
      if (q.sec === 3) s3 += q.pts;
      if (q.sec === 4) s4 += q.pts;
      if (state.mock.flags[i]) {
        flaggedRightCount += 1;
        delete state.drillMastered[q.id];
        state.drillUncertain[q.id] = true;
        newDrillState = true;
      } else if (!state.drillMastered[q.id] || state.drillUncertain[q.id]) {
        state.drillMastered[q.id] = true;
        delete state.drillUncertain[q.id];
        newDrillState = true;
      }
    } else {
      wrongList.push(q);
    }
  });
  if (newDrillState) {
    saveDrillMastered(state.drillMastered, false);
    saveDrillUncertain(state.drillUncertain, true);
  }

  const elapsed = 65 * 60 - state.mock.secsLeft;
  const ms = state.mock.maxScores;
  state.mock.result = {
    total, s1, s2, s3, s4,
    maxTotal: ms.total,
    maxS1: ms.s1,
    maxS2: ms.s2,
    maxS3: ms.s3,
    maxS4: ms.s4,
    answered: Object.keys(state.mock.answers).length,
    elapsed,
    deltas,
    wrongList,
    flaggedRightCount,
  };
  render();

  if (canPersistPersonalData()) {
    await saveExamAttemptDoc(state.mock.result, wrongList);
  }
}

// ===================== RENDERERS =====================
function renderHeader() {
  const p = state.progress;
  const totT = p.p1Total + p.p2Total + p.p3Total + p.p4Total;
  const totC = p.p1Correct + p.p2Correct + p.p3Correct + p.p4Correct;
  const accStr = totT ? `${Math.round((totC / totT) * 100)}%` : '--';
  const mCnt = Object.keys(state.mistakes).length;

  const authBtn = !isCloudEnabled
    ? `<span class="badge badge-muted">本地<span class="mobile-hide">离线模式</span></span>`
    : state.user
    ? `<div class="row-gap" style="flex-wrap:nowrap;">
         <span class="badge badge-muted mobile-hide">${esc(state.user.displayName || state.user.email || '已登录')}</span>
         <button class="btn btn-sm" data-action="signout">退出</button>
       </div>`
    : `<button class="btn btn-primary btn-sm" data-action="signin"><span class="mobile-hide">Google </span>登录<span class="mobile-hide">同步错题</span></button>`;

  const standaloneLink = isCloudEnabled && (isEmbeddedPreview() || state.authNotice?.showStandaloneLink)
    ? `<a class="btn btn-sm btn-soft" href="${esc(getStandaloneUrl())}" target="_blank" rel="noopener noreferrer">Open in Browser to Sign In</a>`
    : '';

  const noticeHtml = state.authNotice
    ? `<div class="alert-banner ${state.authNotice.type === 'err' ? 'err' : ''}" role="alert">
         <span>${esc(state.authNotice.text)}</span>
         ${standaloneLink}
       </div>`
    : '';

  const syncHtml = state.syncNotice
    ? `<div class="alert-banner" role="status">
         <span>${esc(state.syncNotice)}</span>
         <button class="btn btn-sm" data-action="dismiss-sync">知道了</button>
       </div>`
    : '';

  const pwaInstallBtn =
    !state.pwa.isStandalone && (state.pwa.canNativeInstall || state.pwa.isAppleMobile)
      ? `<button class="btn btn-sm btn-soft" data-action="pwa-install" title="安装到手机/平板桌面，全屏离线像 App 一样使用" aria-label="添加到主屏幕">📲<span class="mobile-hide"> 装到桌面</span></button>`
      : '';

  const pwaGuideHtml = state.pwa.showGuide && !state.pwa.isStandalone
    ? `<div class="pwa-guide-card" role="region" aria-label="添加到主屏幕指南">
         <div class="row-between">
           <strong>📲 添加到主屏幕 · 当独立 App 全屏离线使用</strong>
           <button class="btn btn-sm" data-action="pwa-close-guide">收起</button>
         </div>
         <div class="pwa-guide-steps">
           ${
             state.pwa.isIOSChrome
               ? `<span class="pwa-step-chip">① 点右上角地址栏「分享 ⎙」</span>
                  <span class="pwa-step-chip">② 下滑选「添加到主屏幕」</span>
                  <span class="pwa-step-chip">③ 点右上角「添加」完成</span>`
               : `<span class="pwa-step-chip">① 点底部（iPad 右上角）「分享 ⎙」</span>
                  <span class="pwa-step-chip">② 下滑选「添加到主屏幕」</span>
                  <span class="pwa-step-chip">③ 点右上角「添加」完成</span>`
           }
         </div>
         <div class="muted" style="font-size:12px;">
           ${
             state.pwa.isIOSChrome
               ? '提示：添加到桌面后从主屏幕「EAP 刷题」图标打开，无浏览器地址栏、支持断网刷题（若 Chrome 未见该选项，用 Safari 打开执行同样步骤即可）。'
               : `提示：添加后从桌面「EAP 刷题」图标进入，自动全屏无地址栏，全部 ${TOTAL_COUNT} 道题库与背诵清单均已离线缓存，没网也能刷。`
           }
         </div>
       </div>`
    : '';

  const offlineHtml = !state.pwa.online
    ? `<div class="alert-banner" role="status">
         <span>📡 当前处于离线模式 · 全部题库与背诵清单均可照常使用${isCloudEnabled ? '，恢复联网后自动同步云端' : ''}。</span>
       </div>`
    : '';

  const updateHtml = state.pwa.updateReady
    ? `<div class="alert-banner" role="status">
         <span>✨ 已检测到新版本并完成离线缓存，刷新即可生效。</span>
         <button class="btn btn-primary btn-sm" data-action="pwa-apply-update">立即更新</button>
       </div>`
    : '';

  return `
    <header class="card stack">
      <div class="row-between header-top">
        <div style="min-width:0;flex:1;">
          <div class="row-gap mobile-hide compact-hide" style="margin-bottom:4px;">
            <span class="badge">前 70% 客观单选 + 100% 全卷背诵</span>
            <span class="badge badge-muted">${TOTAL_COUNT} 题刷题 · ${MEMO_TOTAL} 条开背清单</span>
          </div>
          <h1 class="title">学术英语 · Part I–VI 冲刺</h1>
          <p class="subtitle mobile-hide compact-hide">I 释义(15%) · II 非同义(10%) · III 搭配(15%) · IV 阅读(30%) · V 改写(15%) · VI 摘要(15%)</p>
        </div>
        <div class="row-gap" style="flex-wrap:nowrap;flex-shrink:0;">
          <span class="badge badge-muted mono mobile-only">${accStr}</span>
          ${pwaInstallBtn}
          <button class="btn btn-sm" data-action="toggle-theme" aria-label="切换深浅色">${state.theme === 'dark' ? '浅色' : '深色'}</button>
          ${authBtn}
        </div>
      </div>

      ${updateHtml}
      ${offlineHtml}
      ${pwaGuideHtml}
      ${noticeHtml}
      ${syncHtml}

      <div class="row-between header-nav-row">
        <nav class="tabs" role="tablist">
          <button class="tab-btn ${state.mode === 'drill' ? 'active' : ''}" data-mode="drill">专项刷题</button>
          <button class="tab-btn ${state.mode === 'mock' ? 'active' : ''}" data-mode="mock">70 分模考</button>
          <button class="tab-btn ${state.mode === 'memo' ? 'active' : ''}" data-mode="memo">直接开背 (${memoMasteredCount()}/${MEMO_TOTAL})</button>
          <button class="tab-btn ${state.mode === 'mistakes' ? 'active' : ''}" data-mode="mistakes">错题本 (${mCnt}${Object.keys(state.drillUncertain || {}).filter((k) => state.drillUncertain[k] && !state.drillMastered[k]).length ? `+${Object.keys(state.drillUncertain || {}).filter((k) => state.drillUncertain[k] && !state.drillMastered[k]).length}🎲` : ''})</button>
          <button class="tab-btn ${state.mode === 'stats' ? 'active' : ''}" data-mode="stats">智能分析</button>
        </nav>
        <div class="kpi-strip mobile-hide">
          <div class="kpi-box"><div class="kpi-lbl">${isCloudEnabled ? '云端正确率' : '累计正确率'}</div><div class="kpi-val">${accStr}</div></div>
          <div class="kpi-box"><div class="kpi-lbl">待清错题</div><div class="kpi-val" style="color:var(--error)">${mCnt}</div></div>
        </div>
      </div>
    </header>
  `;
}

function renderDrill() {
  const partBtns = [
    ['p1', `Part I 释义 (${P1_COUNT})`],
    ['p2', `Part II 非同义 (${P2_COUNT})`],
    ['p3', `Part III 单句/搭配 (${P3_COUNT})`],
    ['p4', `Part IV ${P4_PASSAGE_COUNT}篇阅读 (${P4_COUNT})`],
  ]
    .map(([k, lbl]) => `<button class="pill ${state.drillPart === k ? 'active' : ''}" data-dpart="${k}">${lbl}</button>`)
    .join('');

  if (state.drillPart === 'p4') {
    const passage = BANK.part4[state.readingIdx];
    if (!passage) return '<section class="card">暂无阅读题目。</section>';
    const pTabs = BANK.part4
      .map((_, i) => `<button class="pill ${i === state.readingIdx ? 'active' : ''}" data-ridx="${i}">Passage ${i + 1}</button>`)
      .join('');

    const paraHtml = passage.paragraphs
      .map(
        (txt, i) => `
          <p class="para ${state.readingEvidencePara === i ? 'hl' : ''}">${esc(txt)}</p>
          ${state.readingShowZh && passage.paragraphsZh?.[i] ? `<p class="para-zh">${esc(passage.paragraphsZh[i])}</p>` : ''}
        `
      )
      .join('');

    const qHtml = passage.questions
      .map((q, qi) => {
        const chosen = state.readingAnswers[q.id];
        const done = chosen !== undefined;
        const ok = chosen === q.answer;
        const saved = !!state.mistakes[q.id];
        const zhOpen = !!state.readingRevealedZh[q.id];
        const isUncertainQ = !!state.drillUncertain[q.id] && !state.drillMastered[q.id];
        return `
          <div class="subcard stack">
            <div class="row-between">
              <div class="row-gap">
                <span class="badge">Q${qi + 1} · ${esc(q.type)} (2分)</span>
                ${isUncertainQ ? '<span class="badge" style="background:var(--warning-soft);color:var(--warning);">🎲 待巩固</span>' : ''}
              </div>
              <div class="row-gap">
                <button class="btn btn-sm" data-rspeak="${q.id}" title="朗读题干">🔊</button>
                <button class="btn btn-sm" data-hl-para="${q.evidence_para}">定位证据段 [${q.evidence_para + 1}]</button>
              </div>
            </div>
            <div class="${!done && q.promptZh ? `prompt-tappable ${zhOpen ? 'hint-open' : ''}` : ''}" ${!done && q.promptZh ? `data-r-zh="${q.id}" role="button" tabindex="0"` : ''}>
              <div style="font-weight:600;font-size:14.5px;">${esc(q.prompt)}</div>
              ${!done && q.promptZh ? `<div class="prompt-hint-cue">${zhOpen ? '💡 点题干收起中文提示' : '💡 点题干看中文提示'}</div>` : ''}
            </div>
            ${done ? renderPromptZh(q.promptZh, false) : zhOpen ? renderPromptZh(q.promptZh, true) : ''}
            <div class="stack">
              ${q.options
                .map((o, oi) => {
                  let cls = 'opt-btn';
                  if (done) {
                    if (o === q.answer) cls += ' correct';
                    else if (o === chosen) cls += ' wrong';
                  }
                  return `<button class="${cls}" style="min-height:44px;font-size:13.5px;" data-rqid="${q.id}" data-ropt="${esc(o)}" ${done ? 'disabled' : ''}>
                    <span class="opt-letter">${String.fromCharCode(65 + oi)}</span>
                    <span>${esc(o)}</span>
                  </button>`;
                })
                .join('')}
            </div>
            ${
              done
                ? `<div class="feedback ${ok ? 'ok' : 'bad'}">
                     <strong>${ok ? '✓ 正确 (+2分)' : '✗ 错误'}</strong>：${esc(q.explain)}
                     ${
                       ok
                         ? `<div class="row-gap" style="margin-top:8px;">
                              <button class="btn btn-sm ${isUncertainQ ? '' : 'btn-warn'}" data-rq-uncertain="${q.id}">
                                ${isUncertainQ ? '✓ 已标待巩固（点此改回已稳会）' : '🎲 蒙对的 · 标为待巩固'}
                              </button>
                            </div>`
                         : isCloudEnabled && !state.user
                         ? `<div style="margin-top:8px;"><button class="btn btn-sm btn-primary" data-save-rq="${q.id}">登录并收藏本题到错题本</button></div>`
                         : saved
                         ? `<div class="muted" style="margin-top:4px;">${isCloudEnabled ? '已自动同步至云端错题本' : '已自动收录至本地错题本'}</div>`
                         : ''
                     }
                   </div>`
                : ''
            }
          </div>
        `;
      })
      .join('');

    return `
      <section class="card stack-lg reading-one-screen">
        <div class="scroll-row">${partBtns}</div>
        <div class="scroll-row">
          ${pTabs}
          <button class="btn btn-sm ${state.readingShowZh ? 'btn-soft' : ''}" data-action="toggle-reading-zh">${state.readingShowZh ? '隐藏原文翻译' : '显示原文翻译'}</button>
          <button class="btn btn-sm" data-action="toggle-passage">${state.readingShowPassageMobile ? '收起原文' : '展开原文'}</button>
          <button class="btn btn-sm" data-action="reset-passage">重做本篇</button>
        </div>
        <div class="reading-grid">
          <article class="subcard sticky-passage ${state.readingShowPassageMobile ? '' : 'hide-passage'}" style="${state.readingShowPassageMobile ? '' : 'display:none;'}">
            <h2 style="margin:0 0 10px;font-size:15px;">${esc(passage.title)}</h2>
            ${paraHtml}
          </article>
          <div class="stack">${qHtml}</div>
        </div>
      </section>
    `;
  }

  // Standard Part I / II / III drill
  const filterOpts = FILTERS[state.drillPart]
    .map(([v, l]) => `<option value="${v}" ${state.drillFilter === v ? 'selected' : ''}>${l}</option>`)
    .join('');

  const q = state.drillQueue[state.drillIdx % Math.max(1, state.drillQueue.length)];
  if (!q) return '<section class="card">当前筛选条件下暂无题目。</section>';

  const done = state.drillSelected !== null;
  const ok = state.drillSelected === q.answer;
  const isSavedMistake = !!state.mistakes[q.id];
  const masteredInQueue = state.drillQueue.reduce((acc, it) => acc + (state.drillMastered[it.id] ? 1 : 0), 0);
  const uncertainInQueue = state.drillQueue.reduce(
    (acc, it) => acc + (state.drillUncertain[it.id] && !state.drillMastered[it.id] ? 1 : 0),
    0
  );
  const remainingUnseen = state.drillQueue.length - masteredInQueue;
  const allMastered = remainingUnseen === 0 && state.drillQueue.length > 0;
  const isMasteredQ = !!state.drillMastered[q.id];
  const isUncertainQ = !!state.drillUncertain[q.id] && !isMasteredQ;
  const masteredPct = state.drillQueue.length ? Math.round((masteredInQueue / state.drillQueue.length) * 100) : 0;
  const elapsedSec = Math.round((state.drillLastResponseMs || 0) / 1000);
  const slowSecThreshold = q.part === 'p3' ? 18 : 12;
  const wasHesitant = done && ok && elapsedSec >= slowSecThreshold && state.drillLastOutcome !== 'hint-uncertain';

  let okActionsHtml = '';
  if (done && ok) {
    if (state.drillLastOutcome === 'hint-uncertain') {
      okActionsHtml = `
        <div class="row-between" style="margin-top:8px;gap:8px;">
          <span style="font-size:12px;color:var(--warning);font-weight:600;">🎲 看过提示答对 → 已自动标为不稳，7 题后裸考复测</span>
          <button class="btn btn-sm" data-action="drill-confirm-mastered">其实已稳会</button>
        </div>`;
    } else if (state.drillLastOutcome === 'manual-uncertain') {
      okActionsHtml = `
        <div class="row-between" style="margin-top:8px;gap:8px;">
          <span style="font-size:12px;color:var(--warning);font-weight:600;">🎲 已标为「蒙对/不稳」→ 将在 7 题后自动回炉复测</span>
          <button class="btn btn-sm" data-action="drill-confirm-mastered">撤销（我稳会）</button>
        </div>`;
    } else {
      okActionsHtml = `
        ${
          state.drillLastOutcome === 'graduated'
            ? `<div style="margin-top:5px;font-size:12.5px;color:var(--success);font-weight:700;">🎯 裸考复测通过！已从「待巩固」正式毕业</div>`
            : ''
        }
        <div class="row-between" style="margin-top:8px;gap:8px;">
          ${
            wasHesitant
              ? `<span style="font-size:12px;color:var(--warning);font-weight:600;">⏱ 耗时 ${elapsedSec}s，有点犹豫？</span>`
              : state.drillAutoNextPending
              ? `<span class="muted" style="font-size:12px;">⚡ 即将自动下一题（点此停留）</span>`
              : `<span class="muted" style="font-size:12px;">不确定是否真会？可一键回炉</span>`
          }
          <button class="btn btn-sm btn-warn" data-action="drill-mark-uncertain">🎲 蒙对的 · 7题后复测</button>
        </div>`;
    }
  }

  return `
    <section class="card stack-lg one-screen-card">
      <div class="scroll-row">${partBtns}</div>

      <div class="drill-progress-bar" title="本组真掌握 ${masteredInQueue}/${state.drillQueue.length} 题${uncertainInQueue ? `，不稳待复测 ${uncertainInQueue} 题` : ''}，还剩 ${remainingUnseen} 题未掌握">
        <div class="drill-progress-fill" style="width:${masteredPct}%"></div>
      </div>

      <div class="row-between">
        <div class="row-gap" style="flex-wrap:nowrap;">
          <select class="select-box" id="drill-filter-sel">${filterOpts}</select>
          <button class="btn btn-sm" data-action="drill-reshuffle" title="未刷题目优先重排">重排</button>
          <button class="btn btn-sm ${state.drillAutoNext ? 'btn-soft' : ''}" data-action="toggle-autonext" title="答对后自动切下一题">⚡${state.drillAutoNext ? '自动:开' : '自动'}</button>
        </div>
        <div class="row-gap muted mono" style="flex-wrap:nowrap;">
          <span>${(state.drillIdx % state.drillQueue.length) + 1}/${state.drillQueue.length}</span>
          <span title="本组真掌握题数" style="color:var(--success);font-weight:700;">✓${masteredInQueue}</span>
          ${uncertainInQueue ? `<span title="蒙对/看提示待复测题数" style="color:var(--warning);font-weight:700;">🎲${uncertainInQueue}</span>` : ''}
          <span title="当前连对">🔥${state.drillStreak}</span>
        </div>
      </div>

      <div class="one-screen-body">
        <div class="subcard stack">
          <div class="row-between">
            <div class="row-gap">
              <span class="badge badge-muted">${esc(q.meta)}</span>
              ${
                allMastered
                  ? '<span class="badge" style="background:var(--success-soft);color:var(--success);">🎉 已通关·复刷</span>'
                  : isUncertainQ && !done
                  ? '<span class="badge" style="background:var(--warning-soft);color:var(--warning);">🎲 待巩固复测</span>'
                  : isMasteredQ && !done
                  ? '<span class="badge" style="background:var(--success-soft);color:var(--success);">✓ 已掌握</span>'
                  : ''
              }
            </div>
            <div class="row-gap">
              ${isMasteredQ && !done ? '<button class="btn btn-sm" data-action="drill-mark-uncertain" title="撤销掌握并加入待巩固">🎲 标为不稳</button>' : ''}
              <button class="btn btn-sm" data-action="drill-speak" title="朗读英文（快捷键 R）">🔊</button>
              ${q.clue ? `<button class="btn btn-sm ${state.drillShowHint ? 'btn-soft' : ''}" data-action="toggle-hint">${state.drillShowHint ? '隐藏线索' : '提示线索'}</button>` : ''}
            </div>
          </div>
          <div class="muted mobile-hide">${esc(q.instruction)}</div>
          <div class="${!done && q.promptZh ? `prompt-tappable ${state.drillShowZh ? 'hint-open' : ''}` : ''}" ${!done && q.promptZh ? 'data-action="toggle-drill-zh" role="button" tabindex="0"' : ''}>
            <div class="prompt-text">${esc(q.prompt)}</div>
            ${!done && q.promptZh ? `<div class="prompt-hint-cue">${state.drillShowZh ? '💡 点题干收起中文提示（看提示答对将自动标为待巩固）' : '💡 想不出来？点一下题干看中文提示'}</div>` : ''}
          </div>
          ${done ? renderPromptZh(q.promptZh, false) : state.drillShowZh ? renderPromptZh(q.promptZh, true) : ''}
          ${q.clue && state.drillShowHint ? `<div class="muted">语境提示：<strong>${esc(q.clue)}</strong></div>` : ''}
        </div>

        <div class="opt-grid">
          ${q.options
            .map((o, i) => {
              let cls = 'opt-btn';
              if (done) {
                if (o === q.answer) cls += ' correct';
                else if (o === state.drillSelected) cls += ' wrong';
              }
              return `<button class="${cls}" data-dopt="${esc(o)}" data-didx="${i}" ${done ? 'disabled' : ''}>
                <span class="opt-letter">${String.fromCharCode(65 + i)}</span>
                <span>${esc(o)}</span>
              </button>`;
            })
            .join('')}
        </div>

        ${
          done
            ? `<div class="feedback ${ok ? 'ok' : 'bad'}" data-action="pause-autonext">
                 <strong>${ok ? '✓ 回答正确！' : '✗ 回答错误'}</strong> ${esc(q.explain)}
                 ${okActionsHtml}
                 ${
                   !ok
                     ? canPersistPersonalData()
                       ? `<div class="muted" style="margin-top:6px;">${
                           isSavedMistake
                             ? isCloudEnabled
                               ? '✓ 已自动收录至你的云端错题本（7 题后再次回炉）'
                               : '✓ 已自动收录至本地错题本（7 题后再次回炉）'
                             : '正在保存错题…'
                         }</div>`
                       : `<div style="margin-top:8px;"><button class="btn btn-sm btn-primary" data-action="save-current-mistake">使用 Google 登录并收藏到错题本</button></div>`
                     : ''
                 }
               </div>`
            : ''
        }
      </div>

      <div class="row-between one-screen-footer">
        <button class="btn" data-action="drill-prev">← 上一题</button>
        <button class="btn btn-primary" style="flex:1;max-width:220px;" data-action="drill-next">下一题 →</button>
      </div>
    </section>
  `;
}

function renderMock() {
  const m = state.mock;
  if (!m.questions.length) return '<section class="card">正在组卷…</section>';
  const cur = m.questions[m.idx];
  const chosen = m.answers[m.idx];
  const ms = m.maxScores;
  const off = m.secOffsets;
  const isOneScreenMock = !cur.passage && !m.submitted;
  const isReadingSplitMock = !!cur.passage && !m.submitted;
  const answeredCount = Object.keys(m.answers).length;
  const unansweredCount = m.questions.length - answeredCount;

  const resultHtml = m.submitted && m.result
    ? `<div class="subcard stack" style="border-color:var(--primary);">
         <div class="row-between">
           <div>
             <div class="muted">前 ${ms.total} 分客观单选模考得分</div>
             <div style="font-size:28px;font-weight:800;" class="mono">${m.result.total} <span class="muted" style="font-size:15px;">/ ${ms.total}</span></div>
           </div>
           <div class="row-gap">
             ${
               m.savedToCloud
                 ? `<span class="badge">${isCloudEnabled ? '✓ 成绩与错题已云端保存' : '✓ 成绩与错题已本地保存'}</span>`
                 : `<button class="btn btn-primary" data-action="save-mock-cloud">Google 登录保存成绩与错题</button>`
             }
           </div>
         </div>
         <div class="kpi-strip">
           <div class="kpi-box"><div class="kpi-lbl">Part I</div><div class="kpi-val">${m.result.s1}/${ms.s1}</div></div>
           <div class="kpi-box"><div class="kpi-lbl">Part II</div><div class="kpi-val">${m.result.s2}/${ms.s2}</div></div>
           <div class="kpi-box"><div class="kpi-lbl">Part III</div><div class="kpi-val">${m.result.s3}/${ms.s3}</div></div>
           <div class="kpi-box"><div class="kpi-lbl">Part IV</div><div class="kpi-val">${m.result.s4}/${ms.s4}</div></div>
         </div>
         ${
           m.result.flaggedRightCount > 0
             ? `<div class="alert-banner">
                  <span>🎲 其中 <strong>${m.result.flaggedRightCount}</strong> 题你打了 ⚑ 标记但蒙对了，已自动收入「待巩固」防考场漏网。</span>
                  <button class="btn btn-sm btn-warn" data-action="uncertain-start">去裸考复测 →</button>
                </div>`
             : ''
         }
       </div>`
    : '';

  const dotsHtml = m.questions
    .map((q, i) => {
      let cls = 'dot-btn';
      if (m.submitted) {
        cls += m.answers[i] === q.answer ? ' ok' : ' bad';
      } else if (m.answers[i] !== undefined) {
        cls += ' answered';
      }
      if (i === m.idx) cls += ' current';
      return `<button class="${cls}" data-midx="${i}">${i + 1}${m.flags[i] ? '⚑' : ''}</button>`;
    })
    .join('');

  const passageHtml = cur.passage
    ? `<div class="subcard sticky-passage">
         <div class="row-between" style="margin-bottom:8px;">
           <h3 style="margin:0;font-size:14.5px;">${esc(cur.passage.title)}</h3>
           ${
             m.submitted
               ? `<button class="btn btn-sm ${m.showPassageZh ? 'btn-soft' : ''}" data-action="toggle-mock-passage-zh">${m.showPassageZh ? '隐藏原文翻译' : '显示原文翻译'}</button>`
               : ''
           }
         </div>
         ${cur.passage.paragraphs
           .map(
             (p, pi) => `
               <p class="para ${m.submitted && pi === cur.evidence_para ? 'hl' : ''}">${esc(p)}</p>
               ${m.submitted && m.showPassageZh && cur.passage.paragraphsZh?.[pi] ? `<p class="para-zh">${esc(cur.passage.paragraphsZh[pi])}</p>` : ''}
             `
           )
           .join('')}
       </div>`
    : '';

  const optsHtml = cur.options
    .map((o, oi) => {
      let cls = 'opt-btn';
      if (m.submitted) {
        if (o === cur.answer) cls += ' correct';
        else if (o === chosen) cls += ' wrong';
      } else if (o === chosen) {
        cls += ' selected';
      }
      return `<button class="${cls}" data-mopt="${esc(o)}" ${m.submitted ? 'disabled' : ''}>
        <span class="opt-letter">${String.fromCharCode(65 + oi)}</span>
        <span>${esc(o)}</span>
      </button>`;
    })
    .join('');

  const questionPanelHtml = `
    <div class="subcard stack">
      <div class="row-between muted">
        <span>第 ${m.idx + 1}/${m.questions.length} 题 · ${esc(cur.meta)}</span>
        <span class="mono"><strong>${cur.pts} 分</strong></span>
      </div>
      <div class="muted mobile-hide">${esc(cur.instruction)}</div>
      <div class="prompt-text">${esc(cur.prompt)}</div>
      ${m.submitted ? renderPromptZh(cur.promptZh, false) : ''}
    </div>

    <div class="opt-grid">${optsHtml}</div>

    ${
      m.submitted
        ? `<div class="feedback ${chosen === cur.answer ? 'ok' : 'bad'}">
             <strong>${chosen === cur.answer ? `✓ 正确 (+${cur.pts}分)` : `✗ 错误（你的选择：${esc(chosen || '未作答')}）`}</strong> · ${esc(cur.explain)}
           </div>`
        : ''
    }
  `;

  const secButtons = [
    ms.s1 ? `<button class="pill ${cur.sec === 1 ? 'active' : ''}" data-msec="${off[1]}">Part I (${off[1] + 1}-${off[2]})</button>` : '',
    ms.s2 ? `<button class="pill ${cur.sec === 2 ? 'active' : ''}" data-msec="${off[2]}">Part II (${off[2] + 1}-${off[3]})</button>` : '',
    ms.s3 ? `<button class="pill ${cur.sec === 3 ? 'active' : ''}" data-msec="${off[3]}">Part III (${off[3] + 1}-${off[4]})</button>` : '',
    ms.s4 ? `<button class="pill ${cur.sec === 4 ? 'active' : ''}" data-msec="${off[4]}">Part IV (${off[4] + 1}-${m.questions.length})</button>` : '',
  ].join('');

  const submitBtnHtml = m.submitted
    ? `<button class="btn btn-primary btn-sm" data-action="mock-submit" disabled>已交卷</button>`
    : m.confirmSubmit && unansweredCount > 0
    ? `<button class="btn btn-danger btn-sm" data-action="mock-submit">确认交卷?(剩${unansweredCount}题)</button>`
    : `<button class="btn btn-primary btn-sm" data-action="mock-submit">交卷</button>`;

  return `
    <section class="card stack-lg ${isOneScreenMock ? 'one-screen-card' : isReadingSplitMock ? 'reading-one-screen' : ''}">
      <div class="row-between">
        <div class="mobile-hide">
          <h2 style="margin:0;font-size:16px;">全真 ${ms.total} 分客观单选限时模考（${m.questions.length} 题）</h2>
          <div class="muted compact-hide">Part I (${ms.s1}×1) + Part II (${ms.s2}×1) + Part III (${ms.s3}×1) + Part IV (${ms.s4 / 2}×2)</div>
        </div>
        <div class="row-gap mobile-spread">
          <div class="row-gap">
            <span class="timer-pill" id="mock-timer-val">${fmtClock(m.secsLeft)}</span>
            <span class="muted mono mobile-only">${answeredCount}/${m.questions.length}</span>
          </div>
          <div class="row-gap">
            <button class="btn btn-sm" data-action="mock-pause">${m.running ? '暂停' : '继续'}</button>
            <button class="btn btn-sm" data-action="mock-new">换新卷</button>
            ${submitBtnHtml}
          </div>
        </div>
      </div>

      ${resultHtml}

      <div class="stack">
        <div class="row-between">
          <div class="scroll-row">${secButtons}</div>
          <span class="muted mono mobile-hide">已答 ${answeredCount} / ${m.questions.length}</span>
        </div>
        <div class="nav-dots">${dotsHtml}</div>
      </div>

      <div class="one-screen-body">
        ${cur.passage ? `<div class="reading-grid">${passageHtml}<div class="stack">${questionPanelHtml}</div></div>` : questionPanelHtml}
      </div>

      <div class="row-between one-screen-footer">
        <button class="btn" data-action="mock-prev">← 上一题</button>
        <button class="btn" data-action="mock-flag">${m.flags[m.idx] ? '⚑ 已标记' : '⚑ 标记'}</button>
        <button class="btn btn-primary" data-action="mock-next">下一题 →</button>
      </div>
    </section>
  `;
}

function renderMistakes() {
  const uncertainList = getUncertainItemsList();

  if (state.mistakeDrill.active && state.mistakeDrill.queue.length) {
    const md = state.mistakeDrill;
    if (md.idx >= md.queue.length) {
      state.mistakeDrill.active = false;
      return renderMistakes();
    }
    const item = md.queue[md.idx];
    const done = md.selected !== null;
    const ok = md.selected === item.answer;
    const isUncertainMode = md.mode === 'uncertain';
    const itemZh = lookupPromptZh(item.questionId);
    const markedUncertain = !!state.drillUncertain[item.questionId];

    let fbHeadline = '';
    if (done) {
      if (isUncertainMode) {
        if (ok && !md.usedHint) fbHeadline = '🎯 裸考复测通过！已正式掌握并毕业';
        else if (ok && md.usedHint) fbHeadline = '🎲 答对了，但看了中文提示 → 保留在「待巩固」，下次不看提示答对即可毕业';
        else fbHeadline = '✗ 复测失手（保留在「待巩固」并收录错题本）';
      } else {
        if (ok && !md.usedHint) fbHeadline = '✓ 答对已毕业（已从错题本移除）！';
        else if (ok && md.usedHint) fbHeadline = '✓ 已移出错题本，但本题看了提示 → 已转入「🎲 待巩固」裸考复测';
        else fbHeadline = '✗ 仍需巩固（继续保留）';
      }
    }

    return `
      <section class="card stack-lg one-screen-card">
        <div class="row-between">
          <span class="badge" style="${isUncertainMode ? 'background:var(--warning-soft);color:var(--warning);' : ''}">
            ${isUncertainMode ? '🎲 裸考复测' : '错题重刷'} ${md.idx + 1}/${md.queue.length} · ${esc(item.meta)}
          </span>
          <div class="row-gap">
            <button class="btn btn-sm" data-action="md-speak" title="朗读英文">🔊</button>
            <button class="btn btn-sm" data-action="md-exit">返回列表</button>
          </div>
        </div>

        <div class="one-screen-body">
          <div class="subcard stack">
            <div class="${!done && itemZh ? `prompt-tappable ${md.showZh ? 'hint-open' : ''}` : ''}" ${!done && itemZh ? 'data-action="toggle-md-zh" role="button" tabindex="0"' : ''}>
              <div class="prompt-text">${esc(item.prompt)}</div>
              ${!done && itemZh ? `<div class="prompt-hint-cue">${md.showZh ? '💡 点题干收起中文提示（已记为看提示）' : '💡 尽量不看提示独立作答 · 实在想不出点此看提示'}</div>` : ''}
            </div>
            ${done ? renderPromptZh(itemZh, false) : md.showZh ? renderPromptZh(itemZh, true) : ''}
          </div>

          <div class="opt-grid">
            ${item._options
              .map((o, i) => {
                let cls = 'opt-btn';
                if (done) {
                  if (o === item.answer) cls += ' correct';
                  else if (o === md.selected) cls += ' wrong';
                }
                return `<button class="${cls}" data-mdopt="${esc(o)}" ${done ? 'disabled' : ''}>
                  <span class="opt-letter">${String.fromCharCode(65 + i)}</span>
                  <span>${esc(o)}</span>
                </button>`;
              })
              .join('')}
          </div>

          ${
            done
              ? `<div class="feedback ${ok ? 'ok' : 'bad'}">
                   <strong>${fbHeadline}</strong> ${esc(item.explain)}
                   ${
                     ok && !md.usedHint && !markedUncertain
                       ? `<div class="row-gap" style="margin-top:8px;">
                            <button class="btn btn-sm btn-warn" data-action="md-mark-uncertain">🎲 还是蒙对的 · 留在待巩固</button>
                          </div>`
                       : ok && !md.usedHint && markedUncertain
                       ? `<div class="muted" style="margin-top:6px;color:var(--warning);font-weight:600;">✓ 已留在「🎲 待巩固」列表，下次继续复测</div>`
                       : ''
                   }
                 </div>`
              : ''
          }
        </div>

        <div class="row-between one-screen-footer">
          <button class="btn" data-action="md-exit">退出</button>
          <button class="btn btn-primary" style="flex:1;max-width:220px;" data-action="md-next">${isUncertainMode ? '下一道复测 →' : '下一道错题 →'}</button>
        </div>
      </section>
    `;
  }

  const uncertainPanelHtml = uncertainList.length
    ? `<section class="card stack-lg" style="border-color:var(--warning);">
         <div class="row-between">
           <div>
             <h2 style="margin:0;font-size:16px;">🎲 蒙对 / 看提示 · 待裸考复测（共 ${uncertainList.length} 题）</h2>
             <div class="muted">不看任何提示独立答对 1 次即自动毕业，防止考场遇到「虚假掌握」丢分</div>
           </div>
           <button class="btn btn-warn btn-sm" data-action="uncertain-start">🎲 开始裸考复测</button>
         </div>
         <div class="stack">
           ${uncertainList
             .slice(0, 30)
             .map(
               (u) => `
             <div class="subcard stack">
               <div class="row-between">
                 <span class="badge" style="background:var(--warning-soft);color:var(--warning);">${esc(u.meta)}</span>
                 <div class="row-gap">
                   <button class="btn btn-sm" data-mspeak="${esc(u.questionId)}" title="朗读英文">🔊</button>
                   ${u.part === 'p4' ? `<button class="btn btn-sm btn-soft" data-uncertain-p4="${u.passageIdx || 0}">去原文重做</button>` : ''}
                   <button class="btn btn-sm" data-uncertain-pass="${esc(u.questionId)}" title="确认已经牢牢掌握">已稳会</button>
                 </div>
               </div>
               <div style="font-weight:600;font-size:14.5px;">${esc(u.prompt)}</div>
               <div class="muted"><strong>正解：${esc(u.answer)}</strong></div>
             </div>`
             )
             .join('')}
           ${uncertainList.length > 30 ? `<div class="muted" style="text-align:center;">其余 ${uncertainList.length - 30} 题点击上方「🎲 开始裸考复测」一并巩固</div>` : ''}
         </div>
       </section>`
    : '';

  if (isCloudEnabled && !state.user) {
    return `
      ${uncertainPanelHtml}
      <section class="card stack-lg" style="text-align:center;padding:28px 18px;">
        <h2 style="margin:0;font-size:17px;">登录同步你的专属错题急救本</h2>
        <p class="muted" style="max-width:440px;margin:0 auto;">使用 Google 账号登录后，你在手机与电脑上做错的题和「🎲 蒙对不稳题」都会跨设备自动同步。</p>
        <div>
          <button class="btn btn-primary" data-action="signin">使用 Google 账号登录</button>
        </div>
      </section>
    `;
  }

  const list = Object.values(state.mistakes);

  return `
    ${uncertainPanelHtml}
    <section class="card stack-lg">
      <div class="row-between">
        <div>
          <h2 style="margin:0;font-size:16px;">${isCloudEnabled ? '云端错题急救本' : '本地错题急救本'}（共 ${list.length} 题）</h2>
          <div class="muted">在「开始错题重刷」中不看提示答对 1 次即可彻底掌握并移出</div>
        </div>
        <button class="btn btn-primary btn-sm" data-action="md-start" ${list.length ? '' : 'disabled'}>开始错题重刷</button>
      </div>
      ${
        !list.length
          ? '<div class="subcard muted" style="text-align:center;padding:24px;">目前没有未消化的错题！去刷题或做 1 套 70 分模考检验一下吧。</div>'
          : `<div class="stack">
              ${list
                .map(
                  (m) => `
                <div class="subcard stack">
                  <div class="row-between">
                    <span class="badge badge-muted">${esc(m.meta)} · 错 ${m.wrongCount} 次</span>
                    <div class="row-gap">
                      <button class="btn btn-sm" data-mspeak="${esc(m.questionId)}" title="朗读英文">🔊</button>
                      <button class="btn btn-sm" data-del-mistake="${esc(m.questionId)}">移出</button>
                    </div>
                  </div>
                  <div style="font-weight:600;font-size:14.5px;">${esc(m.prompt)}</div>
                  ${renderPromptZh(lookupPromptZh(m.questionId), false)}
                  <div class="muted"><strong>正解：${esc(m.answer)}</strong> · ${esc(m.explain)}</div>
                </div>`
                )
                .join('')}
            </div>`
      }
    </section>
  `;
}

function getUncertainItemsList() {
  return Object.keys(state.drillUncertain || {})
    .filter((id) => state.drillUncertain[id] && !state.drillMastered[id])
    .map((id) => lookupQuestionById(id))
    .filter(Boolean);
}

function startUncertainRetest() {
  const items = getUncertainItemsList();
  if (!items.length) {
    state.mode = 'mistakes';
    render();
    return;
  }
  const nonReading = items.filter((x) => x.part !== 'p4');
  if (!nonReading.length && items[0].part === 'p4') {
    state.mode = 'drill';
    state.drillPart = 'p4';
    state.readingIdx = items[0].passageIdx || 0;
    state.readingEvidencePara = -1;
    state.readingShowPassageMobile = true;
    render();
    return;
  }
  state.mode = 'mistakes';
  state.mistakeDrill = {
    active: true,
    mode: 'uncertain',
    queue: shuffle(nonReading),
    idx: 0,
    selected: null,
    showZh: false,
    usedHint: false,
  };
  render();
}

function buildProficiencyPayload() {
  const drillMasteredIds = Object.keys(state.drillMastered || {}).filter((k) => state.drillMastered[k]);
  const drillUncertainIds = Object.keys(state.drillUncertain || {}).filter(
    (k) => state.drillUncertain[k] && !state.drillMastered[k]
  );
  const memoMasteredIds = Object.keys(state.memo.mastered || {}).filter((k) => state.memo.mastered[k]);
  const memoStarredIds = Object.keys(state.memo.starred || {}).filter((k) => state.memo.starred[k]);
  const mistakes = Object.values(state.mistakes || {}).map((m) => ({
    questionId: m.questionId,
    part: m.part,
    meta: m.meta,
    prompt: m.prompt,
    answer: m.answer,
    wrongCount: m.wrongCount || 1,
  }));
  const examAttempts = (state.examAttempts || []).slice(0, 30).map((a) => ({
    totalScore: a.totalScore,
    part1Score: a.part1Score,
    part2Score: a.part2Score,
    part3Score: a.part3Score,
    part4Score: a.part4Score,
    answeredCount: a.answeredCount,
    durationSeconds: a.durationSeconds,
  }));
  const t = todayKey();
  const memoDailyCount = state.memo.daily?.date === t ? Number(state.memo.daily.count || 0) : 0;
  const p = state.progress;
  const signature = [
    p.p1Correct, p.p1Total, p.p2Correct, p.p2Total,
    p.p3Correct, p.p3Total, p.p4Correct, p.p4Total,
    drillMasteredIds.length, drillUncertainIds.length, memoMasteredIds.length, memoStarredIds.length,
    mistakes.length, mistakes.reduce((a, m) => a + (m.wrongCount || 1), 0),
    examAttempts.length, memoDailyCount,
  ].join('|');

  return {
    signature,
    payload: {
      progress: state.progress,
      drillMasteredIds,
      drillUncertainIds,
      memoMasteredIds,
      memoStarredIds,
      mistakes,
      examAttempts,
      memoDailyCount,
    },
  };
}

async function fetchBackendProficiency(force = false) {
  const { signature, payload } = buildProficiencyPayload();
  if (!force && (state.proficiency.loading || state.proficiency.lastAttemptSig === signature)) {
    return;
  }
  state.proficiency.loading = true;
  state.proficiency.lastAttemptSig = signature;
  if (force && state.mode === 'stats') render();

  try {
    const resp = await fetch('/api/proficiency/analyze', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    const report = await resp.json();
    state.proficiency.report = report;
    state.proficiency.signature = signature;
    state.proficiency.loading = false;
    state.proficiency.error = '';
  } catch {
    state.proficiency.loading = false;
    state.proficiency.error = 'offline';
  }
  if (state.mode === 'stats') render();
}

function executeSmartAction(act) {
  if (!act || !act.type) return;
  cancelDrillAutoNext();
  cancelMockSubmitConfirm();
  stopMemoAutoPlay();
  state.memo.zenMode = false;

  if (act.type === 'drill') {
    state.mode = 'drill';
    state.drillPart = act.part || 'p1';
    state.drillFilter = act.filter || 'all';
    rebuildDrillQueue(false);
    render();
  } else if (act.type === 'reading') {
    state.mode = 'drill';
    state.drillPart = 'p4';
    state.readingIdx = Number(act.readingIdx) || 0;
    state.readingEvidencePara = -1;
    state.readingShowPassageMobile = true;
    render();
  } else if (act.type === 'memo') {
    state.mode = 'memo';
    if (act.secId) state.memo.secId = act.secId;
    state.memo.grpId = 'all';
    state.memo.query = '';
    state.memo.fcScopeKey = '';
    saveMemoPrefs();
    render();
  } else if (act.type === 'mock') {
    state.mode = 'mock';
    if (!state.mock.questions.length) initMockExam();
    else render();
  } else if (act.type === 'uncertain-retest') {
    startUncertainRetest();
  } else if (act.type === 'mistake-hardest') {
    const list = Object.values(state.mistakes);
    state.mode = 'mistakes';
    if (list.length) {
      const queue = list
        .slice()
        .sort((a, b) => (b.wrongCount || 1) - (a.wrongCount || 1))
        .map((m) => ({
          ...m,
          _options: lookupOptionsForMistake(m),
        }));
      state.mistakeDrill = { active: true, mode: 'mistakes', queue, idx: 0, selected: null, showZh: false, usedHint: false };
    }
    render();
  }
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

function renderStats() {
  const { signature, payload } = buildProficiencyPayload();
  const hasFreshServer = state.proficiency.report && state.proficiency.signature === signature;
  const report = hasFreshServer ? state.proficiency.report : analyzeProficiency(payload, BANK_CATALOG);

  if (!hasFreshServer && !state.proficiency.loading && state.proficiency.lastAttemptSig !== signature) {
    queueMicrotask(() => fetchBackendProficiency(false));
  }

  const r = 38;
  const circ = Number((2 * Math.PI * r).toFixed(2));
  const dashOffset = Number((circ * (1 - Math.max(0, Math.min(100, report.overallScore)) / 100)).toFixed(2));
  const t = report.totals;
  const engineLabel = state.proficiency.loading
    ? '⏳ 后台分析中…'
    : report.engine === 'server'
    ? '✓ 后台智能引擎'
    : '⚡ 本地即时引擎';

  const guestBanner = isCloudEnabled && !state.user
    ? `<div class="alert-banner">
         <span>当前正在分析本机刷题与背诵记录；登录 Google 账号可跨设备合并云端错题、模考与正确率。</span>
         <button class="btn btn-primary btn-sm" data-action="signin">Google 登录同步</button>
       </div>`
    : '';

  const recsHtml = report.recommendations.length
    ? report.recommendations
        .map(
          (rec) => `
        <div class="prof-rec-card rank-${rec.rank}">
          <div style="display:flex;align-items:flex-start;gap:10px;min-width:0;flex:1;">
            <span class="prof-rank">#${rec.rank}</span>
            <div style="min-width:0;flex:1;">
              <div class="row-gap" style="margin-bottom:2px;">
                <strong style="font-size:14px;">${esc(rec.title)}</strong>
                <span class="badge badge-muted">${esc(rec.badge)}</span>
              </div>
              <div class="muted">${esc(rec.reason)}</div>
            </div>
          </div>
          <button class="btn btn-sm ${rec.rank === 1 ? 'btn-primary' : 'btn-soft'}" style="flex-shrink:0;" data-smart-act="${esc(JSON.stringify(rec.action))}">${esc(rec.action.label)}</button>
        </div>`
        )
        .join('')
    : '<div class="subcard muted" style="text-align:center;">🎉 各板块熟练度已全面达标！保持考前每天 1 套限时模考维持手感即可。</div>';

  const partsHtml = report.parts
    .map((pt) => {
      const detailLeft =
        pt.kind === 'objective'
          ? `掌握 ${pt.mastered}/${pt.total} (${pt.coveragePct}%) · 正确率 ${pt.answered ? `${pt.accPct}%` : '--'}${
              pt.mistakeCount ? ` · 错 ${pt.mistakeCount}` : ''
            }${pt.uncertainCount ? ` · 不稳 ${pt.uncertainCount}` : ''}`
          : `背诵清单 ${pt.mastered}/${pt.total} (${pt.coveragePct}%)`;
      return `
        <div class="subcard stack">
          <div class="row-between">
            <div class="row-gap">
              <strong>${esc(pt.name)}</strong>
              <span class="badge badge-muted">占 ${pt.weight} 分</span>
            </div>
            <div class="row-gap">
              <span class="badge" style="background:var(--surface);border:1px solid ${pt.tier.colorVar};color:${pt.tier.colorVar};">
                ${esc(pt.tier.code)} · ${pt.proficiency}
              </span>
              <button class="btn btn-sm" data-smart-act="${esc(JSON.stringify(pt.action))}">${esc(pt.action.label)}</button>
            </div>
          </div>
          <div class="bar-track">
            <div class="bar-fill" style="width:${pt.proficiency}%;background:${pt.tier.colorVar};"></div>
          </div>
          <div class="row-between muted">
            <span>${detailLeft}</span>
            <strong class="mono" style="color:var(--text);">估 ${pt.estScore}/${pt.weight}</strong>
          </div>
          <div class="muted" style="font-size:12px;">${esc(pt.statusText)}</div>
        </div>
      `;
    })
    .join('');

  const unitsHtml = report.units
    .map(
      (u) => `
      <button class="unit-tile level-${esc(u.level)}" data-smart-act="${esc(JSON.stringify(u.action))}" title="点击直接专练 ${esc(u.partLabel)} · ${esc(u.label)}">
        <div class="unit-tile-top">
          <span class="unit-tile-part">${esc(u.partLabel)}</span>
          <span class="unit-tile-score" style="color:${u.tier.colorVar};">${u.proficiency > 0 ? `${u.proficiency}分` : '未刷'}</span>
        </div>
        <div class="unit-tile-name">${esc(u.label)}</div>
        <div class="unit-tile-meta">
          <span class="mono">${u.mastered}/${u.total}</span>
          <span>${
            u.mistakeCount
              ? `<strong style="color:var(--error);">错 ${u.mistakeCount}</strong>${u.uncertainCount ? ` · <strong style="color:var(--warning);">不稳 ${u.uncertainCount}</strong>` : ''}`
              : u.uncertainCount
              ? `<strong style="color:var(--warning);">不稳 ${u.uncertainCount}</strong>`
              : esc(u.tier.label)
          }</span>
        </div>
      </button>`
    )
    .join('');

  const stubbornHtml = report.stubbornMistakes.length
    ? `<div class="stack">
         <div class="row-between">
           <h3 style="margin:4px 0 0;font-size:15px;">🔥 高频薄弱错题诊断（按错次排序）</h3>
           <button class="btn btn-sm btn-primary" data-smart-act="${esc(JSON.stringify({ type: 'mistake-hardest' }))}">专攻高频错题 →</button>
         </div>
         <div class="stack">
           ${report.stubbornMistakes
             .map(
               (m) => `
             <div class="stubborn-row">
               <div style="min-width:0;flex:1;">
                 <div class="muted" style="font-size:11.5px;margin-bottom:2px;">${esc(m.meta)}</div>
                 <div class="stubborn-prompt">${esc(m.prompt)}</div>
                 <div class="muted" style="font-size:12px;margin-top:2px;">正解：<strong>${esc(m.answer)}</strong></div>
               </div>
               <span class="badge" style="background:var(--error-soft);color:var(--error);flex-shrink:0;">错 ${m.wrongCount} 次</span>
             </div>`
             )
             .join('')}
         </div>
       </div>`
    : '';

  const mi = report.mockInsights;
  const mockInsightBar = mi
    ? `<div class="kpi-strip">
         <div class="kpi-box"><div class="kpi-lbl">最新模考</div><div class="kpi-val">${mi.latestScore}</div></div>
         <div class="kpi-box"><div class="kpi-lbl">最高分</div><div class="kpi-val" style="color:var(--success);">${mi.bestScore}</div></div>
         ${
           mi.delta !== null
             ? `<div class="kpi-box"><div class="kpi-lbl">较上次</div><div class="kpi-val" style="color:${mi.delta >= 0 ? 'var(--success)' : 'var(--error)'};">${mi.delta >= 0 ? `+${mi.delta}` : mi.delta}</div></div>`
             : ''
         }
         ${mi.avgSecsPerQ ? `<div class="kpi-box"><div class="kpi-lbl">均速</div><div class="kpi-val">${mi.avgSecsPerQ}s/题</div></div>` : ''}
         ${mi.weakestPartLabel ? `<div class="kpi-box"><div class="kpi-lbl">模考短板</div><div class="kpi-val" style="color:var(--warning);">${esc(mi.weakestPartLabel)}</div></div>` : ''}
       </div>`
    : '';

  const attemptsHtml = state.examAttempts.length
    ? state.examAttempts
        .slice(0, 10)
        .map((a) => {
          const dt = a.createdAt?.seconds ? new Date(a.createdAt.seconds * 1000).toLocaleString('zh-CN') : '刚刚';
          const totMax = a.maxTotal || 70;
          const m1 = a.maxS1 || 15;
          const m2 = a.maxS2 || 10;
          const m3 = a.maxS3 || 15;
          const m4 = a.maxS4 || 30;
          return `<div class="subcard row-between">
            <div>
              <strong class="mono" style="font-size:16px;">${a.totalScore} / ${totMax}</strong>
              <span class="muted" style="margin-left:8px;">I:${a.part1Score}/${m1} · II:${a.part2Score}/${m2} · III:${a.part3Score}/${m3} · IV:${a.part4Score}/${m4}</span>
            </div>
            <span class="muted">${esc(dt)}</span>
          </div>`;
        })
        .join('')
    : '<div class="subcard muted" style="text-align:center;">还没有保存过的模考记录。</div>';

  return `
    <section class="card stack-lg">
      <div class="row-between">
        <div>
          <h2 style="margin:0;font-size:16px;">后台智能熟练度分析</h2>
          <div class="muted">综合真掌握覆盖率、平滑正确率、蒙对不稳题与错题重复度实时诊断</div>
        </div>
        <div class="row-gap">
          <span class="badge ${report.engine === 'server' ? '' : 'badge-muted'}">${engineLabel}</span>
          <button class="btn btn-sm" data-action="refresh-proficiency">🔄 刷新诊断</button>
          ${canPersistPersonalData() ? '<button class="btn btn-sm" data-action="reset-progress">清零正确率</button>' : ''}
        </div>
      </div>

      ${guestBanner}

      <div class="prof-hero">
        <div class="prof-gauge-wrap">
          <div class="prof-gauge" aria-label="综合熟练度 ${report.overallScore} 分">
            <svg viewBox="0 0 92 92">
              <circle cx="46" cy="46" r="${r}" fill="none" stroke="var(--border)" stroke-width="8" />
              <circle cx="46" cy="46" r="${r}" fill="none" stroke="${report.tier.colorVar}" stroke-width="8" stroke-linecap="round" stroke-dasharray="${circ}" stroke-dashoffset="${dashOffset}" />
            </svg>
            <div class="prof-gauge-center">
              <span class="prof-gauge-score" style="color:${report.tier.colorVar};">${report.overallScore}</span>
              <span class="prof-gauge-lbl">熟练度</span>
            </div>
          </div>
          <div>
            <div class="row-gap" style="margin-bottom:4px;">
              <span class="badge" style="background:var(--surface);border:1px solid ${report.tier.colorVar};color:${report.tier.colorVar};">
                ${esc(report.tier.code)} 级 · ${esc(report.tier.label)}
              </span>
            </div>
            <div class="muted" style="font-size:12.5px;">客观熟练度 <strong>${report.objectiveProficiency}</strong>/100</div>
            <div class="muted" style="font-size:12.5px;">累计作答 ${t.totalAnswered} 次 · 正确率 ${t.totalAnswered ? `${t.overallAccPct}%` : '--'}</div>
          </div>
        </div>

        <div class="prof-hero-metrics">
          <div class="prof-metric">
            <div class="prof-metric-lbl">客观题折算预测</div>
            <div class="prof-metric-val">${report.estimated70} <span class="muted" style="font-size:12px;">/70</span></div>
            <div class="prof-metric-sub">安全线建议 52+</div>
          </div>
          <div class="prof-metric">
            <div class="prof-metric-lbl">全卷冲刺预测</div>
            <div class="prof-metric-val">${report.estimated100} <span class="muted" style="font-size:12px;">/100</span></div>
            <div class="prof-metric-sub">含 Part V/VI 背诵</div>
          </div>
          <div class="prof-metric">
            <div class="prof-metric-lbl">真掌握覆盖</div>
            <div class="prof-metric-val">${t.objMastered}<span class="muted" style="font-size:12px;">/${t.objTotal}</span></div>
            <div class="prof-metric-sub">覆盖 ${t.objCoveragePct}%${t.uncertainCount ? ` · <strong style="color:var(--warning);">不稳 ${t.uncertainCount}</strong>` : ''}</div>
          </div>
          <div class="prof-metric">
            <div class="prof-metric-lbl">开背清单 / 错题</div>
            <div class="prof-metric-val">${t.memoMastered}<span class="muted" style="font-size:12px;">/${t.memoTotal}</span></div>
            <div class="prof-metric-sub">错题 <strong style="color:${t.unresolvedMistakes ? 'var(--error)' : 'var(--success)'};">${t.unresolvedMistakes}</strong>${t.uncertainCount ? ` · 蒙对 <strong style="color:var(--warning);">${t.uncertainCount}</strong>` : ''}</div>
          </div>
        </div>
      </div>

      <div class="stack">
        <div class="row-between">
          <h3 style="margin:2px 0 0;font-size:15px;">🎯 智能提分优先级 TOP 3</h3>
          <span class="muted" style="font-size:12px;">按卷面分值 × 提分空间实时排序</span>
        </div>
        <div class="stack">${recsHtml}</div>
      </div>

      <div class="stack">
        <h3 style="margin:2px 0 0;font-size:15px;">📊 六大题型熟练度诊断（Part I–VI 全卷）</h3>
        <div class="stat-grid">${partsHtml}</div>
      </div>

      <div class="stack">
        <div class="row-between">
          <h3 style="margin:2px 0 0;font-size:15px;">🗺️ 单元与考点熟练度热力图</h3>
          <span class="muted" style="font-size:12px;">点击任意薄弱单元直接开刷</span>
        </div>
        <div class="unit-grid">${unitsHtml}</div>
      </div>

      ${stubbornHtml}

      <div class="stack">
        <div class="row-between">
          <h3 style="margin:4px 0 0;font-size:15px;">📈 历史限时模考记录</h3>
          <button class="btn btn-primary btn-sm" data-mode="mock">去测 1 套限时模考</button>
        </div>
        ${mockInsightBar}
        ${attemptsHtml}
      </div>
    </section>
  `;
}

function getMemoActiveSection() {
  if (state.memo.secId === '__starred__') {
    const items = MEMO_ALL_ITEMS.filter((it) => !!state.memo.starred[it.id]);
    return {
      id: '__starred__',
      shortLabel: '⭐ 重点星标',
      title: '⭐ 我的考前重点星标夹',
      tip: '点击任意卡片右上角的「☆」即可收藏到这里，考前 5 分钟专攻最容易忘的硬骨头。',
      groups: [{ id: 'g_starred', title: `已星标重点（${items.length} 条）`, items }],
    };
  }
  return MEMO.sections.find((s) => s.id === state.memo.secId) || MEMO.sections[0];
}

function getMemoScopedItems() {
  const sec = getMemoActiveSection();
  if (!sec) return [];
  if (sec.id === '__starred__') return sec.groups[0].items;
  if (state.memo.grpId && state.memo.grpId !== 'all') {
    const grp = sec.groups.find((g) => g.id === state.memo.grpId);
    if (grp) return grp.items;
  }
  return sec.groups.flatMap((g) => g.items);
}

function shortGroupLabel(title) {
  return String(title || '').replace(/^\d+\.\d+\s*/, '');
}

function buildMemoFlashQueue(includeMastered = false) {
  const sec = getMemoActiveSection();
  const scopeKey = `${sec?.id || ''}:${state.memo.grpId || 'all'}:${state.memo.fcBatchSize}`;
  const items = getMemoScopedItems();
  const filtered = includeMastered ? items : items.filter((it) => !state.memo.mastered[it.id]);
  const ordered = state.memo.fcShuffle ? shuffle(filtered) : filtered.slice();
  const batch =
    !includeMastered && state.memo.fcBatchSize > 0
      ? ordered.slice(0, state.memo.fcBatchSize)
      : ordered;
  state.memo.fcQueue = batch.map((it) => ({ id: it.id, _retry: false }));
  state.memo.fcFlipped = false;
  state.memo.fcScopeKey = scopeKey;
}

function ensureMemoFlashQueue() {
  const sec = getMemoActiveSection();
  const scopeKey = `${sec?.id || ''}:${state.memo.grpId || 'all'}:${state.memo.fcBatchSize}`;
  if (state.memo.fcScopeKey !== scopeKey) {
    buildMemoFlashQueue(false);
  }
}

function updateMemoCountersInPlace() {
  const totalDone = memoMasteredCount();
  const pct = MEMO_TOTAL ? Math.round((totalDone / MEMO_TOTAL) * 100) : 0;

  const navBtn = document.querySelector('[data-mode="memo"]');
  if (navBtn) navBtn.textContent = `直接开背 (${totalDone}/${MEMO_TOTAL})`;

  const totalBadge = document.getElementById('memo-total-badge');
  if (totalBadge) totalBadge.textContent = `${totalDone}/${MEMO_TOTAL} (${pct}%)`;

  const dailyBadge = document.getElementById('memo-daily-badge');
  if (dailyBadge) dailyBadge.textContent = `🔥 今日 ${state.memo.daily.count} 条`;

  const totalBar = document.getElementById('memo-total-bar');
  if (totalBar) totalBar.style.width = `${pct}%`;

  const starBtn = document.querySelector('[data-memo-sec="__starred__"]');
  if (starBtn) starBtn.textContent = `⭐ 重点星标 (${memoStarredCount()})`;

  document.querySelectorAll('[data-memo-sec]').forEach((btn) => {
    if (btn.dataset.memoSec === '__starred__') return;
    const s = MEMO.sections.find((x) => x.id === btn.dataset.memoSec);
    if (!s) return;
    btn.textContent = `${s.shortLabel} (${memoMasteredCount(s.id)}/${memoSectionTotal(s)})`;
  });

  const sec = getMemoActiveSection();
  if (sec) {
    const secDone = memoMasteredCount(sec.id);
    const secTotal = memoSectionTotal(sec);
    const secBadge = document.querySelector('[data-memo-sec-cnt]');
    if (secBadge) secBadge.textContent = `${secDone} / ${secTotal}`;

    document.querySelectorAll('[data-memo-grp]').forEach((btn) => {
      const gid = btn.dataset.memoGrp;
      if (gid === 'all') {
        btn.textContent = `全部 (${secDone}/${secTotal})`;
      } else {
        const g = sec.groups.find((x) => x.id === gid);
        if (g) {
          const gd = memoMasteredCount(sec.id, g.id);
          btn.textContent = `${shortGroupLabel(g.title)} (${gd}/${g.items.length})`;
        }
      }
    });

    document.querySelectorAll('[data-memo-grp-cnt]').forEach((el) => {
      const g = sec.groups.find((x) => x.id === el.dataset.memoGrpCnt);
      if (g) el.textContent = `${memoMasteredCount(sec.id, g.id)}/${g.items.length}`;
    });
  }
}

function stepMemoAutoPlay(runId) {
  if (!state.memo.fcAutoPlay || runId !== memoAutoPlayRunId) return;
  if (state.mode !== 'memo' || state.memo.viewMode !== 'card') {
    stopMemoAutoPlay();
    return;
  }
  const q = state.memo.fcQueue;
  if (!q.length) {
    stopMemoAutoPlay();
    render();
    return;
  }
  const item = MEMO_BY_ID[q[0].id];
  if (!item) {
    stopMemoAutoPlay();
    return;
  }
  const frontText = state.memo.fcSwap ? item.back : item.front;
  const backText = state.memo.fcSwap ? item.front : item.back;

  if (!state.memo.fcFlipped) {
    const frontEn = cleanEnglishSpeechChunk(frontText);
    const afterFront = () => {
      if (!state.memo.fcAutoPlay || runId !== memoAutoPlayRunId) return;
      memoAutoPlayTimer = setTimeout(() => {
        if (!state.memo.fcAutoPlay || runId !== memoAutoPlayRunId) return;
        state.memo.fcFlipped = true;
        refreshMemoListInPlace();
        memoAutoPlayTimer = setTimeout(() => stepMemoAutoPlay(runId), 450);
      }, 950);
    };
    if (frontEn) speakEnglish(frontEn, afterFront);
    else memoAutoPlayTimer = setTimeout(afterFront, 1100);
  } else {
    const backEn = cleanEnglishSpeechChunk(backText) || extractEnglishForSpeech(item);
    const afterBack = () => {
      if (!state.memo.fcAutoPlay || runId !== memoAutoPlayRunId) return;
      memoAutoPlayTimer = setTimeout(() => {
        if (!state.memo.fcAutoPlay || runId !== memoAutoPlayRunId) return;
        if (q.length > 1) q.push(q.shift());
        state.memo.fcFlipped = false;
        refreshMemoListInPlace();
        memoAutoPlayTimer = setTimeout(() => stepMemoAutoPlay(runId), 550);
      }, 1500);
    };
    if (backEn) speakEnglish(backEn, afterBack);
    else memoAutoPlayTimer = setTimeout(afterBack, 1600);
  }
}

function startMemoAutoPlay() {
  stopMemoAutoPlay();
  ensureMemoFlashQueue();
  if (!state.memo.fcQueue.length) {
    buildMemoFlashQueue(true);
  }
  if (!state.memo.fcQueue.length) return;
  state.memo.fcAutoPlay = true;
  const runId = memoAutoPlayRunId;
  render();
  memoAutoPlayTimer = setTimeout(() => stepMemoAutoPlay(runId), 250);
}

function matchesMemoFilter(item) {
  const isDone = !!state.memo.mastered[item.id];
  if (state.memo.filter === 'unmastered' && isDone) return false;
  if (state.memo.filter === 'mastered' && !isDone) return false;
  const q = state.memo.query.trim().toLowerCase();
  if (!q) return true;
  const hay = `${item.tag || ''} ${item.front || ''} ${item.back || ''} ${item.note || ''} ${item._secLabel || ''} ${item._grpTitle || ''}`.toLowerCase();
  return hay.includes(q);
}

function renderMemoCardHtml(item, showSectionTag = false) {
  const isDone = !!state.memo.mastered[item.id];
  const isStar = !!state.memo.starred[item.id];
  const isOccluded = state.memo.hideAnswer && !state.memo.revealed[item.id];
  const badgeText = showSectionTag && item._secLabel ? `${item._secLabel} · ${item.tag}` : item.tag;
  const hasSpeech = !!extractEnglishForSpeech(item);
  const showCopy = !!item.mono || (item._secId === 'part5' && item.id.startsWith('m_p5_q')) || (item._secId === 'part6' && item.id.includes('essay'));

  const jumpBtn = item.jumpTo
    ? `<button class="btn btn-sm btn-soft" data-memo-jump="${esc(item.jumpTo)}">前往本节 →</button>`
    : '';
  const starBtn = `<button class="btn btn-sm ${isStar ? 'btn-star' : ''}" data-memo-star="${esc(item.id)}" title="${isStar ? '取消星标' : '标为考前重点'}" aria-label="重点星标">${isStar ? '⭐' : '☆'}</button>`;
  const speakBtn = hasSpeech
    ? `<button class="btn btn-sm" data-memo-speak="${esc(item.id)}" title="朗读英文发音" aria-label="朗读英文发音">🔊</button>`
    : '';
  const copyBtn = showCopy
    ? `<button class="btn btn-sm" data-memo-copy="${esc(item.id)}" title="复制正文">复制</button>`
    : '';

  const backHtml = isOccluded
    ? `<div class="memo-back occluded" role="button" tabindex="0" data-memo-reveal="${esc(item.id)}">👁 点击翻开答案 / 译文 / 改写</div>`
    : `<div class="memo-back ${item.mono ? 'mono-block' : ''}" ${state.memo.hideAnswer ? `style="cursor:pointer;" title="点击再次遮挡" data-memo-reveal="${esc(item.id)}"` : ''}>
         <div>${formatMemoRichText(item.back)}</div>
         ${item.note ? `<div class="memo-note">${formatMemoRichText(item.note)}</div>` : ''}
       </div>`;

  return `
    <article class="memo-card ${isDone ? 'mastered' : ''}" data-memo-card="${esc(item.id)}">
      <div class="row-between">
        <span class="badge badge-muted">${esc(badgeText)}</span>
        <div class="row-gap">
          ${speakBtn}
          ${starBtn}
          ${copyBtn}
          ${jumpBtn}
          <button class="btn btn-sm ${isDone ? 'btn-done' : ''}" data-memo-toggle="${esc(item.id)}">${isDone ? '✓ 已背会' : '标记已背'}</button>
        </div>
      </div>
      <div class="memo-front">${formatMemoRichText(item.front)}</div>
      ${backHtml}
    </article>
  `;
}

function renderMemoFlashcardHtml() {
  ensureMemoFlashQueue();
  const sec = getMemoActiveSection();
  const q = state.memo.fcQueue;
  const scopedItems = getMemoScopedItems();
  const remainingUnmastered = scopedItems.filter((it) => !state.memo.mastered[it.id]).length;
  const secIdx = MEMO.sections.findIndex((s) => s.id === sec?.id);
  const nextSec = secIdx >= 0 && secIdx < MEMO.sections.length - 1 ? MEMO.sections[secIdx + 1] : null;

  if (!q.length) {
    if (sec?.id === '__starred__' && !scopedItems.length) {
      return `
        <div class="subcard stack" style="text-align:center;padding:28px 18px;">
          <div style="font-size:26px;">⭐</div>
          <strong>重点星标夹还是空的</strong>
          <div class="muted">刷任意板块时点右上角的「☆」，就能把最容易忘的词、错搭和模板收进这里，考前 5 分钟一键冲刺。</div>
          <div><button class="btn btn-primary btn-sm" data-memo-jump="${esc(MEMO.sections[1]?.id || MEMO.sections[0]?.id || '')}">前往背诵板块 →</button></div>
        </div>
      `;
    }

    if (remainingUnmastered > 0) {
      const nextChunk = state.memo.fcBatchSize > 0 ? Math.min(state.memo.fcBatchSize, remainingUnmastered) : remainingUnmastered;
      return `
        <div class="fc-done-box">
          <div style="font-size:28px;">🎯</div>
          <strong style="font-size:17px;">本轮微冲刺完成！</strong>
          <div class="muted">今日累计已攻克 <strong>${state.memo.daily.count}</strong> 条，本组还剩 <strong>${remainingUnmastered}</strong> 条未背会。</div>
          <div class="row-gap" style="margin-top:6px;">
            <button class="btn btn-primary btn-sm" data-fc-action="next-batch">继续下一组 ${nextChunk} 张 →</button>
            ${nextSec ? `<button class="btn btn-sm" data-memo-jump="${esc(nextSec.id)}">换板块：${esc(nextSec.shortLabel)}</button>` : ''}
          </div>
        </div>
      `;
    }

    return `
      <div class="fc-done-box">
        <div style="font-size:28px;">🎉</div>
        <strong style="font-size:17px;">本组卡片已全部背会！</strong>
        <div class="muted">今日累计攻克 <strong>${state.memo.daily.count}</strong> 张卡片。可以切下一板块，或乱序再刷一遍巩固记忆。</div>
        <div class="row-gap" style="margin-top:6px;">
          <button class="btn btn-sm" data-fc-action="review-all">乱序重刷本组全部</button>
          ${nextSec ? `<button class="btn btn-primary btn-sm" data-memo-jump="${esc(nextSec.id)}">前往：${esc(nextSec.shortLabel)} →</button>` : ''}
        </div>
      </div>
    `;
  }

  const entry = q[0];
  const item = MEMO_BY_ID[entry.id];
  if (!item) return '<div class="subcard muted">加载中…</div>';

  const flipped = state.memo.fcFlipped;
  const isStar = !!state.memo.starred[item.id];
  const hasSpeech = !!extractEnglishForSpeech(item);
  const showCopy = !!item.mono || (item._secId === 'part5' && item.id.startsWith('m_p5_q')) || (item._secId === 'part6' && item.id.includes('essay'));

  const frontRaw = state.memo.fcSwap ? item.back : item.front;
  const backRaw = state.memo.fcSwap ? item.front : item.back;

  return `
    <div class="row-between muted">
      <div class="row-gap">
        <span class="badge mono">剩 ${q.length} 张</span>
        <span class="badge badge-muted mono">已背 ${state.memo.fcSessionDone}</span>
        ${state.memo.fcSwap ? '<span class="badge badge-muted">反→正</span>' : ''}
        ${entry._retry ? '<span class="badge" style="background:var(--warning-soft);color:var(--warning);">回炉</span>' : ''}
        ${state.memo.fcAutoPlay ? '<span class="badge" style="background:var(--primary-soft);color:var(--primary);">🎧 连播</span>' : ''}
      </div>
      <span class="muted"><span class="mobile-hide">点卡翻面 · </span>左右滑切卡</span>
    </div>

    <div class="fc-stage ${flipped ? 'flipped' : ''}" id="fc-stage" data-fc-action="flip">
      <div class="stack">
        <div class="row-between">
          <span class="badge badge-muted">${esc(item.tag)}</span>
          <div class="row-gap">
            ${hasSpeech ? `<button class="btn btn-sm" data-memo-speak="${esc(item.id)}" title="朗读英文（快捷键 R）">🔊</button>` : ''}
            <button class="btn btn-sm ${isStar ? 'btn-star' : ''}" data-memo-star="${esc(item.id)}" title="${isStar ? '取消星标' : '加入考前重点'}">${isStar ? '⭐' : '☆'}</button>
            ${showCopy ? `<button class="btn btn-sm" data-memo-copy="${esc(item.id)}">复制</button>` : ''}
            ${item.jumpTo ? `<button class="btn btn-sm btn-soft" data-memo-jump="${esc(item.jumpTo)}">前往本节 →</button>` : ''}
          </div>
        </div>
        <div class="fc-front">${formatMemoRichText(frontRaw)}</div>
      </div>

      ${
        flipped
          ? `<div class="fc-answer">
               <div class="fc-back-text">${formatMemoRichText(backRaw)}</div>
               ${item.note ? `<div class="memo-note">${formatMemoRichText(item.note)}</div>` : ''}
             </div>`
          : `<div class="fc-prompt-hint">👆 先在脑中回想答案，再点击卡片任意处翻面</div>`
      }
    </div>

    <div class="fc-swipe-hint" id="fc-swipe-hint"></div>

    <div class="one-screen-footer">
      ${
        flipped
          ? `<div class="fc-actions">
               <button class="btn btn-warn" data-fc-action="retry">← 还没熟 · 重来</button>
               <button class="btn btn-success" data-fc-action="known">✓ 已背会 · 下一张</button>
             </div>`
          : `<div class="row-between">
               <button class="btn" data-fc-action="skip">跳过</button>
               <button class="btn btn-primary" style="flex:1;max-width:260px;" data-fc-action="flip">翻开答案</button>
             </div>`
      }
    </div>
  `;
}

function renderMemoListHtml() {
  if (state.memo.viewMode === 'card') {
    return renderMemoFlashcardHtml();
  }

  const q = state.memo.query.trim();
  if (q) {
    const matched = MEMO_ALL_ITEMS.filter(matchesMemoFilter);
    if (!matched.length) {
      return `<div class="subcard muted" style="text-align:center;padding:24px;">未找到包含「${esc(q)}」的背诵条目，换个关键词试试。</div>`;
    }
    const capped = matched.slice(0, 120);
    return `
      <div class="muted">全清单共匹配 <strong>${matched.length}</strong> 条${matched.length > 120 ? '（仅展示前 120 条，请继续输入缩小范围）' : ''}：</div>
      <div class="stack">${capped.map((it) => renderMemoCardHtml(it, true)).join('')}</div>
    `;
  }

  const sec = getMemoActiveSection();
  if (!sec) return '<div class="subcard muted">暂无背诵条目。</div>';

  const secTotal = memoSectionTotal(sec);
  const secDone = memoMasteredCount(sec.id);

  if (sec.id === '__starred__' && !secTotal) {
    return `
      <div class="subcard stack" style="text-align:center;padding:28px 18px;">
        <div style="font-size:26px;">⭐</div>
        <strong>重点星标夹还是空的</strong>
        <div class="muted">看到容易忘的单词、错搭、改写句或模板，点卡片右上角「☆」即可收藏到这里，考前 5 分钟一键冲刺。</div>
      </div>
    `;
  }

  const targetGroups =
    sec.id !== '__starred__' && state.memo.grpId && state.memo.grpId !== 'all'
      ? sec.groups.filter((g) => g.id === state.memo.grpId)
      : sec.groups;

  const groupsHtml = targetGroups
    .map((grp) => {
      const visibleItems = grp.items.filter(matchesMemoFilter);
      if (!visibleItems.length) return '';
      const grpDone = sec.id === '__starred__' ? secDone : memoMasteredCount(sec.id, grp.id);
      return `
        <div class="stack">
          <div class="memo-group-title">
            <span>${esc(grp.title)}</span>
            <span class="muted mono" data-memo-grp-cnt="${esc(grp.id)}">${grpDone}/${grp.items.length}</span>
          </div>
          ${visibleItems.map((it) => renderMemoCardHtml(it, sec.id === '__starred__')).join('')}
        </div>
      `;
    })
    .filter(Boolean)
    .join('');

  return `
    <div class="subcard stack">
      <div class="row-between">
        <div>
          <strong style="font-size:15px;">${esc(sec.title)}</strong>
          ${sec.tip ? `<div class="muted" style="margin-top:3px;">${esc(sec.tip)}</div>` : ''}
        </div>
        <span class="badge mono" data-memo-sec-cnt="${esc(sec.id)}">${secDone} / ${secTotal}</span>
      </div>
    </div>
    ${
      groupsHtml ||
      '<div class="subcard muted" style="text-align:center;padding:24px;">当前筛选条件下本组已全部清空！切换「全部」或前往下一板块继续冲刺。</div>'
    }
  `;
}

function renderMemo() {
  const totalDone = memoMasteredCount();
  const pct = MEMO_TOTAL ? Math.round((totalDone / MEMO_TOTAL) * 100) : 0;
  const sec = getMemoActiveSection();
  const isCardMode = state.memo.viewMode === 'card';
  const isZen = isCardMode && state.memo.zenMode;
  const rateLabel = `${state.memo.speechRate}×`;

  if (isZen) {
    const scopeLabel =
      sec?.id === '__starred__'
        ? '⭐ 重点星标'
        : state.memo.grpId !== 'all'
        ? shortGroupLabel(sec?.groups.find((g) => g.id === state.memo.grpId)?.title || sec?.shortLabel)
        : sec?.shortLabel || '';

    return `
      <section class="card stack-lg one-screen-card">
        <div class="zen-topbar">
          <div class="row-gap">
            <button class="btn btn-sm" data-action="memo-zen">← 退出</button>
            <span class="badge badge-muted">${esc(scopeLabel)}</span>
            <span class="badge mono" id="memo-daily-badge">🔥 今日 ${state.memo.daily.count}</span>
          </div>
          <div class="row-gap">
            <button class="btn btn-sm ${state.memo.fcAutoPlay ? 'btn-playing' : ''}" data-action="memo-fc-autoplay">
              ${state.memo.fcAutoPlay ? '⏹ 停播' : '🎧 连播'}
            </button>
            <button class="btn btn-sm" data-action="memo-rate">${rateLabel}</button>
            <button class="btn btn-sm ${state.memo.fcSwap ? 'btn-soft' : ''}" data-action="memo-fc-swap">🔁</button>
          </div>
        </div>
        <div id="memo-list-root" class="stack-lg fc-root">${renderMemoListHtml()}</div>
      </section>
    `;
  }

  const starTab = `<button class="pill ${(isCardMode || !state.memo.query.trim()) && state.memo.secId === '__starred__' ? 'active' : ''}" data-memo-sec="__starred__">⭐ 重点星标 (${memoStarredCount()})</button>`;

  const secTabs =
    MEMO.sections
      .map((s) => {
        const d = memoMasteredCount(s.id);
        const t = memoSectionTotal(s);
        const active = (isCardMode || !state.memo.query.trim()) && s.id === state.memo.secId;
        return `<button class="pill ${active ? 'active' : ''}" data-memo-sec="${esc(s.id)}">${esc(s.shortLabel)} (${d}/${t})</button>`;
      })
      .join('') + starTab;

  const subGroupHtml =
    sec && sec.id !== '__starred__' && sec.groups.length > 1 && (isCardMode || !state.memo.query.trim())
      ? `<div class="memo-subtabs scroll-row">
           <button class="pill ${state.memo.grpId === 'all' ? 'active' : ''}" data-memo-grp="all">全部 (${memoMasteredCount(sec.id)}/${memoSectionTotal(sec)})</button>
           ${sec.groups
             .map(
               (g) =>
                 `<button class="pill ${state.memo.grpId === g.id ? 'active' : ''}" data-memo-grp="${esc(g.id)}">${esc(shortGroupLabel(g.title))} (${memoMasteredCount(sec.id, g.id)}/${g.items.length})</button>`
             )
             .join('')}
         </div>`
      : '';

  const controlsHtml = isCardMode
    ? `<div class="scroll-row">
         <button class="btn btn-sm btn-soft" data-action="memo-zen">🧘 沉浸</button>
         <button class="btn btn-sm ${state.memo.fcBatchSize === 15 ? 'btn-soft' : ''}" data-action="memo-fc-batch">
           ${state.memo.fcBatchSize === 15 ? '🎯 每次15张' : '🎯 全部未背'}
         </button>
         <button class="btn btn-sm ${state.memo.fcAutoPlay ? 'btn-playing' : ''}" data-action="memo-fc-autoplay">
           ${state.memo.fcAutoPlay ? '⏹ 停止连播' : '🎧 连播'}
         </button>
         <button class="btn btn-sm ${state.memo.fcAutoSpeak ? 'btn-soft' : ''}" data-action="memo-fc-autospeak">
           ${state.memo.fcAutoSpeak ? '🔊 自动读:开' : '🔊 自动读:关'}
         </button>
         <button class="btn btn-sm" data-action="memo-rate">语速 ${rateLabel}</button>
         <button class="btn btn-sm ${state.memo.fcShuffle ? 'btn-soft' : ''}" data-action="memo-fc-shuffle">
           ${state.memo.fcShuffle ? '乱序' : '顺序'}
         </button>
         <button class="btn btn-sm ${state.memo.fcSwap ? 'btn-soft' : ''}" data-action="memo-fc-swap">
           ${state.memo.fcSwap ? '🔁 反→正' : '🔁 正→反'}
         </button>
         <button class="btn btn-sm" data-action="memo-fc-review-all">重刷本组</button>
         <button class="btn btn-sm" data-action="memo-reset-sec">重置本节</button>
       </div>`
    : `<div class="row-between">
         <div class="memo-search-wrap">
           <input
             type="search"
             id="memo-search-input"
             class="memo-search-input"
             placeholder="搜索中/英文、词根或题号（全清单即时检索）…"
             value="${esc(state.memo.query)}"
           />
           <button class="btn btn-sm" id="memo-clear-search" style="${state.memo.query ? '' : 'display:none;'}">清空</button>
         </div>
         <div class="scroll-row">
           <button class="btn btn-sm ${state.memo.hideAnswer ? 'btn-soft' : ''}" data-action="memo-toggle-hide">
             ${state.memo.hideAnswer ? '遮挡自测：开' : '遮挡自测：关'}
           </button>
           ${
             state.memo.hideAnswer
               ? `<button class="btn btn-sm" data-action="memo-peek-all">${Object.keys(state.memo.revealed).length ? '全部重新遮挡' : '全部翻开'}</button>`
               : ''
           }
           <button class="btn btn-sm" data-action="memo-rate">语速 ${rateLabel}</button>
           <select class="select-box" id="memo-filter-sel" aria-label="背诵状态筛选">
             <option value="all" ${state.memo.filter === 'all' ? 'selected' : ''}>全部条目</option>
             <option value="unmastered" ${state.memo.filter === 'unmastered' ? 'selected' : ''}>只看未背会</option>
             <option value="mastered" ${state.memo.filter === 'mastered' ? 'selected' : ''}>只看已背会</option>
           </select>
           <button class="btn btn-sm" data-action="memo-reset-sec">重置本节</button>
         </div>
       </div>`;

  return `
    <section class="card stack-lg ${isCardMode ? 'one-screen-card' : ''}">
      <div class="row-between">
        <div class="mobile-hide">
          <h2 style="margin:0;font-size:16px;">${esc(MEMO.title)}</h2>
          <div class="muted compact-hide">${esc(MEMO.subtitle)}</div>
        </div>
        <div class="row-gap mobile-spread">
          <div class="row-gap">
            <span class="badge mono" id="memo-daily-badge">🔥 今日 ${state.memo.daily.count} 条</span>
            <span class="badge badge-muted mono" id="memo-total-badge">${totalDone}/${MEMO_TOTAL} (${pct}%)</span>
          </div>
          <div class="row-gap">
            <button class="pill ${!isCardMode ? 'active' : ''}" data-memo-view="list">清单</button>
            <button class="pill ${isCardMode ? 'active' : ''}" data-memo-view="card">⚡ 闪卡</button>
          </div>
        </div>
      </div>

      <div class="bar-track"><div class="bar-fill" id="memo-total-bar" style="width:${pct}%"></div></div>

      <div class="scroll-row">${secTabs}</div>
      ${subGroupHtml}
      ${controlsHtml}

      <div id="memo-list-root" class="stack-lg ${isCardMode ? 'fc-root' : ''}">${renderMemoListHtml()}</div>
    </section>
  `;
}

function refreshMemoListInPlace() {
  const listRoot = document.getElementById('memo-list-root');
  if (listRoot) {
    listRoot.innerHTML = renderMemoListHtml();
    bindMemoListEvents();
  }
}

function handleFlashcardAction(act) {
  const q = state.memo.fcQueue;
  if (act === 'flip') {
    if (!q.length) return;
    stopMemoAutoPlay();
    state.memo.fcFlipped = !state.memo.fcFlipped;
    if (state.memo.fcFlipped && state.memo.fcAutoSpeak) {
      speakEnglish(extractEnglishForSpeech(MEMO_BY_ID[q[0].id]));
    }
    refreshMemoListInPlace();
  } else if (act === 'retry') {
    if (!q.length) return;
    stopMemoAutoPlay();
    const cur = q.shift();
    cur._retry = true;
    const offset = Math.min(q.length, 3 + Math.floor(Math.random() * 3));
    q.splice(offset, 0, cur);
    state.memo.fcFlipped = false;
    refreshMemoListInPlace();
  } else if (act === 'known') {
    if (!q.length) return;
    stopMemoAutoPlay();
    const cur = q.shift();
    if (!state.memo.mastered[cur.id]) {
      bumpMemoDailyCount(1);
    }
    state.memo.mastered[cur.id] = true;
    saveMemoMastered(state.memo.mastered);
    state.memo.fcSessionDone += 1;
    state.memo.fcFlipped = false;
    refreshMemoListInPlace();
    updateMemoCountersInPlace();
  } else if (act === 'skip') {
    stopMemoAutoPlay();
    if (q.length > 1) q.push(q.shift());
    state.memo.fcFlipped = false;
    refreshMemoListInPlace();
  } else if (act === 'next-batch') {
    stopMemoAutoPlay();
    buildMemoFlashQueue(false);
    refreshMemoListInPlace();
    updateMemoCountersInPlace();
  } else if (act === 'review-all') {
    stopMemoAutoPlay();
    state.memo.fcShuffle = true;
    saveMemoPrefs();
    buildMemoFlashQueue(true);
    render();
  }
}

function bindFlashcardSwipe(stage) {
  let startX = -1;
  let startY = 0;
  let dx = 0;
  let swiping = false;
  let suppressedClick = false;
  const hint = document.getElementById('fc-swipe-hint');

  stage.addEventListener(
    'touchstart',
    (e) => {
      if (e.touches.length !== 1) return;
      const tx = e.touches[0].clientX;
      // Ignore screen-edge touches so iOS Chrome Back/Forward swipe gestures are never hijacked
      if (tx < 24 || tx > window.innerWidth - 24) {
        startX = -1;
        return;
      }
      startX = tx;
      startY = e.touches[0].clientY;
      dx = 0;
      swiping = false;
      suppressedClick = false;
    },
    { passive: true }
  );

  stage.addEventListener(
    'touchmove',
    (e) => {
      if (startX < 0 || e.touches.length !== 1) return;
      const curX = e.touches[0].clientX - startX;
      const curY = e.touches[0].clientY - startY;
      if (!swiping && Math.abs(curX) > 14 && Math.abs(curX) > Math.abs(curY) * 1.2) {
        swiping = true;
        stage.classList.add('swiping');
      }
      if (!swiping) return;
      dx = curX;
      stage.style.transform = `translateX(${dx * 0.55}px) rotate(${dx * 0.02}deg)`;
      stage.classList.toggle('swipe-ok', dx >= 32);
      stage.classList.toggle('swipe-retry', dx <= -32);
      if (hint) {
        if (dx >= 65) hint.textContent = '👉 松手标记「✓ 已背会」';
        else if (dx <= -65) hint.textContent = '👈 松手「还没熟 · 稍后重来」';
        else hint.textContent = '';
      }
    },
    { passive: true }
  );

  stage.addEventListener('touchend', () => {
    if (!swiping) {
      startX = -1;
      return;
    }
    startX = -1;
    suppressedClick = true;
    stage.classList.remove('swiping', 'swipe-ok', 'swipe-retry');
    stage.style.transform = '';
    if (hint) hint.textContent = '';
    if (dx >= 65) handleFlashcardAction('known');
    else if (dx <= -65) handleFlashcardAction('retry');
    setTimeout(() => { suppressedClick = false; }, 120);
  });

  stage.addEventListener(
    'click',
    (e) => {
      if (suppressedClick) {
        e.stopImmediatePropagation();
        e.preventDefault();
      }
    },
    true
  );
}

function bindMemoListEvents() {
  const scope = document.getElementById('memo-list-root');
  if (!scope) return;

  const fcStage = scope.querySelector('#fc-stage');
  if (fcStage) bindFlashcardSwipe(fcStage);

  scope.querySelectorAll('[data-memo-speak]').forEach((el) => {
    el.addEventListener('click', (e) => {
      e.stopPropagation();
      const item = MEMO_BY_ID[el.dataset.memoSpeak];
      speakEnglish(extractEnglishForSpeech(item));
    });
  });

  scope.querySelectorAll('[data-memo-star]').forEach((el) => {
    el.addEventListener('click', (e) => {
      e.stopPropagation();
      const id = el.dataset.memoStar;
      const nextStar = !state.memo.starred[id];
      if (nextStar) state.memo.starred[id] = true;
      else delete state.memo.starred[id];
      saveMemoStarred(state.memo.starred);

      el.classList.toggle('btn-star', nextStar);
      el.textContent = nextStar ? '⭐' : '☆';
      el.title = nextStar ? '取消星标' : '标为考前重点';

      if (state.memo.secId === '__starred__') {
        state.memo.fcScopeKey = '';
        refreshMemoListInPlace();
      }
      updateMemoCountersInPlace();
    });
  });

  scope.querySelectorAll('[data-memo-copy]').forEach((el) => {
    el.addEventListener('click', async (e) => {
      e.stopPropagation();
      const item = MEMO_BY_ID[el.dataset.memoCopy];
      if (!item) return;
      try {
        await navigator.clipboard.writeText(item.back);
        const orig = el.textContent;
        el.textContent = '✓ 已复制';
        setTimeout(() => { el.textContent = orig; }, 1400);
      } catch {
        // Clipboard unavailable
      }
    });
  });

  scope.querySelectorAll('[data-memo-reveal]').forEach((el) => {
    el.addEventListener('click', () => {
      const id = el.dataset.memoReveal;
      if (state.memo.revealed[id]) delete state.memo.revealed[id];
      else state.memo.revealed[id] = true;
      refreshMemoListInPlace();
    });
  });

  scope.querySelectorAll('[data-memo-toggle]').forEach((el) => {
    el.addEventListener('click', (e) => {
      e.stopPropagation();
      const id = el.dataset.memoToggle;
      const nextDone = !state.memo.mastered[id];
      if (nextDone) {
        state.memo.mastered[id] = true;
        bumpMemoDailyCount(1);
      } else {
        delete state.memo.mastered[id];
      }
      saveMemoMastered(state.memo.mastered);

      const card = el.closest('[data-memo-card]');
      if (card && state.memo.filter === 'all') {
        card.classList.toggle('mastered', nextDone);
        el.classList.toggle('btn-done', nextDone);
        el.textContent = nextDone ? '✓ 已背会' : '标记已背';
        updateMemoCountersInPlace();
      } else {
        refreshMemoListInPlace();
        updateMemoCountersInPlace();
      }
    });
  });

  scope.querySelectorAll('[data-memo-jump]').forEach((el) => {
    el.addEventListener('click', (e) => {
      e.stopPropagation();
      stopMemoAutoPlay();
      state.memo.secId = el.dataset.memoJump;
      state.memo.grpId = 'all';
      state.memo.query = '';
      state.memo.fcScopeKey = '';
      saveMemoPrefs();
      render();
      window.scrollTo({ top: 0, behavior: 'smooth' });
    });
  });

  scope.querySelectorAll('[data-fc-action]').forEach((el) => {
    el.addEventListener('click', (e) => {
      e.stopPropagation();
      handleFlashcardAction(el.dataset.fcAction);
    });
  });
}

function render() {
  const root = document.getElementById('app');
  if (!root) return;
  const zenActive = state.mode === 'memo' && state.memo.viewMode === 'card' && state.memo.zenMode;
  const curMockQ = state.mock.questions[state.mock.idx];
  const oneScreenActive =
    (state.mode === 'drill' && state.drillPart !== 'p4') ||
    (state.mode === 'memo' && state.memo.viewMode === 'card') ||
    (state.mode === 'mock' && !!curMockQ && !curMockQ.passage && !state.mock.submitted) ||
    (state.mode === 'mistakes' && state.mistakeDrill.active && state.mistakeDrill.queue.length > 0);
  const readingSplitActive =
    (state.mode === 'drill' && state.drillPart === 'p4') ||
    (state.mode === 'mock' && !!curMockQ && !!curMockQ.passage && !state.mock.submitted);

  document.body.classList.toggle('zen-mode', zenActive);
  document.body.classList.toggle('one-screen-mode', oneScreenActive);
  document.body.classList.toggle('reading-split-mode', readingSplitActive);

  let body = '';
  if (state.mode === 'drill') body = renderDrill();
  else if (state.mode === 'mock') body = renderMock();
  else if (state.mode === 'memo') body = renderMemo();
  else if (state.mode === 'mistakes') body = renderMistakes();
  else if (state.mode === 'stats') body = renderStats();

  root.innerHTML = `<div class="wrap">${renderHeader()}${body}</div>`;
  bindEvents();

  // Keep active horizontal pill / mock question dot visible on mobile screens
  requestAnimationFrame(() => {
    document.querySelectorAll('.scroll-row .active, .tabs .active, .nav-dots .current').forEach((el) => {
      try {
        el.scrollIntoView({ inline: 'nearest', block: 'nearest' });
      } catch {}
    });
  });
}

function bindEvents() {
  document.querySelectorAll('[data-mode]').forEach((el) => {
    el.addEventListener('click', () => {
      cancelDrillAutoNext();
      cancelMockSubmitConfirm();
      if (el.dataset.mode !== 'memo') {
        stopMemoAutoPlay();
        state.memo.zenMode = false;
      }
      state.mode = el.dataset.mode;
      if (state.mode === 'mock' && !state.mock.questions.length) initMockExam();
      else render();
    });
  });

  document.querySelectorAll('[data-action="signin"]').forEach((el) => {
    el.addEventListener('click', () => ensureSignedInForSave());
  });

  document.querySelectorAll('[data-action="signout"]').forEach((el) => {
    el.addEventListener('click', async () => {
      await signOutUser();
    });
  });

  document.querySelectorAll('[data-action="toggle-theme"]').forEach((el) => {
    el.addEventListener('click', () => {
      state.theme = state.theme === 'dark' ? 'light' : 'dark';
      document.documentElement.setAttribute('data-theme', state.theme);
      syncThemeColorMeta();
      render();
    });
  });

  document.querySelectorAll('[data-action="pwa-install"]').forEach((el) => {
    el.addEventListener('click', () => triggerPwaInstall());
  });
  document.querySelectorAll('[data-action="pwa-close-guide"]').forEach((el) => {
    el.addEventListener('click', () => {
      state.pwa.showGuide = false;
      render();
    });
  });
  document.querySelectorAll('[data-action="pwa-apply-update"]').forEach((el) => {
    el.addEventListener('click', () => applyPwaUpdate());
  });

  document.querySelectorAll('[data-action="dismiss-sync"]').forEach((el) => {
    el.addEventListener('click', () => {
      state.syncNotice = null;
      render();
    });
  });

  // Drill controls
  document.querySelectorAll('[data-dpart]').forEach((el) => {
    el.addEventListener('click', () => {
      cancelDrillAutoNext();
      state.drillPart = el.dataset.dpart;
      state.drillFilter = 'all';
      rebuildDrillQueue(false);
      render();
    });
  });

  const sel = document.getElementById('drill-filter-sel');
  if (sel) {
    sel.addEventListener('change', () => {
      state.drillFilter = sel.value;
      rebuildDrillQueue(false);
      render();
    });
  }

  document.querySelector('[data-action="drill-reshuffle"]')?.addEventListener('click', () => {
    rebuildDrillQueue(true);
    render();
  });
  document.querySelector('[data-action="toggle-autonext"]')?.addEventListener('click', () => {
    cancelDrillAutoNext();
    state.drillAutoNext = !state.drillAutoNext;
    saveDrillPrefs();
    render();
  });
  document.querySelector('[data-action="toggle-hint"]')?.addEventListener('click', () => {
    state.drillShowHint = !state.drillShowHint;
    if (state.drillShowHint) state.drillUsedHint = true;
    render();
  });
  document.querySelector('[data-action="toggle-drill-zh"]')?.addEventListener('click', () => {
    state.drillShowZh = !state.drillShowZh;
    if (state.drillShowZh) state.drillUsedHint = true;
    render();
  });
  document.querySelector('[data-action="drill-speak"]')?.addEventListener('click', (e) => {
    e.stopPropagation();
    const q = state.drillQueue[state.drillIdx % Math.max(1, state.drillQueue.length)];
    speakEnglish(getQuestionSpeechText(q, state.drillSelected !== null));
  });
  document.querySelector('[data-action="pause-autonext"]')?.addEventListener('click', () => {
    if (state.drillAutoNextPending) {
      cancelDrillAutoNext();
      render();
    }
  });
  document.querySelector('[data-action="drill-mark-uncertain"]')?.addEventListener('click', (e) => {
    e.stopPropagation();
    cancelDrillAutoNext();
    const q = state.drillQueue[state.drillIdx % Math.max(1, state.drillQueue.length)];
    if (!q) return;
    markQuestionUncertain(q.id, state.drillSelected !== null);
    if (state.drillSelected !== null) state.drillLastOutcome = 'manual-uncertain';
    render();
  });
  document.querySelector('[data-action="drill-confirm-mastered"]')?.addEventListener('click', (e) => {
    e.stopPropagation();
    cancelDrillAutoNext();
    const q = state.drillQueue[state.drillIdx % Math.max(1, state.drillQueue.length)];
    if (!q) return;
    markQuestionMastered(q.id);
    if (state.drillSelected !== null) state.drillLastOutcome = 'mastered';
    render();
  });
  document.querySelector('[data-action="drill-next"]')?.addEventListener('click', () => {
    advanceDrill(1);
  });
  document.querySelector('[data-action="drill-prev"]')?.addEventListener('click', () => {
    advanceDrill(-1);
  });
  document.querySelectorAll('[data-dopt]').forEach((el) => {
    el.addEventListener('click', () => answerDrill(el.dataset.dopt));
  });
  document.querySelector('[data-action="save-current-mistake"]')?.addEventListener('click', async () => {
    const q = state.drillQueue[state.drillIdx % state.drillQueue.length];
    const ok = await saveMistakeDoc(q, true);
    if (ok) {
      state.syncNotice = isCloudEnabled ? '已将该题收藏至你的云端错题本！' : '已将该题收藏至本地错题本！';
      render();
    }
  });

  // Reading controls
  document.querySelectorAll('[data-ridx]').forEach((el) => {
    el.addEventListener('click', () => {
      state.readingIdx = Number(el.dataset.ridx);
      state.readingEvidencePara = -1;
      state.readingShowZh = false;
      state.readingRevealedZh = {};
      render();
    });
  });
  document.querySelector('[data-action="toggle-reading-zh"]')?.addEventListener('click', () => {
    state.readingShowZh = !state.readingShowZh;
    if (state.readingShowZh) state.readingShowPassageMobile = true;
    render();
  });
  document.querySelector('[data-action="toggle-passage"]')?.addEventListener('click', () => {
    state.readingShowPassageMobile = !state.readingShowPassageMobile;
    render();
  });
  document.querySelector('[data-action="reset-passage"]')?.addEventListener('click', () => {
    BANK.part4[state.readingIdx].questions.forEach((q) => {
      delete state.readingAnswers[q.id];
      delete state.readingRevealedZh[q.id];
    });
    state.readingEvidencePara = -1;
    state.readingShowZh = false;
    render();
  });
  document.querySelectorAll('[data-r-zh]').forEach((el) => {
    el.addEventListener('click', () => {
      const qid = el.dataset.rZh;
      if (state.readingRevealedZh[qid]) delete state.readingRevealedZh[qid];
      else state.readingRevealedZh[qid] = true;
      render();
    });
  });
  document.querySelectorAll('[data-rspeak]').forEach((el) => {
    el.addEventListener('click', (e) => {
      e.stopPropagation();
      const passage = BANK.part4[state.readingIdx];
      const qObj = passage?.questions.find((x) => x.id === el.dataset.rspeak);
      if (qObj) speakEnglish(qObj.prompt);
    });
  });
  document.querySelectorAll('[data-hl-para]').forEach((el) => {
    el.addEventListener('click', () => {
      state.readingShowPassageMobile = true;
      state.readingEvidencePara = Number(el.dataset.hlPara);
      render();
      requestAnimationFrame(() => {
        try {
          document.querySelector('.para.hl')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
        } catch {}
      });
    });
  });
  document.querySelectorAll('[data-rqid]').forEach((el) => {
    el.addEventListener('click', async () => {
      const qid = el.dataset.rqid;
      const val = el.dataset.ropt;
      const passage = BANK.part4[state.readingIdx];
      const qObj = passage.questions.find((x) => x.id === qid);
      if (!qObj) return;
      state.readingAnswers[qid] = val;
      const ok = val === qObj.answer;
      if (ok) {
        const usedReadingHint = !!(state.readingRevealedZh[qid] || state.readingShowZh);
        if (usedReadingHint) markQuestionUncertain(qid, false);
        else markQuestionMastered(qid);
      }
      render();
      if (canPersistPersonalData()) {
        await persistProgressDelta({ p4Total: 1, p4Correct: ok ? 1 : 0 });
        if (!ok) {
          await saveMistakeDoc(
            {
              id: qid,
              part: 'p4',
              meta: `${passage.title} · ${qObj.type}`,
              prompt: qObj.prompt,
              answer: qObj.answer,
              explain: qObj.explain,
            },
            false
          );
        }
      }
    });
  });
  document.querySelectorAll('[data-rq-uncertain]').forEach((el) => {
    el.addEventListener('click', (e) => {
      e.stopPropagation();
      const qid = el.dataset.rqUncertain;
      if (state.drillUncertain[qid]) markQuestionMastered(qid);
      else markQuestionUncertain(qid, false);
      render();
    });
  });
  document.querySelectorAll('[data-save-rq]').forEach((el) => {
    el.addEventListener('click', async () => {
      const qid = el.dataset.saveRq;
      const passage = BANK.part4[state.readingIdx];
      const qObj = passage.questions.find((x) => x.id === qid);
      if (!qObj) return;
      const ok = await saveMistakeDoc(
        {
          id: qid,
          part: 'p4',
          meta: `${passage.title} · ${qObj.type}`,
          prompt: qObj.prompt,
          answer: qObj.answer,
          explain: qObj.explain,
        },
        true
      );
      if (ok) {
        state.syncNotice = isCloudEnabled ? '已将该阅读错题收藏至你的云端错题本！' : '已将该阅读错题收藏至本地错题本！';
        render();
      }
    });
  });

  // Mock controls
  document.querySelectorAll('[data-midx]').forEach((el) => {
    el.addEventListener('click', () => {
      state.mock.idx = Number(el.dataset.midx);
      render();
    });
  });
  document.querySelectorAll('[data-msec]').forEach((el) => {
    el.addEventListener('click', () => {
      state.mock.idx = Number(el.dataset.msec);
      render();
    });
  });
  document.querySelectorAll('[data-mopt]').forEach((el) => {
    el.addEventListener('click', () => {
      state.mock.answers[state.mock.idx] = el.dataset.mopt;
      render();
    });
  });
  document.querySelector('[data-action="mock-prev"]')?.addEventListener('click', () => {
    state.mock.idx = Math.max(0, state.mock.idx - 1);
    render();
  });
  document.querySelector('[data-action="mock-next"]')?.addEventListener('click', () => {
    state.mock.idx = Math.min(state.mock.questions.length - 1, state.mock.idx + 1);
    render();
  });
  document.querySelector('[data-action="mock-flag"]')?.addEventListener('click', () => {
    state.mock.flags[state.mock.idx] = !state.mock.flags[state.mock.idx];
    render();
  });
  document.querySelector('[data-action="mock-pause"]')?.addEventListener('click', () => {
    state.mock.running = !state.mock.running;
    render();
  });
  document.querySelector('[data-action="mock-new"]')?.addEventListener('click', initMockExam);
  document.querySelector('[data-action="mock-submit"]')?.addEventListener('click', () => {
    const unanswered = state.mock.questions.length - Object.keys(state.mock.answers).length;
    if (unanswered > 0 && !state.mock.confirmSubmit) {
      cancelMockSubmitConfirm();
      state.mock.confirmSubmit = true;
      render();
      mockConfirmTimer = setTimeout(() => {
        mockConfirmTimer = null;
        if (state.mock.confirmSubmit) {
          state.mock.confirmSubmit = false;
          render();
        }
      }, 3500);
      return;
    }
    submitMock();
  });
  document.querySelector('[data-action="toggle-mock-passage-zh"]')?.addEventListener('click', () => {
    state.mock.showPassageZh = !state.mock.showPassageZh;
    render();
  });
  document.querySelector('[data-action="save-mock-cloud"]')?.addEventListener('click', () => {
    if (state.mock.result) saveExamAttemptDoc(state.mock.result, state.mock.result.wrongList);
  });

  // Mistake notebook & uncertain retest controls
  document.querySelectorAll('[data-del-mistake]').forEach((el) => {
    el.addEventListener('click', () => removeMistakeDoc(el.dataset.delMistake));
  });
  document.querySelectorAll('[data-mspeak]').forEach((el) => {
    el.addEventListener('click', (e) => {
      e.stopPropagation();
      const m = state.mistakes[el.dataset.mspeak] || lookupQuestionById(el.dataset.mspeak);
      if (m) speakEnglish(getQuestionSpeechText(m, true));
    });
  });
  document.querySelectorAll('[data-uncertain-pass]').forEach((el) => {
    el.addEventListener('click', () => {
      markQuestionMastered(el.dataset.uncertainPass);
      render();
    });
  });
  document.querySelectorAll('[data-uncertain-p4]').forEach((el) => {
    el.addEventListener('click', () => {
      state.mode = 'drill';
      state.drillPart = 'p4';
      state.readingIdx = Number(el.dataset.uncertainP4) || 0;
      state.readingEvidencePara = -1;
      state.readingShowPassageMobile = true;
      render();
    });
  });
  document.querySelector('[data-action="uncertain-start"]')?.addEventListener('click', () => {
    startUncertainRetest();
  });
  document.querySelector('[data-action="md-start"]')?.addEventListener('click', () => {
    const queue = shuffle(Object.values(state.mistakes)).map((m) => ({
      ...m,
      _options: lookupOptionsForMistake(m),
    }));
    state.mistakeDrill = { active: true, mode: 'mistakes', queue, idx: 0, selected: null, showZh: false, usedHint: false };
    render();
  });
  document.querySelectorAll('[data-action="md-exit"]').forEach((el) => {
    el.addEventListener('click', () => {
      state.mistakeDrill.active = false;
      render();
    });
  });
  document.querySelector('[data-action="toggle-md-zh"]')?.addEventListener('click', () => {
    state.mistakeDrill.showZh = !state.mistakeDrill.showZh;
    if (state.mistakeDrill.showZh) state.mistakeDrill.usedHint = true;
    render();
  });
  document.querySelector('[data-action="md-speak"]')?.addEventListener('click', (e) => {
    e.stopPropagation();
    const item = state.mistakeDrill.queue[state.mistakeDrill.idx];
    if (item) speakEnglish(getQuestionSpeechText(item, state.mistakeDrill.selected !== null));
  });
  document.querySelector('[data-action="md-mark-uncertain"]')?.addEventListener('click', () => {
    const item = state.mistakeDrill.queue[state.mistakeDrill.idx];
    if (!item) return;
    markQuestionUncertain(item.questionId, false);
    render();
  });
  document.querySelectorAll('[data-mdopt]').forEach((el) => {
    el.addEventListener('click', async () => {
      const md = state.mistakeDrill;
      if (md.selected !== null) return;
      const item = md.queue[md.idx];
      md.selected = el.dataset.mdopt;
      const ok = md.selected === item.answer;
      if (md.mode === 'uncertain') {
        if (ok && !md.usedHint) {
          markQuestionMastered(item.questionId);
        } else if (!ok) {
          markQuestionUncertain(item.questionId, false);
        }
      } else if (ok) {
        if (md.usedHint) markQuestionUncertain(item.questionId, false);
        else markQuestionMastered(item.questionId);
      }
      render();
      requestAnimationFrame(() => {
        const fb = document.querySelector('.one-screen-body .feedback');
        if (fb) {
          try { fb.scrollIntoView({ behavior: 'smooth', block: 'nearest' }); } catch {}
        }
      });
      if (md.mode === 'mistakes' && ok) {
        await removeMistakeDoc(item.questionId);
      } else if (md.mode === 'uncertain' && !ok && canPersistPersonalData()) {
        await saveMistakeDoc({ id: item.questionId, ...item }, false);
      }
    });
  });
  document.querySelector('[data-action="md-next"]')?.addEventListener('click', () => {
    state.mistakeDrill.idx += 1;
    state.mistakeDrill.selected = null;
    state.mistakeDrill.showZh = false;
    state.mistakeDrill.usedHint = false;
    render();
  });

  // Memorization checklist controls
  document.querySelectorAll('[data-memo-view]').forEach((el) => {
    el.addEventListener('click', () => {
      stopMemoAutoPlay();
      state.memo.viewMode = el.dataset.memoView;
      if (state.memo.viewMode === 'card') {
        state.memo.query = '';
        buildMemoFlashQueue(false);
      } else {
        state.memo.zenMode = false;
      }
      saveMemoPrefs();
      render();
    });
  });

  document.querySelectorAll('[data-memo-sec]').forEach((el) => {
    el.addEventListener('click', () => {
      stopMemoAutoPlay();
      state.memo.secId = el.dataset.memoSec;
      state.memo.grpId = 'all';
      state.memo.query = '';
      state.memo.revealed = {};
      state.memo.fcScopeKey = '';
      saveMemoPrefs();
      render();
    });
  });

  document.querySelectorAll('[data-memo-grp]').forEach((el) => {
    el.addEventListener('click', () => {
      stopMemoAutoPlay();
      state.memo.grpId = el.dataset.memoGrp;
      state.memo.revealed = {};
      state.memo.fcScopeKey = '';
      saveMemoPrefs();
      render();
    });
  });

  document.querySelector('[data-action="memo-fc-batch"]')?.addEventListener('click', () => {
    stopMemoAutoPlay();
    state.memo.fcBatchSize = state.memo.fcBatchSize === 15 ? 0 : 15;
    saveMemoPrefs();
    buildMemoFlashQueue(false);
    render();
  });

  document.querySelector('[data-action="memo-fc-shuffle"]')?.addEventListener('click', () => {
    stopMemoAutoPlay();
    state.memo.fcShuffle = !state.memo.fcShuffle;
    saveMemoPrefs();
    buildMemoFlashQueue(false);
    render();
  });

  document.querySelector('[data-action="memo-fc-swap"]')?.addEventListener('click', () => {
    stopMemoAutoPlay();
    state.memo.fcSwap = !state.memo.fcSwap;
    state.memo.fcFlipped = false;
    saveMemoPrefs();
    render();
  });

  document.querySelector('[data-action="memo-fc-autospeak"]')?.addEventListener('click', () => {
    state.memo.fcAutoSpeak = !state.memo.fcAutoSpeak;
    saveMemoPrefs();
    render();
  });

  document.querySelector('[data-action="memo-rate"]')?.addEventListener('click', () => {
    const rates = [0.75, 0.95, 1.15];
    const idx = rates.indexOf(state.memo.speechRate);
    state.memo.speechRate = rates[(idx + 1) % rates.length];
    saveMemoPrefs();
    render();
  });

  document.querySelector('[data-action="memo-fc-autoplay"]')?.addEventListener('click', () => {
    if (state.memo.fcAutoPlay) {
      stopMemoAutoPlay();
      render();
    } else {
      startMemoAutoPlay();
    }
  });

  document.querySelector('[data-action="memo-zen"]')?.addEventListener('click', () => {
    state.memo.zenMode = !state.memo.zenMode;
    render();
  });

  document.querySelector('[data-action="memo-fc-review-all"]')?.addEventListener('click', () => {
    stopMemoAutoPlay();
    buildMemoFlashQueue(true);
    render();
  });

  const memoSearch = document.getElementById('memo-search-input');
  const memoClear = document.getElementById('memo-clear-search');
  if (memoSearch) {
    memoSearch.addEventListener('input', () => {
      state.memo.query = memoSearch.value;
      if (memoClear) memoClear.style.display = state.memo.query ? '' : 'none';
      refreshMemoListInPlace();
    });
  }
  memoClear?.addEventListener('click', () => {
    state.memo.query = '';
    render();
  });

  document.querySelector('[data-action="memo-toggle-hide"]')?.addEventListener('click', () => {
    state.memo.hideAnswer = !state.memo.hideAnswer;
    state.memo.revealed = {};
    render();
  });

  document.querySelector('[data-action="memo-peek-all"]')?.addEventListener('click', () => {
    if (Object.keys(state.memo.revealed).length) {
      state.memo.revealed = {};
    } else {
      const next = {};
      MEMO_ALL_ITEMS.forEach((it) => { next[it.id] = true; });
      state.memo.revealed = next;
    }
    render();
  });

  const memoFilterSel = document.getElementById('memo-filter-sel');
  if (memoFilterSel) {
    memoFilterSel.addEventListener('change', () => {
      state.memo.filter = memoFilterSel.value;
      render();
    });
  }

  document.querySelector('[data-action="memo-reset-sec"]')?.addEventListener('click', () => {
    stopMemoAutoPlay();
    const items = getMemoScopedItems();
    items.forEach((it) => { delete state.memo.mastered[it.id]; });
    saveMemoMastered(state.memo.mastered);
    state.memo.fcScopeKey = '';
    render();
  });

  if (state.mode === 'memo') {
    bindMemoListEvents();
  }

  // Stats & smart proficiency controls
  document.querySelector('[data-action="reset-progress"]')?.addEventListener('click', resetCloudProgress);
  document.querySelector('[data-action="refresh-proficiency"]')?.addEventListener('click', () => {
    fetchBackendProficiency(true);
  });
  document.querySelectorAll('[data-smart-act]').forEach((el) => {
    el.addEventListener('click', () => {
      try {
        const act = JSON.parse(el.dataset.smartAct);
        executeSmartAction(act);
      } catch {}
    });
  });
}

// Keyboard shortcuts for desktop users
document.addEventListener('keydown', (e) => {
  if (['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName)) return;
  const k = e.key.toLowerCase();

  if (state.mode === 'memo' && state.memo.viewMode === 'card') {
    const scope = document.getElementById('memo-list-root');
    if (!scope) return;
    if (e.code === 'Space') {
      e.preventDefault();
      handleFlashcardAction('flip');
    } else if (k === 'r') {
      scope.querySelector('[data-memo-speak]')?.click();
    } else if (k === 's') {
      scope.querySelector('[data-memo-star]')?.click();
    } else if (k === 'escape' && state.memo.zenMode) {
      state.memo.zenMode = false;
      render();
    } else if (state.memo.fcFlipped && (k === '1' || k === 'arrowleft')) {
      handleFlashcardAction('retry');
    } else if (state.memo.fcFlipped && (k === '2' || k === 'arrowright' || k === 'enter')) {
      handleFlashcardAction('known');
    }
    return;
  }

  if (state.mode !== 'drill' || state.drillPart === 'p4') return;
  const idxMap = { '1': 0, '2': 1, '3': 2, '4': 3, a: 0, b: 1, c: 2, d: 3 };
  if (k === 'h' && state.drillSelected === null) {
    state.drillShowZh = !state.drillShowZh;
    if (state.drillShowZh) state.drillUsedHint = true;
    render();
  } else if (k === 'r') {
    const q = state.drillQueue[state.drillIdx % Math.max(1, state.drillQueue.length)];
    speakEnglish(getQuestionSpeechText(q, state.drillSelected !== null));
  } else if (k === 'u' && state.drillSelected !== null) {
    document.querySelector('[data-action="drill-mark-uncertain"]')?.click();
  } else if (k in idxMap && state.drillSelected === null) {
    document.querySelector(`[data-didx="${idxMap[k]}"]`)?.click();
  } else if ((k === 'enter' || k === 'arrowright') && state.drillSelected !== null) {
    document.querySelector('[data-action="drill-next"]')?.click();
  }
});

function syncThemeColorMeta() {
  const meta = document.getElementById('theme-color-meta');
  if (!meta) return;
  const sysDark = window.matchMedia?.('(prefers-color-scheme: dark)')?.matches;
  const isDark = state.theme === 'dark' || (state.theme === null && sysDark);
  meta.setAttribute('content', isDark ? '#0b1120' : '#f4f6fa');
}

async function triggerPwaInstall() {
  if (deferredInstallPrompt) {
    try {
      deferredInstallPrompt.prompt();
      const choice = await deferredInstallPrompt.userChoice;
      if (choice?.outcome === 'accepted') {
        deferredInstallPrompt = null;
        state.pwa.canNativeInstall = false;
      }
      render();
    } catch {
      state.pwa.showGuide = true;
      render();
    }
    return;
  }
  state.pwa.showGuide = !state.pwa.showGuide;
  render();
}

function applyPwaUpdate() {
  if (waitingSwWorker) {
    waitingSwWorker.postMessage({ type: 'SKIP_WAITING' });
  } else {
    window.location.reload();
  }
}

function initPwa() {
  syncThemeColorMeta();
  window.matchMedia?.('(prefers-color-scheme: dark)')?.addEventListener?.('change', syncThemeColorMeta);
  window.matchMedia?.('(display-mode: standalone)')?.addEventListener?.('change', (e) => {
    state.pwa.isStandalone = e.matches || window.navigator.standalone === true;
    if (state.pwa.isStandalone) state.pwa.showGuide = false;
    render();
  });

  window.addEventListener('online', () => {
    state.pwa.online = true;
    render();
  });
  window.addEventListener('offline', () => {
    state.pwa.online = false;
    render();
  });

  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferredInstallPrompt = e;
    state.pwa.canNativeInstall = true;
    render();
  });

  window.addEventListener('appinstalled', () => {
    deferredInstallPrompt = null;
    state.pwa.canNativeInstall = false;
    state.pwa.isStandalone = true;
    state.pwa.showGuide = false;
    state.syncNotice = '✓ 已安装到桌面！下次直接点主屏幕图标即可全屏、离线刷题。';
    render();
  });

  if (
    'serviceWorker' in navigator &&
    !import.meta.env?.DEV &&
    (window.location.protocol === 'https:' || window.location.hostname === 'localhost')
  ) {
    let reloadingForUpdate = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (reloadingForUpdate) return;
      reloadingForUpdate = true;
      window.location.reload();
    });

    window.addEventListener('load', () => {
      navigator.serviceWorker
        .register('/sw.js', { scope: '/' })
        .then((reg) => {
          const watchWaiting = (worker) => {
            if (!worker) return;
            waitingSwWorker = worker;
            state.pwa.updateReady = true;
            render();
          };
          if (reg.waiting && navigator.serviceWorker.controller) {
            watchWaiting(reg.waiting);
          }
          reg.addEventListener('updatefound', () => {
            const installing = reg.installing;
            if (!installing) return;
            installing.addEventListener('statechange', () => {
              if (installing.state === 'installed' && navigator.serviceWorker.controller) {
                watchWaiting(installing);
              }
            });
          });
          document.addEventListener('visibilitychange', () => {
            if (!document.hidden) reg.update().catch(() => {});
          });
        })
        .catch(() => {
          // Non-fatal; app works normally without SW
        });
    });
  }
}

// Init
initPwa();
rebuildDrillQueue();
if (state.mode === 'mock') {
  initMockExam();
} else {
  render();
}
