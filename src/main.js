import './styles.css';
import BANK from './data/objective_bank.json';
import MEMO from './data/memorization_list.json';
import { analyzeProficiency, buildBankIndex } from '../lib/proficiency.js';
import {
  buildPart5PivotCloze,
  lintParaphrase,
  pairPart6WithPassages,
  buildPart6TemplateCloze,
  lintSummary,
} from './modules/subjective_workbench.js';
import {
  encodeSrsSyncCsv,
  decodeSrsSyncCsv,
  mergeSrsStates,
  recordSrsOutcome,
  isSrsItemDue,
  getDueSrsIds,
  selectP1Distractors,
  getTwinBaseKey,
  buildStratifiedMockQuestions,
  computeCountdownPlan,
  buildMicroSprintQueue,
} from './modules/srs_sprint.js';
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
const P4_COUNT = BANK.part4.reduce((acc, p) => acc + p.questions.length, 0);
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
const MEMO_STUDY_ITEMS = MEMO_ALL_ITEMS.filter((it) => it._secId !== 'order' && it._grpId !== 'g_order');
const MEMO_BY_ID = Object.fromEntries(MEMO_ALL_ITEMS.map((it) => [it.id, it]));
const MEMO_TOTAL = MEMO_STUDY_ITEMS.length;
const BANK_CATALOG = buildBankIndex(BANK, MEMO);
const MIRRORED_MEMO_ID_SET = new Set(
  Object.values(BANK_CATALOG.drillToMemo || {}).flat().filter(Boolean)
);
const NON_MIRRORED_MEMO_ITEMS = MEMO_STUDY_ITEMS.filter((it) => !MIRRORED_MEMO_ID_SET.has(it.id));

const PART5_SENTENCES =
  MEMO.sections
    .find((s) => s.id === 'part5')
    ?.groups.find((g) => g.id === 'g_p5_sent' || g.id === 'g_p5_ex')
    ?.items ||
  MEMO.sections
    .find((s) => s.id === 'part5')
    ?.groups.flatMap((g) => g.items)
    .filter((it) => /^m_p5_q/i.test(it.id)) ||
  [];
const PART6_PAIRED = pairPart6WithPassages(MEMO.sections, BANK.part4);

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
  drillSrs: 'eap_drill_srs_v1',
  drillPrefs: 'eap_drill_prefs_v1',
  drillSession: 'eap_drill_session_v1',
  subjActive: 'eap_subj_active_v1',
  dailyAll: 'eap_daily_all_v1',
  localMistakes: 'eap_local_mistakes_v1',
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

function writeLocalJson(key, val) {
  try {
    window.localStorage.setItem(key, JSON.stringify(val));
  } catch {
    // Ignore storage quota or private-mode errors
  }
}

function canPersistPersonalData() {
  return !isCloudEnabled || !!auth?.currentUser;
}

function todayKey() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function loadMemoMastered() {
  return readLocalJson(LS_KEYS.memoMastered, {});
}

function saveMemoMastered(map, sync = true) {
  writeLocalJson(LS_KEYS.memoMastered, map);
  if (sync) scheduleUserSync(true);
}

function loadMemoStarred() {
  return readLocalJson(LS_KEYS.memoStarred, {});
}

function saveMemoStarred(map, sync = true) {
  writeLocalJson(LS_KEYS.memoStarred, map);
  if (sync) scheduleUserSync(true);
}

function loadDrillMastered() {
  return readLocalJson(LS_KEYS.drillMastered, {});
}

function saveDrillMastered(map, sync = true) {
  writeLocalJson(LS_KEYS.drillMastered, map);
  if (sync) scheduleUserSync(true);
}

function loadDrillUncertain() {
  return readLocalJson(LS_KEYS.drillUncertain, {});
}

function saveDrillUncertain(map, sync = true) {
  writeLocalJson(LS_KEYS.drillUncertain, map);
  if (sync) scheduleUserSync(true);
}

function loadDrillSrsMeta() {
  const raw = readLocalJson(LS_KEYS.drillSrs, {});
  return raw && typeof raw === 'object' ? raw : {};
}

function saveDrillSrsMeta(map, sync = true) {
  writeLocalJson(LS_KEYS.drillSrs, map);
  if (sync) scheduleUserSync(true);
}

function loadSubjActive() {
  const raw = readLocalJson(LS_KEYS.subjActive, null);
  return {
    p5: raw?.p5 && typeof raw.p5 === 'object' ? raw.p5 : {},
    p6: raw?.p6 && typeof raw.p6 === 'object' ? raw.p6 : {},
  };
}

function saveSubjActive(obj, sync = true) {
  writeLocalJson(LS_KEYS.subjActive, {
    p5: obj?.p5 || {},
    p6: obj?.p6 || {},
  });
  if (sync) scheduleUserSync(true);
}

function loadLocalMistakes() {
  const raw = readLocalJson(LS_KEYS.localMistakes, {});
  return raw && typeof raw === 'object' ? raw : {};
}

function saveLocalMistakes(map) {
  writeLocalJson(LS_KEYS.localMistakes, map || {});
}

function loadDailyAll() {
  const saved = readLocalJson(LS_KEYS.dailyAll, null);
  const memoSaved = readLocalJson(LS_KEYS.memoDaily, null);
  const t = todayKey();
  const base = saved && saved.date === t && typeof saved.count === 'number' ? saved.count : 0;
  const memoBase = memoSaved && memoSaved.date === t && typeof memoSaved.count === 'number' ? memoSaved.count : 0;
  return { date: t, count: Math.max(base, memoBase) };
}

function bumpDailyAll(delta = 1) {
  const t = todayKey();
  if (!state.dailyAll || state.dailyAll.date !== t) {
    state.dailyAll = { date: t, count: 0 };
  }
  state.dailyAll.count = Math.max(0, state.dailyAll.count + delta);
  writeLocalJson(LS_KEYS.dailyAll, state.dailyAll);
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
  if (delta > 0) bumpDailyAll(delta);
}

function loadMemoPrefs() {
  const raw = readLocalJson(LS_KEYS.memoPrefs, {});
  const validSec = raw.secId === '__starred__' || MEMO.sections.some((s) => s.id === raw.secId);
  const validView = ['list', 'card', 'workbench'].includes(raw.viewMode) ? raw.viewMode : 'list';
  return {
    secId: validSec ? raw.secId : MEMO.sections[0]?.id || '',
    grpId: typeof raw.grpId === 'string' ? raw.grpId : 'all',
    viewMode: validView,
    fcShuffle: !!raw.fcShuffle,
    fcAutoSpeak: !!raw.fcAutoSpeak,
    fcBatchSize: raw.fcBatchSize === 0 ? 0 : 15,
    fcSwap: !!raw.fcSwap,
    speechRate: [0.75, 0.95, 1.15].includes(raw.speechRate) ? raw.speechRate : 0.95,
    zenMode: !!raw.zenMode,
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
    zenMode: !!m.zenMode,
  });
}

function lookupMemoCard(id) {
  if (!id) return null;
  if (MEMO_BY_ID[id]) return MEMO_BY_ID[id];
  const q = lookupQuestionById(id);
  if (!q) return null;
  return {
    id,
    tag: q.meta || q.part.toUpperCase(),
    front: q.prompt || '',
    back: q.answer || '',
    note: q.explain || '',
    _secId: '__starred__',
    _secLabel: '刷题星标',
    _grpId: 'g_starred',
    _grpTitle: '重点星标',
  };
}

function getStarredMemoItems() {
  const st = state.memo.starred || {};
  const list = [];
  const seen = new Set();
  for (const it of MEMO_ALL_ITEMS) {
    if (st[it.id]) {
      list.push(it);
      seen.add(it.id);
    }
  }
  for (const id of Object.keys(st)) {
    if (!st[id] || seen.has(id)) continue;
    const synth = lookupMemoCard(id);
    if (synth) {
      list.push(synth);
      seen.add(id);
    }
  }
  return list;
}

function memoStarredCount() {
  return getStarredMemoItems().length;
}

function memoMasteredCount(secId = null, grpId = null) {
  const m = state.memo.mastered;
  if (!secId) return MEMO_STUDY_ITEMS.reduce((acc, it) => acc + (m[it.id] ? 1 : 0), 0);
  if (secId === '__starred__') {
    return getStarredMemoItems().reduce((acc, it) => acc + (m[it.id] ? 1 : 0), 0);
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

function extractRawEnglishChunk(str) {
  if (!str) return '';
  const stripped = String(str)
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/（[^）]*）/g, ' ')
    .replace(/\([^)]*[\u4e00-\u9fff][^)]*\)/g, ' ')
    .replace(/\+\s*(?:n|v|adj|adv|sb|sth)\b\.?/gi, ' ')
    .replace(/\//g, ', ');
  const parts = stripped.match(/[A-Za-z][A-Za-z0-9'’\-.,;:!? ]*/g);
  if (!parts) return '';
  const joined = parts
    .join(', ')
    .replace(/\s+/g, ' ')
    .replace(/\s*,\s*/g, ', ')
    .replace(/^[,\s.]+|[,\s.]+$/g, '')
    .trim();
  return /[A-Za-z]{2,}/.test(joined) ? joined : '';
}

function cleanEnglishSpeechChunk(raw) {
  if (!raw) return '';
  const str = String(raw);
  // Guard against speaking forbidden collocations ("❌ 严禁错搭：...") or odd-word traps as valid English
  if (str.includes('❌') || str.includes('严禁错搭') || str.includes('必须踢掉')) {
    const markerIdx = str.indexOf('❌') >= 0
      ? str.indexOf('❌')
      : str.indexOf('严禁错搭') >= 0
      ? str.indexOf('严禁错搭')
      : str.indexOf('必须踢掉');
    const safeBefore = extractRawEnglishChunk(str.slice(0, markerIdx).replace(/\|/g, ' '));
    const afterText = str.slice(markerIdx);
    const badChunk = extractRawEnglishChunk(afterText);
    if (str.includes('严禁错搭')) {
      if (safeBefore && badChunk) return `${safeBefore}. Do not say ${badChunk}.`;
      if (safeBefore) return safeBefore;
      return badChunk ? `Do not say ${badChunk}.` : '';
    }
    if (str.includes('必须踢掉')) {
      if (safeBefore && badChunk) return `${safeBefore}. Odd word out: ${badChunk}.`;
      return badChunk ? `Odd word out: ${badChunk}.` : safeBefore;
    }
    if (safeBefore) return safeBefore;
    return badChunk ? `Do not use ${badChunk}.` : '';
  }
  return extractRawEnglishChunk(str);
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
let memoWakeLock = null;
let drillAutoNextTimer = null;
let sprintAutoNextTimer = null;
let mockConfirmTimer = null;
let confirmGuardTimer = null;
let fcUndoTimer = null;
let wbP6TimerId = null;

async function acquireMemoWakeLock() {
  if (typeof navigator === 'undefined' || !navigator.wakeLock?.request) return;
  try {
    if (memoWakeLock) return;
    memoWakeLock = await navigator.wakeLock.request('screen');
    memoWakeLock.addEventListener?.('release', () => {
      memoWakeLock = null;
    });
  } catch {
    memoWakeLock = null;
  }
}

function releaseMemoWakeLock() {
  if (!memoWakeLock) return;
  try {
    memoWakeLock.release?.();
  } catch {}
  memoWakeLock = null;
}

if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && state?.memo?.fcAutoPlay) {
      acquireMemoWakeLock();
    }
  });
}

function cancelDrillAutoNext() {
  if (drillAutoNextTimer) {
    clearTimeout(drillAutoNextTimer);
    drillAutoNextTimer = null;
  }
  if (sprintAutoNextTimer) {
    clearTimeout(sprintAutoNextTimer);
    sprintAutoNextTimer = null;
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

function clearConfirmGuard() {
  if (confirmGuardTimer) {
    clearTimeout(confirmGuardTimer);
    confirmGuardTimer = null;
  }
  if (state) state.confirmGuardKey = '';
}

function armOrConfirmGuard(key) {
  if (state.confirmGuardKey === key) {
    clearConfirmGuard();
    return true;
  }
  clearConfirmGuard();
  state.confirmGuardKey = key;
  render();
  confirmGuardTimer = setTimeout(() => {
    confirmGuardTimer = null;
    if (state.confirmGuardKey === key) {
      state.confirmGuardKey = '';
      render();
    }
  }, 3500);
  return false;
}

function stopWbP6Timer() {
  if (wbP6TimerId) {
    clearInterval(wbP6TimerId);
    wbP6TimerId = null;
  }
  if (state?.memo) state.memo.wbP6TimerRunning = false;
}

function stopMemoAutoPlay() {
  memoAutoPlayRunId += 1;
  if (memoAutoPlayTimer) {
    clearTimeout(memoAutoPlayTimer);
    memoAutoPlayTimer = null;
  }
  releaseMemoWakeLock();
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
    if (['drill', 'mock', 'memo', 'mistakes', 'stats', 'sprint'].includes(m)) return m;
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
  confirmGuardKey: '',

  pwa: {
    isStandalone: INIT_PWA_ENV.isStandalone,
    isAppleMobile: INIT_PWA_ENV.isAppleMobile,
    isIOSChrome: INIT_PWA_ENV.isIOSChrome,
    online: INIT_PWA_ENV.online,
    canNativeInstall: false,
    showGuide: false,
    updateReady: false,
  },

  mode: getInitialMode(), // 'drill' | 'mock' | 'memo' | 'mistakes' | 'stats' | 'sprint'

  // Cloud-synced user records (or localStorage fallback when Firebase config is absent)
  progress: isCloudEnabled ? emptyProgress() : readLocalJson(LS_KEYS.progress, emptyProgress()),
  mistakes: isCloudEnabled ? {} : readLocalJson(LS_KEYS.mistakes, {}),
  localMistakes: loadLocalMistakes(), // offline / guest fallback mistakes
  stubbornPassOnce: {}, // questionId -> true (1st cold pass for wrongCount >= 2)
  examAttempts: isCloudEnabled ? [] : readLocalJson(LS_KEYS.attempts, []),

  // Unified daily counter & subjective active mastery
  dailyAll: loadDailyAll(),
  subjActive: loadSubjActive(), // { p5: { [id]: true }, p6: { [id]: true } }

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
  drillMastered: loadDrillMastered(),
  drillUncertain: loadDrillUncertain(),
  drillSrsMeta: loadDrillSrsMeta(),
  drillQuestionShownAt: Date.now(),
  drillLastResponseMs: 0,
  drillLastOutcome: null, // 'mastered' | 'graduated' | 'requeue-pass' | 'hesitant' | 'hint-uncertain' | 'manual-uncertain' | 'wrong' | null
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
  readingOptionOrder: {}, // qid -> shuffled string[]
  readingUsedLocator: {}, // qid -> true if locator clicked pre-answer
  readingFocusQi: 0,

  // 70-point timed mock exam state
  mock: {
    questions: [],
    secOffsets: { p1: 0, p2: 15, p3: 25, p4: 40 },
    maxScores: { p1: 15, p2: 10, p3: 15, p4: 30, total: 70 },
    weakWeighted: false,
    answers: {},
    flags: {},
    idx: 0,
    submitted: false,
    confirmSubmit: false,
    savedToCloud: false,
    showPassage: true,
    highlightPara: -1,
    showPassageZh: false,
    secsLeft: 65 * 60,
    running: false,
    timerId: null,
    result: null,
  },

  // Mistake notebook, uncertain & SRS due retest drill state
  mistakeDrill: {
    active: false,
    mode: 'mistakes', // 'mistakes' | 'uncertain' | 'srs-due'
    queue: [],
    idx: 0,
    selected: null,
    showZh: false,
    usedHint: false,
    showPassage: true,
    lastStatus: '',
  },
  mistakesCompactMode: false,
  mistakesOpenRows: {},
  mistakesShowAllUncertain: false,

  // 5-min 15-Q Weak-Mix Micro-Sprint state
  sprint: {
    queue: [],
    idx: 0,
    selected: null,
    showZh: false,
    showHint: false,
    usedHint: false,
    startedAt: 0,
    questionShownAt: 0,
    correctCount: 0,
    wrongCount: 0,
    finished: false,
    lastOutcome: null,
  },

  // Memorization checklist & Subjective Active Workbench state
  memo: {
    secId: INIT_MEMO_PREFS.secId,
    grpId: INIT_MEMO_PREFS.grpId,
    viewMode: INIT_MEMO_PREFS.viewMode, // 'list' | 'card' | 'workbench'
    query: '',
    filter: 'all', // 'all' | 'unmastered' | 'mastered'
    hideAnswer: false,
    revealed: {},
    mastered: loadMemoMastered(),
    starred: loadMemoStarred(),
    daily: loadMemoDaily(),
    fcQueue: [],
    fcFlipped: false,
    fcShuffle: INIT_MEMO_PREFS.fcShuffle,
    fcAutoSpeak: INIT_MEMO_PREFS.fcAutoSpeak,
    fcBatchSize: INIT_MEMO_PREFS.fcBatchSize, // 15 or 0 (all)
    fcSwap: INIT_MEMO_PREFS.fcSwap,
    fcAutoPlay: false,
    speechRate: INIT_MEMO_PREFS.speechRate,
    zenMode: INIT_MEMO_PREFS.zenMode,
    fcSessionDone: 0,
    fcScopeKey: '',
    fcLastUndo: null, // { queueSnapshot, itemId, prevMastered, prevSessionDone, prevDailyCount, actionLabel }
    // Subjective Workbench sub-state
    wbTab: INIT_MEMO_PREFS.secId === 'part6' ? 'p6' : 'p5', // 'p5' | 'p6'
    wbP5Mode: 'cloze', // 'cloze' | 'rewrite'
    wbP5Idx: 0,
    wbP5Blanks: {}, // blankIdx -> { chosen, ok }
    wbP5ActiveBlank: 0,
    wbP5ShowSwapHints: false,
    wbP5Drafts: {}, // itemId -> string
    wbP5ShowModel: {}, // itemId -> boolean
    wbP6SubMode: 'tpl', // 'tpl' | 'essay'
    wbP6TplIdx: 0,
    wbP6TplLevel: 1, // 1 | 2 | 3
    wbP6TplRevealed: {}, // blankIdx -> true
    wbP6EssayIdx: 0,
    wbP6ShowPassageZh: false,
    wbP6ShowVerbs: false,
    wbP6Drafts: {}, // essayId -> string
    wbP6ShowModel: {}, // essayId -> boolean
    wbP6TimerSecs: 15 * 60,
    wbP6TimerRunning: false,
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
const P5_ID_SET = new Set(BANK_CATALOG.memoSections?.part5?.ids || []);
const P6_ID_SET = new Set(BANK_CATALOG.memoSections?.part6?.ids || []);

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

function encodeMemoSyncCsv(memoMastered, subjActive, maxBytes = 16000) {
  const merged = {};
  Object.keys(memoMastered || {}).forEach((k) => {
    if (memoMastered[k] && VALID_ID_RE.test(k) && !k.startsWith('a-')) merged[k] = true;
  });
  Object.keys(subjActive?.p5 || {}).forEach((k) => {
    if (subjActive.p5[k] && VALID_ID_RE.test(k) && !k.startsWith('a-')) merged[`a-${k}`] = true;
  });
  Object.keys(subjActive?.p6 || {}).forEach((k) => {
    if (subjActive.p6[k] && VALID_ID_RE.test(k) && !k.startsWith('a-')) merged[`a-${k}`] = true;
  });
  return mapToCsv(merged, maxBytes);
}

function decodeMemoSyncCsv(csv) {
  const mastered = {};
  const p5Active = {};
  const p6Active = {};
  if (!csv || typeof csv !== 'string') return { mastered, subjActive: { p5: p5Active, p6: p6Active } };
  csv.split(',').forEach((raw) => {
    const token = raw.trim();
    if (!token || !VALID_ID_RE.test(token)) return;
    if (token.startsWith('a-')) {
      const id = token.slice(2);
      if (!id || !VALID_ID_RE.test(id)) return;
      if (P5_ID_SET.has(id) || id.startsWith('m_p5')) p5Active[id] = true;
      else if (P6_ID_SET.has(id) || id.startsWith('m_p6')) p6Active[id] = true;
    } else {
      mastered[token] = true;
    }
  });
  return { mastered, subjActive: { p5: p5Active, p6: p6Active } };
}

function buildUserSyncPayload(uid) {
  const t = todayKey();
  const daily = state.memo.daily?.date === t ? state.memo.daily : { date: t, count: 0 };
  const validPart = ['p1', 'p2', 'p3', 'p4'].includes(state.drillPart) ? state.drillPart : 'p1';
  const safeFilter = String(state.drillFilter || 'all').slice(0, 48) || 'all';
  return {
    ownerId: uid,
    drillMasteredCsv: encodeSrsSyncCsv(state.drillMastered, state.drillUncertain, state.drillSrsMeta, 8000),
    drillPart: validPart,
    drillFilter: safeFilter,
    drillStreak: Math.max(0, Math.min(10000, Math.trunc(Number(state.drillStreak) || 0))),
    drillIdx: Math.max(0, Math.min(10000, Math.trunc(Number(state.drillIdx) || 0))),
    memoMasteredCsv: encodeMemoSyncCsv(state.memo.mastered, state.subjActive, 16000),
    memoStarredCsv: mapToCsv(state.memo.starred, 16000),
    memoDailyDate: t,
    memoDailyCount: Math.max(0, Math.min(5000, Math.trunc(Number(daily.count) || 0))),
    updatedAt: serverTimestamp(),
  };
}

async function persistUserSyncNow() {
  if (!isCloudEnabled || !db || !auth?.currentUser) return;
  const user = auth.currentUser;
  if (userSyncWriteTimer) {
    clearTimeout(userSyncWriteTimer);
    userSyncWriteTimer = null;
  }
  const uid = user.uid;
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

// ===================== VISUAL SCANNERS & QUESTION HELPERS =====================
function highlightNegationHtml(escapedText) {
  return String(escapedText || '')
    .replace(/\bNOT\b/g, '<span class="neg-hl">NOT</span>')
    .replace(/「不是」/g, '<span class="neg-hl">「不是」</span>');
}

function formatPromptHtml(q, done = false, selectedOpt = null) {
  if (!q) return '';
  if (q.part === 'p2') {
    return `找出 <span class="neg-hl">NOT</span> / <span class="neg-hl">「不是」</span> 其余 3 词同义词的异类：`;
  }
  if (q.part === 'p3') {
    const raw = esc(q.prompt);
    return highlightNegationHtml(
      raw.replace(/_{2,}/g, () => {
        if (!done) return '<span class="blank-pill">______</span>';
        if (selectedOpt && selectedOpt !== q.answer) {
          return `<span class="blank-pill wrong-fill">${esc(selectedOpt)}</span> <span class="blank-pill filled">${esc(q.answer)}</span>`;
        }
        return `<span class="blank-pill filled">${esc(q.answer)}</span>`;
      })
    );
  }
  return highlightNegationHtml(esc(q.prompt));
}

function renderCrossPartStrip(qid) {
  const cp = BANK_CATALOG.crossPart?.[qid];
  if (!cp || !Array.isArray(cp.links) || !cp.links.length) return '';
  return `<div class="cross-part-strip">
    <span>🔗 一词多考${cp.score >= 3 ? ` (${cp.score} 卷高频)` : ''}：</span>
    ${cp.links
      .map(
        (lk) =>
          `<span class="cross-part-chip" title="${esc(lk.text)}">${esc(lk.label)} · ${esc(
            lk.text.length > 34 ? `${lk.text.slice(0, 32)}…` : lk.text
          )}</span>`
      )
      .join('')}
  </div>`;
}

function renderSrsBadge(qid) {
  if (!qid) return '';
  const meta = state.drillSrsMeta?.[qid];
  const isMastered = !!state.drillMastered?.[qid];
  const isUncertain = !!state.drillUncertain?.[qid] && !isMastered;
  if (isUncertain) {
    return '<span class="srs-pill box-0" title="Box 0：需裸考复测晋级">Box 0 · 待巩固</span>';
  }
  if (!isMastered) return '';
  const box = meta && Number.isFinite(Number(meta.box)) ? Number(meta.box) : 3;
  const due = isSrsItemDue(qid, state.drillSrsMeta);
  if (box <= 1) {
    return `<span class="srs-pill box-1" title="Box 1：12h 后到期巩固">${due ? '⏰ ' : ''}Box 1</span>`;
  }
  if (box === 2) {
    return `<span class="srs-pill box-2" title="Box 2：48h 考前复查">${due ? '⏰ ' : ''}Box 2</span>`;
  }
  return '<span class="srs-pill box-3" title="Box 3：考场稳固锁定">Box 3 · 稳固</span>';
}

function getStarKeysForQuestion(qid) {
  const mids = BANK_CATALOG.drillToMemo?.[qid];
  if (Array.isArray(mids) && mids.length) return mids;
  return qid ? [qid] : [];
}

function isQuestionStarred(qid) {
  const keys = getStarKeysForQuestion(qid);
  return keys.some((k) => !!state.memo.starred?.[k]);
}

function toggleQuestionStar(qid) {
  const keys = getStarKeysForQuestion(qid);
  if (!keys.length) return false;
  const next = !isQuestionStarred(qid);
  for (const k of keys) {
    if (next) state.memo.starred[k] = true;
    else delete state.memo.starred[k];
  }
  saveMemoStarred(state.memo.starred, true);
  return next;
}

function autoCreditMemoForDrill(qid, persistNow = true) {
  const mids = BANK_CATALOG.drillToMemo?.[qid];
  if (!Array.isArray(mids) || !mids.length) return 0;
  let added = 0;
  for (const mid of mids) {
    if (mid && !state.memo.mastered[mid]) {
      state.memo.mastered[mid] = true;
      added += 1;
    }
  }
  if (added > 0 && persistNow) {
    saveMemoMastered(state.memo.mastered, true);
  }
  return added;
}

function getCountdownPlan() {
  const objMastered = Object.keys(state.drillMastered || {}).filter((k) => state.drillMastered[k]).length;
  const uniqueMemoMastered = NON_MIRRORED_MEMO_ITEMS.reduce(
    (acc, it) => acc + (state.memo.mastered[it.id] ? 1 : 0),
    0
  );
  const dueCount = getDueSrsIds(state.drillMastered, state.drillSrsMeta).length;
  const uncertainCount = Object.keys(state.drillUncertain || {}).filter(
    (k) => state.drillUncertain[k] && !state.drillMastered[k]
  ).length;
  const t = todayKey();
  const todayDone = state.dailyAll?.date === t ? Number(state.dailyAll.count || 0) : 0;
  return computeCountdownPlan({
    examDateStr: '2027-01-04',
    objTotal: TOTAL_COUNT,
    objMastered,
    memoTotal: NON_MIRRORED_MEMO_ITEMS.length,
    memoMastered: uniqueMemoMastered,
    dueCount,
    uncertainCount,
    todayDone,
  });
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
  const dists = selectP1Distractors(item, BANK.part1, BANK_CATALOG.p1Meta, shuffle, 3);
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
    syns: Array.isArray(item.syns) ? item.syns : [],
    answer: item.answer,
    explain: item.explain,
  };
}

function makeP3(item) {
  const twinTag = /#\d+a$/.test(item.source) ? ' · 同句空1' : /#\d+b$/.test(item.source) ? ' · 同句空2' : '';
  return {
    id: item.id,
    part: 'p3',
    source: item.source || '',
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

function findPart4ByQuestionId(qid) {
  for (let pi = 0; pi < BANK.part4.length; pi++) {
    const p = BANK.part4[pi];
    const qi = p.questions.findIndex((x) => x.id === qid);
    if (qi >= 0) {
      return { passage: p, passageIdx: pi, q: p.questions[qi], qi };
    }
  }
  return null;
}

function getReadingShuffledOptions(q) {
  if (!q || !Array.isArray(q.options)) return [];
  const cached = state.readingOptionOrder[q.id];
  if (Array.isArray(cached) && cached.length === q.options.length) {
    return cached;
  }
  const ordered = shuffle(q.options);
  state.readingOptionOrder[q.id] = ordered;
  return ordered;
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
    const hit = findPart4ByQuestionId(m.questionId);
    if (hit) return shuffle(hit.q.options);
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
  const hit = findPart4ByQuestionId(qid);
  if (hit) {
    const { passageIdx, q } = hit;
    return {
      questionId: qid,
      id: qid,
      part: 'p4',
      passageIdx,
      evidence_para: q.evidence_para,
      meta: `Part IV · Passage ${passageIdx + 1} (${q.type})`,
      prompt: q.prompt,
      promptZh: q.promptZh || '',
      answer: q.answer,
      explain: q.explain,
      _options: shuffle(q.options),
    };
  }
  return null;
}

// ===================== CLOUD SYNC & AUTH =====================
function getActiveMistakesMap() {
  const merged = {};
  for (const [qid, m] of Object.entries(state.localMistakes || {})) {
    if (m && qid) merged[qid] = m;
  }
  for (const [qid, m] of Object.entries(state.mistakes || {})) {
    if (m && qid) merged[qid] = m;
  }
  return merged;
}

function recordLocalMistake(q) {
  if (!q || !isCloudEnabled) return;
  const safeQid = String(q.id || q.questionId || '').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 48);
  if (!safeQid) return;
  const prev = state.localMistakes[safeQid] || state.mistakes[safeQid];
  const prevCount = Number(prev?.wrongCount || 0);
  state.localMistakes[safeQid] = {
    questionId: safeQid,
    part: q.part || 'p1',
    meta: String(q.meta || '').slice(0, 160),
    prompt: String(q.prompt || '').slice(0, 800),
    answer: String(q.answer || '').slice(0, 240),
    explain: String(q.explain || '').slice(0, 800),
    wrongCount: Math.min(999, prevCount + 1),
    updatedAtMs: Date.now(),
    _localOnly: !auth?.currentUser,
  };
  delete state.stubbornPassOnce[safeQid];
  saveLocalMistakes(state.localMistakes);
}

function removeLocalMistake(questionId) {
  if (!questionId) return;
  let changed = false;
  if (state.localMistakes[questionId]) {
    delete state.localMistakes[questionId];
    changed = true;
  }
  delete state.stubbornPassOnce[questionId];
  if (changed) saveLocalMistakes(state.localMistakes);
}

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

  // Guard against merging two different Google accounts on the same shared browser
  const prevUid = readLocalJson(LAST_UID_KEY, null);
  if (prevUid && prevUid !== uid) {
    state.drillMastered = {};
    state.drillUncertain = {};
    state.drillSrsMeta = {};
    state.drillStreak = 0;
    state.subjActive = { p5: {}, p6: {} };
    state.localMistakes = {};
    state.stubbornPassOnce = {};
    state.dailyAll = { date: todayKey(), count: 0 };
    state.memo.mastered = {};
    state.memo.starred = {};
    state.memo.daily = { date: todayKey(), count: 0 };
    saveDrillMastered({}, false);
    saveDrillUncertain({}, false);
    saveDrillSrsMeta({}, false);
    saveSubjActive(state.subjActive, false);
    saveLocalMistakes({});
    saveMemoMastered({}, false);
    saveMemoStarred({}, false);
    writeLocalJson(LS_KEYS.memoDaily, state.memo.daily);
    writeLocalJson(LS_KEYS.dailyAll, state.dailyAll);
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
      } catch (e) {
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
      // Clear local duplicate copies already mirrored in Firestore
      let localDirty = false;
      for (const qid of Object.keys(next)) {
        if (state.localMistakes[qid]) {
          delete state.localMistakes[qid];
          localDirty = true;
        }
      }
      if (localDirty) saveLocalMistakes(state.localMistakes);
      render();
    },
    (err) => {
      try {
        handleFirestoreError(err, OperationType.LIST, 'mistakes');
      } catch (e) {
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
      } catch (e) {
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
      const cloudSrsState = decodeSrsSyncCsv(d.drillMasteredCsv);
      const { mastered: cloudMemo, subjActive: cloudSubj } = decodeMemoSyncCsv(d.memoMasteredCsv);
      const cloudStar = csvToMap(d.memoStarredCsv);
      const t = todayKey();
      const cloudDailyCount = d.memoDailyDate === t ? Number(d.memoDailyCount || 0) : 0;

      if (!userSyncHydrated) {
        // First hydration after sign-in: union-merge local & cloud so existing mobile progress is never lost
        const localDrillCount = Object.keys(state.drillMastered).length;
        const mergedSrs = mergeSrsStates(cloudSrsState, {
          mastered: state.drillMastered,
          uncertain: state.drillUncertain,
          srsMeta: state.drillSrsMeta,
        });
        const mergedMemo = { ...cloudMemo, ...state.memo.mastered };
        const mergedSubj = {
          p5: { ...cloudSubj.p5, ...state.subjActive.p5 },
          p6: { ...cloudSubj.p6, ...state.subjActive.p6 },
        };
        const mergedStar = { ...cloudStar, ...state.memo.starred };
        const localDailyCount = state.memo.daily?.date === t ? Number(state.memo.daily.count || 0) : 0;
        const mergedDailyCount = Math.max(cloudDailyCount, localDailyCount);

        const mergedDrillCsv = encodeSrsSyncCsv(mergedSrs.mastered, mergedSrs.uncertain, mergedSrs.srsMeta, 8000);
        const cloudDrillCsv = encodeSrsSyncCsv(cloudSrsState.mastered, cloudSrsState.uncertain, cloudSrsState.srsMeta, 8000);
        const mergedMemoCsv = encodeMemoSyncCsv(mergedMemo, mergedSubj, 16000);
        const cloudMemoCsv = encodeMemoSyncCsv(cloudMemo, cloudSubj, 16000);

        const localHasExtra =
          mergedDrillCsv !== cloudDrillCsv ||
          mergedMemoCsv !== cloudMemoCsv ||
          Object.keys(mergedStar).length > Object.keys(cloudStar).length ||
          mergedDailyCount > cloudDailyCount;

        const cloudAddedDrill = Object.keys(mergedSrs.mastered).length > localDrillCount;
        state.drillMastered = mergedSrs.mastered;
        state.drillUncertain = mergedSrs.uncertain;
        state.drillSrsMeta = mergedSrs.srsMeta;
        state.memo.mastered = mergedMemo;
        state.subjActive = mergedSubj;
        state.memo.starred = mergedStar;
        state.memo.daily = { date: t, count: mergedDailyCount };
        if (state.dailyAll.date !== t || state.dailyAll.count < mergedDailyCount) {
          state.dailyAll = { date: t, count: Math.max(mergedDailyCount, state.dailyAll.date === t ? state.dailyAll.count : 0) };
          writeLocalJson(LS_KEYS.dailyAll, state.dailyAll);
        }
        state.memo.fcScopeKey = '';

        saveDrillMastered(mergedSrs.mastered, false);
        saveDrillUncertain(mergedSrs.uncertain, false);
        saveDrillSrsMeta(mergedSrs.srsMeta, false);
        saveMemoMastered(mergedMemo, false);
        saveSubjActive(mergedSubj, false);
        saveMemoStarred(mergedStar, false);
        writeLocalJson(LS_KEYS.memoDaily, state.memo.daily);

        // On a fresh second device with no local progress, adopt cloud part/filter/streak & jump straight to next unseen question
        if (localDrillCount === 0 && (Object.keys(cloudSrsState.mastered).length > 0 || Number(d.drillStreak || 0) > 0)) {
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
        // Real-time update from another open device (preserve local intra-day timestamps when box & day match)
        const prevDrillCount = Object.keys(state.drillMastered).length;
        const nextSrsMeta = {};
        for (const [id, entry] of Object.entries(cloudSrsState.srsMeta || {})) {
          const localEntry = state.drillSrsMeta?.[id];
          if (localEntry && localEntry.box === entry.box && localEntry.day === entry.day && localEntry.ts) {
            nextSrsMeta[id] = { ...entry, ts: localEntry.ts };
          } else {
            nextSrsMeta[id] = entry;
          }
        }
        state.drillMastered = cloudSrsState.mastered;
        state.drillUncertain = cloudSrsState.uncertain;
        state.drillSrsMeta = nextSrsMeta;
        state.memo.mastered = cloudMemo;
        state.subjActive = cloudSubj;
        state.memo.starred = cloudStar;
        state.memo.daily = { date: t, count: cloudDailyCount };
        state.drillStreak = Number(d.drillStreak || 0);
        state.memo.fcScopeKey = '';

        saveDrillMastered(state.drillMastered, false);
        saveDrillUncertain(state.drillUncertain, false);
        saveDrillSrsMeta(state.drillSrsMeta, false);
        saveMemoMastered(cloudMemo, false);
        saveSubjActive(cloudSubj, false);
        saveMemoStarred(cloudStar, false);
        writeLocalJson(LS_KEYS.memoDaily, state.memo.daily);

        if (Object.keys(state.drillMastered).length !== prevDrillCount && state.drillSelected === null) {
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
  const safeQid = String(q.id || q.questionId || '').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 48);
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
      [safeQid]: { docId: `local_${safeQid}`, ...basePayload, updatedAtMs: Date.now() },
    };
    delete state.stubbornPassOnce[safeQid];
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
  removeLocalMistake(questionId);
  if (!isCloudEnabled) {
    const next = { ...state.mistakes };
    delete next[questionId];
    state.mistakes = next;
    writeLocalJson(LS_KEYS.mistakes, state.mistakes);
    render();
    return;
  }

  const user = auth.currentUser;
  if (!user) {
    render();
    return;
  }
  const existing = state.mistakes[questionId];
  if (!existing) {
    render();
    return;
  }
  const docId = existing.docId || `${user.uid}_${questionId}`;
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

// ===================== DYNAMIC FILTERS & DRILL / SRS LOGIC =====================
function extractSourcePrefix(source) {
  return String(source || '').split(/\s*[·:#]\s*/)[0].trim();
}

function buildDynamicFilters() {
  const p1SuperCount = BANK.part1.filter((x) => (BANK_CATALOG.crossPart?.[x.id]?.score || 1) >= 3).length;
  const p1Units = [...new Set(BANK.part1.map((x) => String(x.unit)))].sort((a, b) => Number(a) - Number(b));
  const p1Filters = [['all', `全部 ${P1_COUNT} 题`]];
  if (p1SuperCount > 0) p1Filters.push(['super', `🔥 跨卷高频母词 (${p1SuperCount})`]);
  p1Units.forEach((u) => {
    p1Filters.push([u, `Unit ${u} (${BANK.part1.filter((x) => String(x.unit) === u).length})`]);
  });

  const oddCount = BANK.part2.filter((x) => x.id.startsWith('p2_odd')).length;
  const grpCount = BANK.part2.filter((x) => x.id.startsWith('p2_grp')).length;
  const appCount = BANK.part2.filter((x) => x.id.startsWith('p2_app')).length;
  const p2Filters = [['all', `全部 ${P2_COUNT} 题`]];
  if (oddCount) p2Filters.push(['odd', `非同义专项 (${oddCount})`]);
  if (grpCount) p2Filters.push(['grp', `同义词群混测 (${grpCount})`]);
  if (appCount) p2Filters.push(['app', `正式词排雷 (${appCount})`]);

  const p3Prefixes = [...new Set(BANK.part3.map((x) => extractSourcePrefix(x.source)).filter(Boolean))];
  const p3Filters = [['all', `全部 ${P3_COUNT} 题`]].concat(
    p3Prefixes.map((pref) => [
      pref,
      `${pref === 'Colloc' ? '学术错搭排雷' : pref} (${BANK.part3.filter((x) => extractSourcePrefix(x.source) === pref).length})`,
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

function orderUnseenSmart(items, isP3 = false) {
  if (!items.length) return [];
  const units = [];
  if (isP3) {
    const twinMap = new Map();
    const singles = [];
    for (const q of items) {
      const tk = getTwinBaseKey(q.source);
      if (tk) {
        if (!twinMap.has(tk)) twinMap.set(tk, []);
        twinMap.get(tk).push(q);
      } else {
        singles.push([q]);
      }
    }
    for (const pair of twinMap.values()) {
      pair.sort((a, b) => String(a.source || '').localeCompare(String(b.source || '')));
      units.push(pair);
    }
    for (const s of singles) units.push(s);
  } else {
    for (const q of items) units.push([q]);
  }

  const buckets = new Map();
  for (const grp of units) {
    const score = Math.max(...grp.map((q) => Number(BANK_CATALOG.crossPart?.[q.id]?.score) || 1));
    if (!buckets.has(score)) buckets.set(score, []);
    buckets.get(score).push(grp);
  }
  const scoresDesc = [...buckets.keys()].sort((a, b) => b - a);
  const out = [];
  for (const sc of scoresDesc) {
    for (const grp of shuffle(buckets.get(sc))) {
      for (const q of grp) out.push(q);
    }
  }
  return out;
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
    pool = BANK.part1
      .filter((x) =>
        f === 'all'
          ? true
          : f === 'super'
          ? (BANK_CATALOG.crossPart?.[x.id]?.score || 1) >= 3
          : String(x.unit) === f
      )
      .map(makeP1);
  } else if (state.drillPart === 'p2') {
    pool = BANK.part2
      .filter((x) =>
        f === 'all'
          ? true
          : f === 'odd'
          ? x.id.startsWith('p2_odd')
          : f === 'app'
          ? x.id.startsWith('p2_app')
          : x.id.startsWith('p2_grp')
      )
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
    state.drillQueue = extras.length ? [...restored, ...orderUnseenSmart(extras, state.drillPart === 'p3')] : restored;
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
      const orderedUnseen = orderUnseenSmart(unseen, state.drillPart === 'p3');
      state.drillQueue = [...shuffle(seen), ...orderedUnseen];
      state.drillIdx = orderedUnseen.length ? seen.length : 0;
    } else {
      state.drillQueue = orderUnseenSmart(pool, state.drillPart === 'p3');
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

function recordDrillSrs(qid, outcome, opts = {}) {
  if (!qid) return null;
  const res = recordSrsOutcome(qid, outcome, {
    mastered: state.drillMastered,
    uncertain: state.drillUncertain,
    srsMeta: state.drillSrsMeta,
    sameSessionRequeue: !!opts.sameSessionRequeue,
  });
  saveDrillMastered(state.drillMastered, false);
  saveDrillUncertain(state.drillUncertain, false);
  saveDrillSrsMeta(state.drillSrsMeta, true);
  if (['hesitant', 'requeue-pass', 'cold-pass', 'due-pass', 'force-mastered'].includes(outcome)) {
    autoCreditMemoForDrill(qid, true);
  }
  return res;
}

function markQuestionUncertain(qid, requeueCurrent = false, outcome = 'manual-uncertain') {
  if (!qid) return;
  recordDrillSrs(qid, outcome);
  if (requeueCurrent) state.drillRequeueCurrent = true;
}

function markQuestionMastered(qid, outcome = 'force-mastered') {
  if (!qid) return;
  recordDrillSrs(qid, outcome);
  state.drillRequeueCurrent = false;
}

function advanceDrill(delta) {
  cancelDrillAutoNext();
  const len = state.drillQueue.length;
  if (!len) return;
  const curIdx = ((state.drillIdx % len) + len) % len;
  if (delta > 0 && state.drillRequeueCurrent && len > 1) {
    const [curItem] = state.drillQueue.splice(curIdx, 1);
    curItem._requeued = true;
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
  const wasDue = isSrsItemDue(q.id, state.drillSrsMeta);
  const slowMs = q.part === 'p3' ? 18000 : 12000;
  const hesitant = elapsedMs >= slowMs;

  bumpDailyAll(1);
  state.drillStreak = ok ? state.drillStreak + 1 : 0;
  if (ok) {
    if (usedHint) {
      // Answered right with hint/clue -> Box 0 + requeue for cold re-test
      markQuestionUncertain(q.id, true, 'hint');
      state.drillLastOutcome = 'hint-uncertain';
    } else if (q._requeued) {
      // Leak (a) fix: passing same-session requeue promotes ONLY to Box 1 (12h review), NOT permanent mastered!
      recordDrillSrs(q.id, 'requeue-pass', { sameSessionRequeue: true });
      q._requeued = false;
      state.drillRequeueCurrent = false;
      state.drillLastOutcome = 'requeue-pass';
    } else if (hesitant) {
      // Leak (b) fix: slow/hesitant answer promotes ONLY to Box 1 AND pauses autoNext!
      recordDrillSrs(q.id, 'hesitant');
      state.drillRequeueCurrent = false;
      state.drillLastOutcome = 'hesitant';
    } else {
      recordDrillSrs(q.id, wasDue ? 'due-pass' : 'cold-pass');
      state.drillRequeueCurrent = false;
      state.drillLastOutcome = wasUncertain ? 'graduated' : 'mastered';
    }
  } else {
    // Leak (a) & (d) fix: wrong -> Box 0 + local mistake fallback + +7 requeue
    recordDrillSrs(q.id, 'wrong');
    recordLocalMistake(q);
    q._requeued = true;
    state.drillRequeueCurrent = true;
    state.drillLastOutcome = 'wrong';
  }
  saveDrillSession();
  const shouldAutoNext = ok && !usedHint && !hesitant && state.drillAutoNext;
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
    drillAutoNextTimer = setTimeout(() => {
      drillAutoNextTimer = null;
      if (state.mode === 'drill' && state.drillPart !== 'p4' && state.drillIdx === expectedIdx && state.drillSelected !== null) {
        advanceDrill(1);
      }
    }, 650);
  }

  if (canPersistPersonalData()) {
    try {
      await persistProgressDelta({ [`${q.part}Total`]: 1, [`${q.part}Correct`]: ok ? 1 : 0 });
      if (!ok) await saveMistakeDoc(q, false);
    } catch {
      state.syncNotice = '同步答题记录时出错，离线错题已安全保留在本机。';
      render();
    }
  }
}

// ===================== MOCK EXAM LOGIC =====================
function initMockExam(weakWeightedOpt = state.mock.weakWeighted) {
  cancelMockSubmitConfirm();
  clearConfirmGuard();
  if (state.mock.timerId) clearInterval(state.mock.timerId);

  const dueIds = getDueSrsIds(state.drillMastered, state.drillSrsMeta);
  const built = buildStratifiedMockQuestions({
    bank: BANK,
    makeP1,
    makeP2,
    makeP3,
    shuffleFn: shuffle,
    mistakes: getActiveMistakesMap(),
    uncertain: state.drillUncertain,
    dueIds,
    mastered: state.drillMastered,
    weakWeighted: !!weakWeightedOpt,
  });

  state.mock = {
    questions: built.questions,
    secOffsets: built.secOffsets,
    maxScores: built.maxScores,
    weakWeighted: !!weakWeightedOpt,
    answers: {},
    flags: {},
    idx: 0,
    submitted: false,
    confirmSubmit: false,
    savedToCloud: false,
    showPassage: true,
    highlightPara: -1,
    showPassageZh: false,
    secsLeft: 65 * 60,
    running: true,
    timerId: null,
    result: null,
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
  clearConfirmGuard();
  state.mock.submitted = true;
  state.mock.running = false;

  let s1 = 0, s2 = 0, s3 = 0, s4 = 0, total = 0;
  const deltas = emptyProgress();
  const wrongList = [];

  const srsMaps = {
    mastered: state.drillMastered,
    uncertain: state.drillUncertain,
    srsMeta: state.drillSrsMeta,
  };
  let memoCredited = 0;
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
        recordSrsOutcome(q.id, 'manual-uncertain', srsMaps);
      } else {
        const wasDue = isSrsItemDue(q.id, state.drillSrsMeta);
        recordSrsOutcome(q.id, wasDue ? 'due-pass' : 'cold-pass', srsMaps);
        memoCredited += autoCreditMemoForDrill(q.id, false);
      }
    } else {
      wrongList.push(q);
      // Revoke drillMastered & demote to Box 0 on ALL Mock misses (Parts I–IV) + local mistake fallback
      recordSrsOutcome(q.id, 'wrong', srsMaps);
      recordLocalMistake(q);
    }
  });

  const answeredCount = Object.keys(state.mock.answers).length;
  if (answeredCount > 0) bumpDailyAll(answeredCount);

  saveDrillMastered(state.drillMastered, false);
  saveDrillUncertain(state.drillUncertain, false);
  if (memoCredited > 0) saveMemoMastered(state.memo.mastered, false);
  saveDrillSrsMeta(state.drillSrsMeta, true);

  const ms = state.mock.maxScores || { p1: 15, p2: 10, p3: 15, p4: 30, total: 70 };
  const elapsed = 65 * 60 - state.mock.secsLeft;
  state.mock.result = {
    total, s1, s2, s3, s4,
    maxTotal: ms.total,
    maxS1: ms.p1,
    maxS2: ms.p2,
    maxS3: ms.p3,
    maxS4: ms.p4,
    answered: answeredCount,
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
  const mCnt = Object.keys(getActiveMistakesMap()).length;
  const uCnt = Object.keys(state.drillUncertain || {}).filter(
    (k) => state.drillUncertain[k] && !state.drillMastered[k]
  ).length;
  const dueCnt = getDueSrsIds(state.drillMastered, state.drillSrsMeta).length;
  const plan = getCountdownPlan();
  const countdownCls =
    plan.pct >= 100 && plan.dailyTarget > 0
      ? 'is-met'
      : plan.daysLeft <= 1
      ? 'is-urgent'
      : '';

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
               : `提示：添加后从桌面「EAP 刷题」图标进入，自动全屏无地址栏，全部 ${TOTAL_COUNT} 道题库与 ${MEMO_TOTAL} 条背诵清单均已离线缓存，没网也能刷。`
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
          <div class="row-gap" style="align-items:center;gap:8px;">
            <h1 class="title">学术英语 · Part I–VI 冲刺</h1>
            <button type="button" class="countdown-pill ${countdownCls}" data-action="countdown-click" title="点击查看智能提分计划或启动 5 分钟冲刺">${esc(plan.label)}</button>
          </div>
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
          <button class="tab-btn ${state.mode === 'sprint' ? 'active' : ''}" data-action="start-sprint">⚡ 5分钟冲刺</button>
          <button class="tab-btn ${state.mode === 'mock' ? 'active' : ''}" data-mode="mock">70 分模考</button>
          <button class="tab-btn ${state.mode === 'memo' ? 'active' : ''}" data-mode="memo">直接开背 (${memoMasteredCount()}/${MEMO_TOTAL})</button>
          <button class="tab-btn ${state.mode === 'mistakes' ? 'active' : ''}" data-mode="mistakes">错题本 (${mCnt}${uCnt ? `+${uCnt}🎲` : ''}${dueCnt ? `+${dueCnt}⏰` : ''})</button>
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
    ['p4', `Part IV ${BANK.part4.length}篇阅读 (${P4_COUNT})`],
  ]
    .map(([k, lbl]) => `<button class="pill ${state.drillPart === k ? 'active' : ''}" data-dpart="${k}">${lbl}</button>`)
    .join('');

  if (state.drillPart === 'p4') {
    const passage = BANK.part4[state.readingIdx];
    const pTabs = BANK.part4
      .map((_, i) => `<button class="pill ${i === state.readingIdx ? 'active' : ''}" data-ridx="${i}">Passage ${i + 1}</button>`)
      .join('');

    const paraChipsHtml = passage.paragraphs
      .map(
        (_, i) =>
          `<button class="para-jump-btn ${state.readingEvidencePara === i ? 'active' : ''}" data-para-jump="${i}" title="跳至第 ${i + 1} 段">[${i + 1}]</button>`
      )
      .join('');

    const paraHtml = passage.paragraphs
      .map(
        (txt, i) => `
          <p class="para ${state.readingEvidencePara === i ? 'hl' : ''}" data-para-idx="${i}">${esc(txt)}</p>
          ${state.readingShowZh && passage.paragraphsZh?.[i] ? `<p class="para-zh">${esc(passage.paragraphsZh[i])}</p>` : ''}
        `
      )
      .join('');

    const activeMistakes = getActiveMistakesMap();
    const qHtml = passage.questions
      .map((q, qi) => {
        const chosen = state.readingAnswers[q.id];
        const done = chosen !== undefined;
        const ok = chosen === q.answer;
        const saved = !!activeMistakes[q.id];
        const zhOpen = !!state.readingRevealedZh[q.id];
        const usedLocator = !!state.readingUsedLocator[q.id];
        const isUncertainQ = !!state.drillUncertain[q.id] && !state.drillMastered[q.id];
        const isStarred = isQuestionStarred(q.id);
        const shuffledOpts = getReadingShuffledOptions(q);
        return `
          <div class="subcard stack" data-r-card="${qi}">
            <div class="row-between">
              <div class="row-gap">
                <span class="badge">Q${qi + 1} · ${esc(q.type)} (2分)</span>
                ${renderSrsBadge(q.id)}
              </div>
              <div class="row-gap">
                <button class="btn btn-sm" data-rspeak="${q.id}" title="朗读题干">🔊</button>
                <button class="btn btn-sm btn-star ${isStarred ? 'starred' : ''}" aria-pressed="${isStarred ? 'true' : 'false'}" data-toggle-qstar="${esc(q.id)}" title="${isStarred ? '取消星标' : '星标重点'}">${isStarred ? '⭐' : '☆'}</button>
                <button class="btn btn-sm ${usedLocator && !done ? 'btn-warn' : ''}" data-hl-para="${q.evidence_para}" data-hl-qid="${q.id}" title="${done ? '高亮定位证据段' : '答前查看证据段将记为待巩固'}">${done || usedLocator ? `定位证据段 [${q.evidence_para + 1}]` : '💡 提示证据段'}</button>
              </div>
            </div>
            <div class="${!done && q.promptZh ? `prompt-tappable ${zhOpen ? 'hint-open' : ''}` : ''}" ${!done && q.promptZh ? `data-r-zh="${q.id}" role="button" tabindex="0"` : ''}>
              <div style="font-weight:600;font-size:14.5px;">${highlightNegationHtml(esc(q.prompt))}</div>
              ${!done && q.promptZh ? `<div class="prompt-hint-cue">${zhOpen ? '💡 点题干收起中文提示' : '💡 点题干看中文提示（看提示答对将记为待巩固）'}</div>` : ''}
            </div>
            ${done ? renderPromptZh(q.promptZh, false) : zhOpen ? renderPromptZh(q.promptZh, true) : ''}
            <div class="stack">
              ${shuffledOpts
                .map((o, oi) => {
                  let cls = 'opt-btn';
                  if (done) {
                    if (o === q.answer) cls += ' correct';
                    else if (o === chosen) cls += ' wrong';
                  }
                  return `<button class="${cls}" style="min-height:44px;font-size:13.5px;" data-rqid="${q.id}" data-ropt="${esc(o)}" data-rq-opt="${qi}:${oi}" ${done ? 'disabled' : ''}>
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
                       ok && (usedLocator || zhOpen || state.readingShowZh) && isUncertainQ
                         ? `<div style="margin-top:5px;font-size:12px;color:var(--warning);font-weight:600;">🎲 答前使用了定位/中文提示 → 已记为 Box 0 待巩固，下次裸考复测</div>`
                         : ''
                     }
                     ${
                       ok
                         ? `<div class="row-gap" style="margin-top:8px;">
                              <button class="btn btn-sm ${isUncertainQ ? '' : 'btn-warn'}" data-rq-uncertain="${q.id}">
                                ${isUncertainQ ? '✓ 已标待巩固（点此改回已稳会）' : '🎲 蒙对的 · 标为待巩固'}
                              </button>
                            </div>`
                         : isCloudEnabled && !state.user
                         ? `<div class="muted" style="margin-top:6px;">✓ 已记入本机错题本与待巩固（Box 0）</div>
                            <div style="margin-top:6px;"><button class="btn btn-sm btn-primary" data-save-rq="${q.id}">Google 登录同步到云端错题本</button></div>`
                         : saved
                         ? `<div class="muted" style="margin-top:4px;">✓ 已撤销掌握并自动收录至${isCloudEnabled ? '云端' : '本地'}错题本</div>`
                         : ''
                     }
                   </div>`
                : ''
            }
          </div>
        `;
      })
      .join('');

    const collapsed = !state.readingShowPassageMobile;
    return `
      <section class="card stack-lg reading-one-screen">
        <div class="scroll-row">${partBtns}</div>
        <div class="scroll-row">
          ${pTabs}
          <button class="btn btn-sm ${state.readingShowZh ? 'btn-soft' : ''}" data-action="toggle-reading-zh">${state.readingShowZh ? '隐藏原文翻译' : '显示原文翻译'}</button>
          <button class="btn btn-sm" data-action="reset-passage">重做本篇</button>
        </div>
        <div class="reading-drawer-wrap ${collapsed ? 'passage-collapsed' : ''}">
          <div class="reading-drawer-bar">
            <div class="para-jump-chips">
              <span class="muted" style="font-size:11.5px;margin-right:2px;">段落</span>
              ${paraChipsHtml}
            </div>
            <button class="btn btn-sm" data-action="toggle-passage">${collapsed ? '展开原文' : '收起原文'}</button>
          </div>
          <div class="reading-grid">
            <article class="subcard sticky-passage">
              <h2 style="margin:0 0 10px;font-size:15px;">${esc(passage.title)}</h2>
              ${paraHtml}
            </article>
            <div class="stack">${qHtml}</div>
          </div>
        </div>
      </section>
    `;
  }

  // Standard Part I / II / III drill
  const filterOpts = FILTERS[state.drillPart]
    .map(([v, l]) => `<option value="${v}" ${state.drillFilter === v ? 'selected' : ''}>${l}</option>`)
    .join('');

  const q = state.drillQueue[state.drillIdx % Math.max(1, state.drillQueue.length)];
  if (!q) return '<section class="card">题库加载中…</section>';

  const done = state.drillSelected !== null;
  const ok = state.drillSelected === q.answer;
  const activeMistakes = getActiveMistakesMap();
  const isSavedMistake = !!activeMistakes[q.id];
  const masteredInQueue = state.drillQueue.reduce((acc, it) => acc + (state.drillMastered[it.id] ? 1 : 0), 0);
  const uncertainInQueue = state.drillQueue.reduce(
    (acc, it) => acc + (state.drillUncertain[it.id] && !state.drillMastered[it.id] ? 1 : 0),
    0
  );
  const remainingUnseen = state.drillQueue.length - masteredInQueue;
  const allMastered = remainingUnseen === 0 && state.drillQueue.length > 0;
  const isMasteredQ = !!state.drillMastered[q.id];
  const isUncertainQ = !!state.drillUncertain[q.id] && !isMasteredQ;
  const isStarred = isQuestionStarred(q.id);
  const masteredPct = state.drillQueue.length ? Math.round((masteredInQueue / state.drillQueue.length) * 100) : 0;
  const elapsedSec = Math.round((state.drillLastResponseMs || 0) / 1000);
  const hasHintSource = !!(q.promptZh || q.clue);
  const hintActive = !!(state.drillShowZh || state.drillShowHint);

  let okActionsHtml = '';
  if (done && ok) {
    if (state.drillLastOutcome === 'hint-uncertain') {
      okActionsHtml = `
        <div class="row-between" style="margin-top:8px;gap:8px;">
          <span style="font-size:12px;color:var(--warning);font-weight:600;">🎲 看过提示答对 → 记入 Box 0，7 题后裸考复测</span>
          <button class="btn btn-sm" data-action="drill-confirm-mastered">其实已稳会</button>
        </div>`;
    } else if (state.drillLastOutcome === 'manual-uncertain') {
      okActionsHtml = `
        <div class="row-between" style="margin-top:8px;gap:8px;">
          <span style="font-size:12px;color:var(--warning);font-weight:600;">🎲 已标为「蒙对/不稳」→ Box 0，7 题后自动回炉复测</span>
          <button class="btn btn-sm" data-action="drill-confirm-mastered">撤销（我稳会）</button>
        </div>`;
    } else if (state.drillLastOutcome === 'requeue-pass') {
      okActionsHtml = `
        <div class="row-between" style="margin-top:8px;gap:8px;">
          <span style="font-size:12px;color:var(--warning);font-weight:600;">🔄 本轮回炉答对 → 晋级 Box 1（12h 后到期再测，防瞬时记忆假象）</span>
          <button class="btn btn-sm btn-warn" data-action="drill-mark-uncertain">🎲 还是不稳</button>
        </div>`;
    } else if (state.drillLastOutcome === 'hesitant') {
      okActionsHtml = `
        <div class="row-between" style="margin-top:8px;gap:8px;">
          <span style="font-size:12px;color:var(--warning);font-weight:600;">⏱ 耗时 ${elapsedSec}s 偏犹豫 → 记入 Box 1（已暂停自动切题，明天再测）</span>
          <button class="btn btn-sm btn-warn" data-action="drill-mark-uncertain">🎲 7题后复测</button>
        </div>`;
    } else {
      okActionsHtml = `
        ${
          state.drillLastOutcome === 'graduated'
            ? `<div style="margin-top:5px;font-size:12.5px;color:var(--success);font-weight:700;">🎯 裸考复测通过！已晋级巩固箱</div>`
            : ''
        }
        <div class="row-between" style="margin-top:8px;gap:8px;">
          ${
            state.drillAutoNextPending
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
          <button class="btn btn-sm" data-action="drill-reshuffle" title="按跨卷高频母词优先重排">重排</button>
          <button class="btn btn-sm ${state.drillAutoNext ? 'btn-soft' : ''}" data-action="toggle-autonext" title="答对后 650ms 自动切下一题（犹豫/看提示暂停）">⚡${state.drillAutoNext ? '自动:开' : '自动'}</button>
          <button class="btn btn-sm btn-soft mobile-hide" data-action="start-sprint" title="5 分钟 15 题弱项混刷">⚡ 5分冲刺</button>
        </div>
        <div class="row-gap muted mono" style="flex-wrap:nowrap;">
          <span>${(state.drillIdx % state.drillQueue.length) + 1}/${state.drillQueue.length}</span>
          <span title="本组已入箱掌握题数" style="color:var(--success);font-weight:700;">✓${masteredInQueue}</span>
          ${uncertainInQueue ? `<span title="蒙对/看提示待复测题数" style="color:var(--warning);font-weight:700;">🎲${uncertainInQueue}</span>` : ''}
          <span title="当前连对">🔥${state.drillStreak}</span>
        </div>
      </div>

      <div class="one-screen-body" id="drill-swipe-body">
        <div class="subcard stack">
          <div class="row-between">
            <div class="row-gap">
              <span class="badge badge-muted">${esc(q.meta)}</span>
              ${
                allMastered
                  ? '<span class="badge" style="background:var(--success-soft);color:var(--success);">🎉 已通关·复刷</span>'
                  : q._requeued && !done
                  ? '<span class="badge" style="background:var(--warning-soft);color:var(--warning);">🔄 本轮回炉</span>'
                  : renderSrsBadge(q.id)
              }
            </div>
            ${
              (BANK_CATALOG.crossPart?.[q.id]?.score || 1) >= 3
                ? `<span class="badge" style="background:var(--primary-soft);color:var(--primary);">🔥 ${BANK_CATALOG.crossPart[q.id].score}卷母词</span>`
                : ''
            }
          </div>
          ${q.part !== 'p2' ? `<div class="muted mobile-hide">${highlightNegationHtml(esc(q.instruction))}</div>` : ''}
          <div class="${!done && q.promptZh ? `prompt-tappable ${state.drillShowZh ? 'hint-open' : ''}` : ''}" ${!done && q.promptZh ? 'data-action="toggle-drill-zh" role="button" tabindex="0"' : ''}>
            <div class="prompt-text">${formatPromptHtml(q, done, state.drillSelected)}</div>
            ${!done && q.promptZh ? `<div class="prompt-hint-cue">${state.drillShowZh ? '💡 点题干收起中文提示（看提示答对将自动标为待巩固）' : '💡 想不出来？点一下题干或底部 💡 看提示'}</div>` : ''}
          </div>
          ${done ? renderPromptZh(q.promptZh, false) : state.drillShowZh ? renderPromptZh(q.promptZh, true) : ''}
          ${q.clue && state.drillShowHint ? `<div class="muted">原书替换提示：<strong>${esc(q.clue)}</strong></div>` : ''}
        </div>

        <div class="opt-grid">
          ${q.options
            .map((o, i) => {
              let cls = 'opt-btn';
              if (done) {
                if (o === q.answer) cls += ' correct';
                else if (o === state.drillSelected) cls += ' wrong';
              }
              const synBadge = q.part === 'p2' && done && o !== q.answer ? '<span class="syn-tag">同义群</span>' : '';
              return `<button class="${cls}" data-dopt="${esc(o)}" data-didx="${i}" ${done ? 'disabled' : ''}>
                <span class="opt-letter">${String.fromCharCode(65 + i)}</span>
                <span>${esc(o)}</span>
                ${synBadge}
              </button>`;
            })
            .join('')}
        </div>

        ${
          done
            ? `<div class="feedback ${ok ? 'ok' : 'bad'}" data-action="pause-autonext">
                 <strong>${ok ? '✓ 回答正确！' : '✗ 回答错误'}</strong> ${esc(q.explain)}
                 ${okActionsHtml}
                 ${renderCrossPartStrip(q.id)}
                 ${
                   !ok
                     ? canPersistPersonalData()
                       ? `<div class="muted" style="margin-top:6px;">${
                           isSavedMistake
                             ? isCloudEnabled
                               ? '✓ 已记入云端错题本与待巩固（Box 0，7 题后再次回炉）'
                               : '✓ 已自动收录至本地错题本与待巩固（Box 0，7 题后再次回炉）'
                             : '正在保存错题…'
                         }</div>`
                       : `<div class="muted" style="margin-top:6px;">✓ 已保存在本机错题本与待巩固（Box 0，刷新不丢失）</div>
                          <div style="margin-top:6px;"><button class="btn btn-sm btn-primary" data-action="save-current-mistake">Google 登录同步到云端错题本</button></div>`
                     : ''
                 }
               </div>`
            : ''
        }
      </div>

      <div class="row-between one-screen-footer">
        <button class="btn" data-action="drill-prev" title="上一题 (←)">←</button>
        <div class="footer-tools">
          <button class="btn btn-sm footer-tool-btn" data-action="drill-speak" title="朗读英文 (快捷键 R)" aria-label="朗读英文">🔊</button>
          ${hasHintSource ? `<button class="btn btn-sm footer-tool-btn ${hintActive ? 'btn-soft' : ''}" data-action="drill-footer-hint" title="中文提示 / 原书线索 (快捷键 H)" aria-label="查看提示">💡</button>` : ''}
          <button class="btn btn-sm footer-tool-btn btn-star ${isStarred ? 'starred' : ''}" aria-pressed="${isStarred ? 'true' : 'false'}" data-toggle-qstar="${esc(q.id)}" title="${isStarred ? '取消星标 (S)' : '星标重点 (S)'}" aria-label="星标">${isStarred ? '⭐' : '☆'}</button>
          <button class="btn btn-sm footer-tool-btn ${isUncertainQ ? 'btn-warn' : ''}" data-action="drill-mark-uncertain" title="标为不稳/蒙对 (快捷键 U)" aria-label="标为不稳">🎲</button>
        </div>
        <button class="btn btn-primary" style="flex:1;max-width:168px;" data-action="drill-next">下一题 →</button>
      </div>
    </section>
  `;
}

function renderMock() {
  const m = state.mock;
  if (!m.questions.length) return '<section class="card">正在组卷…</section>';
  const cur = m.questions[m.idx];
  const chosen = m.answers[m.idx];
  const isOneScreenMock = !cur.passage && !m.submitted;
  const isReadingSplitMock = !!cur.passage && !m.submitted;
  const answeredCount = Object.keys(m.answers).length;
  const unansweredCount = m.questions.length - answeredCount;
  const secOff = m.secOffsets || { p1: 0, p2: 15, p3: 25, p4: 40 };
  const maxSc = m.maxScores || { p1: 15, p2: 10, p3: 15, p4: 30, total: 70 };
  const p1End = secOff.p2;
  const p2End = secOff.p3;
  const p3End = secOff.p4;
  const p4End = m.questions.length;

  const resultHtml = m.submitted && m.result
    ? `<div class="subcard stack" style="border-color:var(--primary);">
         <div class="row-between">
           <div>
             <div class="muted">前 ${maxSc.total} 分客观单选模考得分${m.weakWeighted ? '（🎯 薄弱加权卷）' : '（分层防漏题标准卷）'}</div>
             <div style="font-size:28px;font-weight:800;" class="mono">${m.result.total} <span class="muted" style="font-size:15px;">/ ${maxSc.total}</span></div>
           </div>
           <div class="row-gap">
             ${
               m.savedToCloud
                 ? `<span class="badge">${isCloudEnabled ? '✓ 成绩与错题已云端保存' : '✓ 成绩与错题已本地保存'}</span>`
                 : `<button class="btn btn-primary" data-action="save-mock-cloud">${isCloudEnabled ? 'Google 登录保存成绩与错题' : '保存到本地记录'}</button>`
             }
           </div>
         </div>
         <div class="kpi-strip">
           <div class="kpi-box"><div class="kpi-lbl">Part I</div><div class="kpi-val">${m.result.s1}/${maxSc.p1}</div></div>
           <div class="kpi-box"><div class="kpi-lbl">Part II</div><div class="kpi-val">${m.result.s2}/${maxSc.p2}</div></div>
           <div class="kpi-box"><div class="kpi-lbl">Part III</div><div class="kpi-val">${m.result.s3}/${maxSc.p3}</div></div>
           <div class="kpi-box"><div class="kpi-lbl">Part IV</div><div class="kpi-val">${m.result.s4}/${maxSc.p4}</div></div>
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

  const mockActivePara = m.submitted ? cur.evidence_para : m.highlightPara;
  const mockParaChipsHtml = cur.passage
    ? cur.passage.paragraphs
        .map(
          (_, pi) =>
            `<button class="para-jump-btn ${mockActivePara === pi ? 'active' : ''}" data-mock-para-jump="${pi}">[${pi + 1}]</button>`
        )
        .join('')
    : '';

  const passageHtml = cur.passage
    ? `<article class="subcard sticky-passage">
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
               <p class="para ${mockActivePara === pi ? 'hl' : ''}" data-para-idx="${pi}">${esc(p)}</p>
               ${m.submitted && m.showPassageZh && cur.passage.paragraphsZh?.[pi] ? `<p class="para-zh">${esc(cur.passage.paragraphsZh[pi])}</p>` : ''}
             `
           )
           .join('')}
       </article>`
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
      const synBadge = cur.part === 'p2' && m.submitted && o !== cur.answer ? '<span class="syn-tag">同义群</span>' : '';
      return `<button class="${cls}" data-mopt="${esc(o)}" data-mopt-idx="${oi}" ${m.submitted ? 'disabled' : ''}>
        <span class="opt-letter">${String.fromCharCode(65 + oi)}</span>
        <span>${esc(o)}</span>
        ${synBadge}
      </button>`;
    })
    .join('');

  const questionPanelHtml = `
    <div class="subcard stack">
      <div class="row-between muted">
        <span>第 ${m.idx + 1}/${m.questions.length} 题 · ${esc(cur.meta)}</span>
        <span class="mono"><strong>${cur.pts} 分</strong></span>
      </div>
      ${cur.part !== 'p2' ? `<div class="muted mobile-hide">${highlightNegationHtml(esc(cur.instruction))}</div>` : ''}
      <div class="prompt-text">${formatPromptHtml(cur, m.submitted, chosen)}</div>
      ${m.submitted ? renderPromptZh(cur.promptZh, false) : ''}
    </div>

    <div class="opt-grid">${optsHtml}</div>

    ${
      m.submitted
        ? `<div class="feedback ${chosen === cur.answer ? 'ok' : 'bad'}">
             <strong>${chosen === cur.answer ? `✓ 正确 (+${cur.pts}分)` : `✗ 错误（你的选择：${esc(chosen || '未作答')}）`}</strong> · ${esc(cur.explain)}
             ${renderCrossPartStrip(cur.id)}
           </div>`
        : ''
    }
  `;

  const submitBtnHtml = m.submitted
    ? `<button class="btn btn-primary btn-sm" data-action="mock-submit" disabled>已交卷</button>`
    : m.confirmSubmit && unansweredCount > 0
    ? `<button class="btn btn-danger btn-sm" data-action="mock-submit">确认交卷?(剩${unansweredCount}题)</button>`
    : `<button class="btn btn-primary btn-sm" data-action="mock-submit">交卷</button>`;

  const mockNewArmed = state.confirmGuardKey === 'mock-new';
  const mockBodyInner = cur.passage
    ? `<div class="reading-drawer-wrap ${m.showPassage ? '' : 'passage-collapsed'}">
         <div class="reading-drawer-bar">
           <div class="para-jump-chips">
             <span class="muted" style="font-size:11.5px;margin-right:2px;">段落</span>
             ${mockParaChipsHtml}
           </div>
           <button class="btn btn-sm" data-action="toggle-mock-passage">${m.showPassage ? '收起原文' : '展开原文'}</button>
         </div>
         <div class="reading-grid">${passageHtml}<div class="stack">${questionPanelHtml}</div></div>
       </div>`
    : questionPanelHtml;

  return `
    <section class="card stack-lg ${isOneScreenMock ? 'one-screen-card' : isReadingSplitMock ? 'reading-one-screen' : ''}">
      <div class="row-between">
        <div class="mobile-hide">
          <h2 style="margin:0;font-size:16px;">全真 ${maxSc.total} 分客观单选限时模考（${m.questions.length} 题 · 0 漏题分层卷）</h2>
          <div class="muted compact-hide">Part I (${maxSc.p1}×1) + Part II (${maxSc.p2}×1) + Part III (${maxSc.p3}×1) + Part IV (${Math.round(maxSc.p4 / 2)}×2)</div>
        </div>
        <div class="row-gap mobile-spread">
          <div class="row-gap">
            <span class="timer-pill" id="mock-timer-val">${fmtClock(m.secsLeft)}</span>
            <span class="muted mono mobile-only">${answeredCount}/${m.questions.length}</span>
          </div>
          <div class="row-gap">
            <button class="btn btn-sm ${m.weakWeighted ? 'btn-soft' : ''}" data-action="mock-toggle-weak" title="错题4× · 不稳/到期3× · 未刷2× · 已会1×">🎯 ${m.weakWeighted ? '薄弱加权:开' : '薄弱加权组卷'}</button>
            <button class="btn btn-sm" data-action="mock-pause">${m.running ? '暂停' : '继续'}</button>
            <button class="btn btn-sm ${mockNewArmed ? 'btn-danger' : ''}" data-action="mock-new">${mockNewArmed ? '确认换新卷?' : '换新卷'}</button>
            ${submitBtnHtml}
          </div>
        </div>
      </div>

      ${resultHtml}

      <div class="stack">
        <div class="row-between">
          <div class="scroll-row">
            ${p1End > secOff.p1 ? `<button class="pill ${cur.sec === 1 ? 'active' : ''}" data-msec="${secOff.p1}">Part I (${secOff.p1 + 1}-${p1End})</button>` : ''}
            ${p2End > secOff.p2 ? `<button class="pill ${cur.sec === 2 ? 'active' : ''}" data-msec="${secOff.p2}">Part II (${secOff.p2 + 1}-${p2End})</button>` : ''}
            ${p3End > secOff.p3 ? `<button class="pill ${cur.sec === 3 ? 'active' : ''}" data-msec="${secOff.p3}">Part III (${secOff.p3 + 1}-${p3End})</button>` : ''}
            ${p4End > secOff.p4 ? `<button class="pill ${cur.sec === 4 ? 'active' : ''}" data-msec="${secOff.p4}">Part IV (${secOff.p4 + 1}-${p4End})</button>` : ''}
          </div>
          <span class="muted mono mobile-hide">已答 ${answeredCount} / ${m.questions.length}</span>
        </div>
        <div class="nav-dots">${dotsHtml}</div>
      </div>

      <div class="one-screen-body">
        ${mockBodyInner}
      </div>

      <div class="row-between one-screen-footer">
        <button class="btn" data-action="mock-prev">← 上一题</button>
        <button class="btn" data-action="mock-flag">${m.flags[m.idx] ? '⚑ 已标记' : '⚑ 标记'}</button>
        <button class="btn btn-primary" data-action="mock-next">下一题 →</button>
      </div>
    </section>
  `;
}

// ===================== 5-MIN 15-Q MICRO-SPRINT =====================
function startMicroSprint() {
  cancelDrillAutoNext();
  cancelMockSubmitConfirm();
  stopMemoAutoPlay();
  stopWbP6Timer();
  clearConfirmGuard();

  const dueIds = getDueSrsIds(state.drillMastered, state.drillSrsMeta);
  const activeMistakes = getActiveMistakesMap();
  const mistakeIds = Object.values(activeMistakes)
    .slice()
    .sort((a, b) => (b.wrongCount || 1) - (a.wrongCount || 1))
    .map((m) => m.questionId);
  const uncertainIds = Object.keys(state.drillUncertain || {}).filter(
    (id) => state.drillUncertain[id] && !state.drillMastered[id]
  );
  const allP123Ids = [...BANK.part1, ...BANK.part2, ...BANK.part3].map((x) => x.id);
  const unseenIds = allP123Ids.filter((id) => !state.drillMastered[id]);

  let queue = buildMicroSprintQueue({
    dueIds,
    mistakeIds,
    uncertainIds,
    unseenIds,
    crossPartMap: BANK_CATALOG.crossPart,
    lookupQuestionById,
    shuffleFn: shuffle,
    size: 15,
  });

  // If user has mastered almost everything (<15 items), top up with shuffled P1–P3 review items
  if (queue.length < 15) {
    const existing = new Set(queue.map((q) => q.id));
    for (const id of shuffle(allP123Ids)) {
      if (queue.length >= 15) break;
      if (existing.has(id)) continue;
      const q = lookupQuestionById(id);
      if (q && ['p1', 'p2', 'p3'].includes(q.part)) {
        queue.push({ ...q, id: q.id || id, sprintTag: '🎯全库巩固', sprintTagType: 'new' });
        existing.add(id);
      }
    }
  }

  state.mode = 'sprint';
  state.sprint = {
    queue,
    idx: 0,
    selected: null,
    showZh: false,
    showHint: false,
    usedHint: false,
    startedAt: Date.now(),
    questionShownAt: Date.now(),
    correctCount: 0,
    wrongCount: 0,
    finished: queue.length === 0,
    lastOutcome: null,
  };
  render();
}

function advanceSprint(delta) {
  cancelDrillAutoNext();
  const sp = state.sprint;
  if (!sp.queue.length) return;
  if (delta < 0) {
    if (sp.idx <= 0) return;
    sp.idx -= 1;
    sp.selected = null;
    sp.showZh = false;
    sp.showHint = false;
    sp.usedHint = false;
    sp.lastOutcome = null;
    sp.questionShownAt = Date.now();
    render();
    return;
  }
  if (sp.idx + 1 >= sp.queue.length) {
    sp.finished = true;
    render();
    return;
  }
  sp.idx += 1;
  sp.selected = null;
  sp.showZh = false;
  sp.showHint = false;
  sp.usedHint = false;
  sp.lastOutcome = null;
  sp.questionShownAt = Date.now();
  render();
}

async function answerSprint(opt) {
  const sp = state.sprint;
  if (sp.selected !== null || sp.finished) return;
  cancelDrillAutoNext();
  const q = sp.queue[sp.idx];
  if (!q) return;

  sp.selected = opt;
  const ok = opt === q.answer;
  const elapsedMs = Math.max(0, Date.now() - (sp.questionShownAt || Date.now()));
  const usedHint = !!(sp.usedHint || sp.showZh || sp.showHint);
  const slowMs = q.part === 'p3' ? 18000 : 12000;
  const hesitant = elapsedMs >= slowMs;

  bumpDailyAll(1);
  if (ok) {
    sp.correctCount += 1;
    if (usedHint) {
      recordDrillSrs(q.id, 'hint');
      sp.lastOutcome = 'hint';
    } else if (hesitant) {
      recordDrillSrs(q.id, 'hesitant');
      sp.lastOutcome = 'hesitant';
    } else if (q.sprintTagType === 'due') {
      recordDrillSrs(q.id, 'due-pass');
      sp.lastOutcome = 'due-pass';
    } else {
      recordDrillSrs(q.id, 'cold-pass');
      sp.lastOutcome = 'pass';
    }
    // If this was a mistake item and answered cleanly without hint, apply 2-pass guard for stubborn mistakes
    if (!usedHint && q.sprintTagType === 'mistake') {
      const mRec = getActiveMistakesMap()[q.id];
      if (mRec) {
        if ((mRec.wrongCount || 1) >= 2 && !state.stubbornPassOnce[q.id]) {
          state.stubbornPassOnce[q.id] = true;
          recordDrillSrs(q.id, 'requeue-pass');
          sp.lastOutcome = 'stubborn-first';
        } else {
          removeMistakeDoc(q.id);
        }
      }
    }
  } else {
    sp.wrongCount += 1;
    recordDrillSrs(q.id, 'wrong');
    recordLocalMistake(q);
    sp.lastOutcome = 'wrong';
  }

  const shouldAutoNext = ok && !usedHint && !hesitant && state.drillAutoNext;
  state.drillAutoNextPending = shouldAutoNext;
  render();

  requestAnimationFrame(() => {
    const fb = document.querySelector('.one-screen-body .feedback');
    if (fb) {
      try { fb.scrollIntoView({ behavior: 'smooth', block: 'nearest' }); } catch {}
    }
  });

  if (shouldAutoNext) {
    const expectedIdx = sp.idx;
    sprintAutoNextTimer = setTimeout(() => {
      sprintAutoNextTimer = null;
      if (state.mode === 'sprint' && !state.sprint.finished && state.sprint.idx === expectedIdx && state.sprint.selected !== null) {
        advanceSprint(1);
      }
    }, 650);
  }

  if (canPersistPersonalData()) {
    try {
      await persistProgressDelta({ [`${q.part}Total`]: 1, [`${q.part}Correct`]: ok ? 1 : 0 });
      if (!ok) await saveMistakeDoc(q, false);
    } catch {
      // Offline fallback already saved locally
    }
  }
}

function renderSprint() {
  const sp = state.sprint;
  if (!sp.queue.length || sp.finished) {
    const total = sp.correctCount + sp.wrongCount;
    const acc = total ? Math.round((sp.correctCount / total) * 100) : 0;
    const elapsedSecs = Math.max(1, Math.round((Date.now() - (sp.startedAt || Date.now())) / 1000));
    const plan = getCountdownPlan();
    return `
      <section class="card stack-lg one-screen-card">
        <div class="sprint-summary">
          <div style="font-size:32px;">${acc >= 80 ? '🏆' : acc >= 60 ? '⚡' : '🔥'}</div>
          <strong style="font-size:18px;">5 分钟弱项微冲刺完成！</strong>
          <div class="muted">本局优先扫清了到期防遗忘、错题、不稳题与跨卷母词，今日配额已推进至 <strong>${plan.todayDone}/${plan.dailyTarget}</strong>。</div>
          <div class="sprint-summary-grid">
            <div class="kpi-box"><div class="kpi-lbl">答对 / 总题</div><div class="kpi-val" style="color:var(--success);">${sp.correctCount}/${total}</div></div>
            <div class="kpi-box"><div class="kpi-lbl">正确率</div><div class="kpi-val">${acc}%</div></div>
            <div class="kpi-box"><div class="kpi-lbl">用时</div><div class="kpi-val mono">${fmtClock(elapsedSecs)}</div></div>
          </div>
          <div class="row-gap" style="margin-top:6px;">
            <button class="btn btn-primary" data-action="sprint-restart">⚡ 再来 1 局 (15题)</button>
            <button class="btn" data-mode="drill">返回专项刷题</button>
            <button class="btn btn-soft" data-mode="stats">查看提分分析</button>
          </div>
        </div>
      </section>
    `;
  }

  const q = sp.queue[sp.idx];
  const done = sp.selected !== null;
  const ok = sp.selected === q.answer;
  const isStarred = isQuestionStarred(q.id);
  const isUncertainQ = !!state.drillUncertain[q.id] && !state.drillMastered[q.id];
  const pct = Math.round(((sp.idx + (done ? 1 : 0)) / sp.queue.length) * 100);
  const hasHintSource = !!(q.promptZh || q.clue);
  const hintActive = !!(sp.showZh || sp.showHint);

  let outcomeNote = '';
  if (done) {
    if (sp.lastOutcome === 'hint') outcomeNote = '🎲 看提示答对 → 留在 Box 0，下次裸考复测';
    else if (sp.lastOutcome === 'hesitant') outcomeNote = '⏱ 思考时间较长 → 记入 Box 1（12h 后再巩固）';
    else if (sp.lastOutcome === 'due-pass') outcomeNote = '⏰ 到期防遗忘复习通过 → 已晋级更稳固箱！';
    else if (sp.lastOutcome === 'stubborn-first') outcomeNote = '🛡️ 顽固错题第 1 次裸考通过 → 暂入 Box 1，再独立答对 1 次正式移出';
    else if (sp.lastOutcome === 'pass') outcomeNote = '✓ 裸考通过，已同步记入 SRS 与背诵进度';
    else if (sp.lastOutcome === 'wrong') outcomeNote = '✗ 已退回 Box 0 并收录错题本';
  }

  return `
    <section class="card stack-lg one-screen-card">
      <div class="sprint-banner">
        <div class="row-gap">
          <span>⚡ 5分钟弱项混刷</span>
          <span class="mono">${sp.idx + 1}/${sp.queue.length}</span>
          <span class="sprint-tag tag-${esc(q.sprintTagType || 'new')}">${esc(q.sprintTag || '冲刺')}</span>
        </div>
        <div class="row-gap">
          <span class="mono" style="color:var(--success);">✓${sp.correctCount}</span>
          ${sp.wrongCount ? `<span class="mono" style="color:var(--error);">✗${sp.wrongCount}</span>` : ''}
          <button class="btn btn-sm" data-mode="drill">退出</button>
        </div>
      </div>

      <div class="drill-progress-bar">
        <div class="drill-progress-fill" style="width:${pct}%"></div>
      </div>

      <div class="one-screen-body" id="sprint-swipe-body">
        <div class="subcard stack">
          <div class="row-between">
            <div class="row-gap">
              <span class="badge badge-muted">${esc(q.meta)}</span>
              ${renderSrsBadge(q.id)}
            </div>
          </div>
          ${q.part !== 'p2' ? `<div class="muted mobile-hide">${highlightNegationHtml(esc(q.instruction || ''))}</div>` : ''}
          <div class="${!done && q.promptZh ? `prompt-tappable ${sp.showZh ? 'hint-open' : ''}` : ''}" ${!done && q.promptZh ? 'data-action="sprint-toggle-zh" role="button" tabindex="0"' : ''}>
            <div class="prompt-text">${formatPromptHtml(q, done, sp.selected)}</div>
            ${!done && q.promptZh ? `<div class="prompt-hint-cue">${sp.showZh ? '💡 点题干收起提示' : '💡 实在想不出？点题干或底部 💡 看提示'}</div>` : ''}
          </div>
          ${done ? renderPromptZh(q.promptZh, false) : sp.showZh ? renderPromptZh(q.promptZh, true) : ''}
          ${q.clue && sp.showHint ? `<div class="muted">原书替换提示：<strong>${esc(q.clue)}</strong></div>` : ''}
        </div>

        <div class="opt-grid">
          ${(q.options || q._options || [])
            .map((o, i) => {
              let cls = 'opt-btn';
              if (done) {
                if (o === q.answer) cls += ' correct';
                else if (o === sp.selected) cls += ' wrong';
              }
              const synBadge = q.part === 'p2' && done && o !== q.answer ? '<span class="syn-tag">同义群</span>' : '';
              return `<button class="${cls}" data-spopt="${esc(o)}" data-spidx="${i}" ${done ? 'disabled' : ''}>
                <span class="opt-letter">${String.fromCharCode(65 + i)}</span>
                <span>${esc(o)}</span>
                ${synBadge}
              </button>`;
            })
            .join('')}
        </div>

        ${
          done
            ? `<div class="feedback ${ok ? 'ok' : 'bad'}" data-action="pause-autonext">
                 <strong>${ok ? '✓ 回答正确！' : '✗ 回答错误'}</strong> ${esc(q.explain)}
                 ${outcomeNote ? `<div style="margin-top:5px;font-size:12px;color:${ok && sp.lastOutcome !== 'hint' && sp.lastOutcome !== 'hesitant' ? 'var(--success)' : 'var(--warning)'};font-weight:600;">${outcomeNote}</div>` : ''}
                 ${renderCrossPartStrip(q.id)}
               </div>`
            : ''
        }
      </div>

      <div class="row-between one-screen-footer">
        <button class="btn" data-action="sprint-prev" ${sp.idx === 0 ? 'disabled' : ''}>←</button>
        <div class="footer-tools">
          <button class="btn btn-sm footer-tool-btn" data-action="sprint-speak" title="朗读英文 (R)">🔊</button>
          ${hasHintSource ? `<button class="btn btn-sm footer-tool-btn ${hintActive ? 'btn-soft' : ''}" data-action="sprint-footer-hint" title="查看提示 (H)">💡</button>` : ''}
          <button class="btn btn-sm footer-tool-btn btn-star ${isStarred ? 'starred' : ''}" aria-pressed="${isStarred ? 'true' : 'false'}" data-toggle-qstar="${esc(q.id)}" title="${isStarred ? '取消星标 (S)' : '星标重点 (S)'}">${isStarred ? '⭐' : '☆'}</button>
          <button class="btn btn-sm footer-tool-btn ${isUncertainQ ? 'btn-warn' : ''}" data-action="sprint-mark-uncertain" title="标为不稳 (U)">🎲</button>
        </div>
        <button class="btn btn-primary" style="flex:1;max-width:168px;" data-action="sprint-next">${sp.idx + 1 >= sp.queue.length ? '查看战报 →' : '下一题 →'}</button>
      </div>
    </section>
  `;
}

// ===================== MISTAKES, UNCERTAIN & DUE SRS =====================
function getUncertainItemsList() {
  return Object.keys(state.drillUncertain || {})
    .filter((id) => state.drillUncertain[id] && !state.drillMastered[id])
    .map((id) => lookupQuestionById(id))
    .filter(Boolean);
}

function getDueSrsItemsList() {
  return getDueSrsIds(state.drillMastered, state.drillSrsMeta)
    .map((id) => {
      const q = lookupQuestionById(id);
      if (!q) return null;
      const meta = state.drillSrsMeta?.[id] || { box: 1, day: 0 };
      return { ...q, _srsBox: meta.box || 1 };
    })
    .filter(Boolean);
}

function startUncertainRetest() {
  const items = getUncertainItemsList();
  if (!items.length) {
    state.mode = 'mistakes';
    render();
    return;
  }
  state.mode = 'mistakes';
  state.mistakeDrill = {
    active: true,
    mode: 'uncertain',
    queue: shuffle(items),
    idx: 0,
    selected: null,
    showZh: false,
    usedHint: false,
    showPassage: true,
    lastStatus: '',
  };
  render();
}

function startSrsDueRetest() {
  const items = getDueSrsItemsList();
  if (!items.length) {
    state.mode = 'mistakes';
    render();
    return;
  }
  state.mode = 'mistakes';
  state.mistakeDrill = {
    active: true,
    mode: 'srs-due',
    queue: items,
    idx: 0,
    selected: null,
    showZh: false,
    usedHint: false,
    showPassage: true,
    lastStatus: '',
  };
  render();
}

function renderCompactEmergencyRow(item, badgeText) {
  const qid = item.questionId || item.id;
  const open = !!state.mistakesOpenRows[qid];
  const promptPreview = item.part === 'p2' ? `${(item._options || []).join(' / ') || item.prompt}` : item.prompt;
  return `
    <div class="compact-emergency-row ${open ? 'is-open' : ''}" data-compact-row="${esc(qid)}" role="button" tabindex="0">
      <div class="compact-emergency-head">
        <span class="badge badge-muted" style="font-size:10.5px;">${esc(badgeText)}</span>
        <span class="compact-emergency-prompt">${esc(promptPreview)}</span>
        <span class="muted" style="font-size:11px;flex-shrink:0;">${open ? '收起' : '看答案'}</span>
      </div>
      ${
        open
          ? `<div class="compact-emergency-ans">
               ✓ 正解：${esc(item.answer)}
               ${item.explain ? `<div class="muted" style="font-weight:400;font-size:12px;margin-top:3px;">${esc(item.explain)}</div>` : ''}
             </div>`
          : ''
      }
    </div>
  `;
}

function renderMistakes() {
  const uncertainList = getUncertainItemsList();
  const dueList = getDueSrsItemsList();
  const activeMistakes = getActiveMistakesMap();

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
    const isDueMode = md.mode === 'srs-due';
    const itemZh = lookupPromptZh(item.questionId);
    const markedUncertain = !!state.drillUncertain[item.questionId];
    const isStarred = isQuestionStarred(item.questionId);

    // For Part IV mistakes/uncertain/due items, look up source passage so user can answer with passage!
    const p4Hit = item.part === 'p4' ? findPart4ByQuestionId(item.questionId) : null;
    const p4PassageBoxHtml = p4Hit
      ? `<div class="wb-card">
           <div class="row-between">
             <strong style="font-size:13.5px;">📖 ${esc(p4Hit.passage.title)}</strong>
             <button class="btn btn-sm" data-action="md-toggle-passage">${md.showPassage ? '收起原文' : '展开原文'}</button>
           </div>
           ${
             md.showPassage
               ? `<div class="wb-source-box">
                    ${p4Hit.passage.paragraphs
                      .map(
                        (para, pi) =>
                          `<p class="para ${done && pi === p4Hit.q.evidence_para ? 'hl' : ''}" style="margin:0 0 8px;">${esc(para)}</p>`
                      )
                      .join('')}
                  </div>`
               : ''
           }
         </div>`
      : '';

    let fbHeadline = md.lastStatus || '';
    if (done && !fbHeadline) {
      if (isDueMode) {
        if (ok && !md.usedHint) fbHeadline = '⏰ 到期复习通过！已晋级至更稳固 SRS 箱';
        else if (ok && md.usedHint) fbHeadline = '🎲 看提示答对 → 退回 Box 0 待巩固，下次裸考通过再晋级';
        else fbHeadline = '✗ 复习遗忘 → 已重置回 Box 0 并记入错题本';
      } else if (isUncertainMode) {
        if (ok && !md.usedHint) fbHeadline = '🎯 裸考复测通过！已晋级至 Box 2 巩固箱';
        else if (ok && md.usedHint) fbHeadline = '🎲 答对了，但看了中文提示 → 保留在 Box 0，下次不看提示答对即可毕业';
        else fbHeadline = '✗ 复测失手（保留在 Box 0 并收录错题本）';
      } else {
        if (ok && !md.usedHint) fbHeadline = '✓ 裸考通过（已从错题本移出并晋级 Box 2）！';
        else if (ok && md.usedHint) fbHeadline = '🎲 看提示答对 → 暂保留在错题本与 Box 0，不看提示再答对即可移出';
        else fbHeadline = '✗ 仍需巩固（继续保留）';
      }
    }

    const modeBadgeText = isDueMode
      ? '⏰ 到期防遗忘'
      : isUncertainMode
      ? '🎲 裸考复测'
      : '错题重刷';
    const modeBadgeStyle = isDueMode
      ? 'background:var(--primary-soft);color:var(--primary);'
      : isUncertainMode
      ? 'background:var(--warning-soft);color:var(--warning);'
      : '';

    return `
      <section class="card stack-lg one-screen-card">
        <div class="row-between">
          <div class="row-gap">
            <span class="badge" style="${modeBadgeStyle}">
              ${modeBadgeText} ${md.idx + 1}/${md.queue.length} · ${esc(item.meta)}
            </span>
            ${item.wrongCount >= 2 && !isUncertainMode && !isDueMode ? `<span class="badge" style="background:var(--error-soft);color:var(--error);">错 ${item.wrongCount} 次 · 需连对 2 次</span>` : ''}
          </div>
          <button class="btn btn-sm" data-action="md-exit">返回列表</button>
        </div>

        <div class="one-screen-body" id="md-swipe-body">
          ${p4PassageBoxHtml}
          <div class="subcard stack">
            <div class="${!done && itemZh ? `prompt-tappable ${md.showZh ? 'hint-open' : ''}` : ''}" ${!done && itemZh ? 'data-action="toggle-md-zh" role="button" tabindex="0"' : ''}>
              <div class="prompt-text">${formatPromptHtml(item, done, md.selected)}</div>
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
                const synBadge = item.part === 'p2' && done && o !== item.answer ? '<span class="syn-tag">同义群</span>' : '';
                return `<button class="${cls}" data-mdopt="${esc(o)}" data-mdidx="${i}" ${done ? 'disabled' : ''}>
                  <span class="opt-letter">${String.fromCharCode(65 + i)}</span>
                  <span>${esc(o)}</span>
                  ${synBadge}
                </button>`;
              })
              .join('')}
          </div>

          ${
            done
              ? `<div class="feedback ${ok ? 'ok' : 'bad'}">
                   <strong>${esc(fbHeadline)}</strong> ${esc(item.explain)}
                   ${renderCrossPartStrip(item.questionId)}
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
          <button class="btn" data-action="md-prev" ${md.idx === 0 ? 'disabled' : ''}>←</button>
          <div class="footer-tools">
            <button class="btn btn-sm footer-tool-btn" data-action="md-speak" title="朗读英文 (R)">🔊</button>
            ${itemZh ? `<button class="btn btn-sm footer-tool-btn ${md.showZh ? 'btn-soft' : ''}" data-action="toggle-md-zh" title="中文提示 (H)">💡</button>` : ''}
            <button class="btn btn-sm footer-tool-btn btn-star ${isStarred ? 'starred' : ''}" aria-pressed="${isStarred ? 'true' : 'false'}" data-toggle-qstar="${esc(item.questionId)}" title="${isStarred ? '取消星标' : '星标重点'}">${isStarred ? '⭐' : '☆'}</button>
            <button class="btn btn-sm footer-tool-btn ${markedUncertain ? 'btn-warn' : ''}" data-action="md-mark-uncertain" title="标为不稳 (U)">🎲</button>
          </div>
          <button class="btn btn-primary" style="flex:1;max-width:168px;" data-action="md-next">${isDueMode ? '下一道到期 →' : isUncertainMode ? '下一道复测 →' : '下一道错题 →'}</button>
        </div>
      </section>
    `;
  }

  const list = Object.values(activeMistakes).sort((a, b) => (b.wrongCount || 1) - (a.wrongCount || 1));
  const compact = state.mistakesCompactMode;

  const emergencyBarHtml = `
    <section class="card">
      <div class="row-between">
        <div class="row-gap">
          <strong style="font-size:14.5px;">急救复测中心</strong>
          <span class="badge badge-muted">到期 ${dueList.length} · 不稳 ${uncertainList.length} · 错题 ${list.length}</span>
        </div>
        <div class="row-gap">
          <button class="btn btn-sm ${compact ? 'btn-soft' : ''}" data-action="toggle-emergency-compact">🚑 ${compact ? '退出精简视图' : '考前急救精简视图'}</button>
          <button class="btn btn-sm btn-primary" data-action="start-sprint">⚡ 5分钟混刷</button>
        </div>
      </div>
    </section>
  `;

  const duePanelHtml = dueList.length
    ? `<section class="card stack-lg" style="border-color:var(--primary);">
         <div class="row-between">
           <div>
             <h2 style="margin:0;font-size:16px;">⏰ 今日到期防遗忘（共 ${dueList.length} 题）</h2>
             <div class="muted">4 天压缩艾宾浩斯复习窗口：Box 1（12h）→ Box 2（48h）→ Box 3（考场锁定）</div>
           </div>
           <button class="btn btn-primary btn-sm" data-action="srs-due-start">⏰ 开始到期复习</button>
         </div>
         ${
           compact
             ? `<div class="compact-emergency-grid">${dueList.map((u) => renderCompactEmergencyRow(u, `Box ${u._srsBox}`)).join('')}</div>`
             : `<div class="stack">
                  ${dueList
                    .slice(0, 20)
                    .map(
                      (u) => `
                    <div class="subcard stack">
                      <div class="row-between">
                        <div class="row-gap">
                          <span class="srs-pill box-${u._srsBox}">⏰ Box ${u._srsBox}</span>
                          <span class="badge badge-muted">${esc(u.meta)}</span>
                        </div>
                        <button class="btn btn-sm" data-mspeak="${esc(u.questionId)}" title="朗读英文">🔊</button>
                      </div>
                      <div style="font-weight:600;font-size:14px;">${esc(u.prompt)}</div>
                    </div>`
                    )
                    .join('')}
                  ${dueList.length > 20 ? `<div class="muted" style="text-align:center;">其余 ${dueList.length - 20} 题点击「⏰ 开始到期复习」或开启「🚑 考前急救精简视图」全部查看</div>` : ''}
                </div>`
         }
       </section>`
    : '';

  const visibleUncertain = compact || state.mistakesShowAllUncertain ? uncertainList : uncertainList.slice(0, 30);
  const uncertainPanelHtml = uncertainList.length
    ? `<section class="card stack-lg" style="border-color:var(--warning);">
         <div class="row-between">
           <div>
             <h2 style="margin:0;font-size:16px;">🎲 蒙对 / 看提示 · 待裸考复测（共 ${uncertainList.length} 题）</h2>
             <div class="muted">不看任何提示独立答对 1 次即晋级 Box 2，防考场「虚假掌握」丢分</div>
           </div>
           <button class="btn btn-warn btn-sm" data-action="uncertain-start">🎲 开始裸考复测</button>
         </div>
         ${
           compact
             ? `<div class="compact-emergency-grid">${uncertainList.map((u) => renderCompactEmergencyRow(u, `🎲 ${u.part.toUpperCase()}`)).join('')}</div>`
             : `<div class="stack">
                  ${visibleUncertain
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
                  ${
                    uncertainList.length > 30 && !state.mistakesShowAllUncertain
                      ? `<div style="text-align:center;"><button class="btn btn-sm" data-action="uncertain-show-all">展开全部 ${uncertainList.length} 题（当前显示前 30 题）</button></div>`
                      : ''
                  }
                </div>`
         }
       </section>`
    : '';

  const guestSyncPrompt = isCloudEnabled && !state.user
    ? `<div class="alert-banner">
         <span>当前未登录：错题已自动保存在本机（断网/刷新均不丢失）；登录 Google 账号可跨手机与 iPad 自动云端同步。</span>
         <button class="btn btn-primary btn-sm" data-action="signin">Google 登录同步</button>
       </div>`
    : '';

  return `
    ${emergencyBarHtml}
    ${duePanelHtml}
    ${uncertainPanelHtml}
    <section class="card stack-lg">
      <div class="row-between">
        <div>
          <h2 style="margin:0;font-size:16px;">${isCloudEnabled && state.user ? '云端' : '本地'}错题急救本（共 ${list.length} 题）</h2>
          <div class="muted">单次错题裸考答对 1 次移出；高频错题（≥2次）需独立冷测通过 2 次防伪掌握</div>
        </div>
        <button class="btn btn-primary btn-sm" data-action="md-start" ${list.length ? '' : 'disabled'}>开始错题重刷</button>
      </div>
      ${guestSyncPrompt}
      ${
        !list.length
          ? '<div class="subcard muted" style="text-align:center;padding:24px;">目前没有未消化的错题！去刷题或做 1 套 70 分模考检验一下吧。</div>'
          : compact
          ? `<div class="compact-emergency-grid">${list.map((m) => renderCompactEmergencyRow(m, `错${m.wrongCount || 1}次 · ${(m.part || '').toUpperCase()}`)).join('')}</div>`
          : `<div class="stack">
              ${list
                .map((m) => {
                  const isStar = isQuestionStarred(m.questionId);
                  return `
                <div class="subcard stack">
                  <div class="row-between">
                    <span class="badge badge-muted">${esc(m.meta)} · 错 ${m.wrongCount || 1} 次</span>
                    <div class="row-gap">
                      <button class="btn btn-sm" data-mspeak="${esc(m.questionId)}" title="朗读英文">🔊</button>
                      <button class="btn btn-sm btn-star ${isStar ? 'starred' : ''}" aria-pressed="${isStar ? 'true' : 'false'}" data-toggle-qstar="${esc(m.questionId)}" title="${isStar ? '取消星标' : '星标重点'}">${isStar ? '⭐' : '☆'}</button>
                      <button class="btn btn-sm" data-del-mistake="${esc(m.questionId)}">移出</button>
                    </div>
                  </div>
                  <div style="font-weight:600;font-size:14.5px;">${esc(m.prompt)}</div>
                  ${renderPromptZh(lookupPromptZh(m.questionId), false)}
                  <div class="muted"><strong>正解：${esc(m.answer)}</strong> · ${esc(m.explain)}</div>
                </div>`;
                })
                .join('')}
            </div>`
      }
    </section>
  `;
}

function buildProficiencyPayload() {
  const drillMasteredIds = Object.keys(state.drillMastered || {}).filter((k) => state.drillMastered[k]);
  const drillUncertainIds = Object.keys(state.drillUncertain || {}).filter(
    (k) => state.drillUncertain[k] && !state.drillMastered[k]
  );
  const memoMasteredIds = Object.keys(state.memo.mastered || {}).filter((k) => state.memo.mastered[k]);
  const memoStarredIds = Object.keys(state.memo.starred || {}).filter((k) => state.memo.starred[k]);
  const p5ActiveIds = Object.keys(state.subjActive?.p5 || {}).filter((k) => state.subjActive.p5[k]);
  const p6ActiveIds = Object.keys(state.subjActive?.p6 || {}).filter((k) => state.subjActive.p6[k]);
  const drillSrsDueCount = getDueSrsIds(state.drillMastered, state.drillSrsMeta).length;

  const activeMistakes = getActiveMistakesMap();
  const mistakeTimestamps = {};
  const mistakes = Object.values(activeMistakes).map((m) => {
    const ts = m.updatedAt?.seconds ? m.updatedAt.seconds * 1000 : Number(m.updatedAtMs || 0);
    if (ts > 0) mistakeTimestamps[m.questionId] = Math.trunc(ts);
    return {
      questionId: m.questionId,
      part: m.part,
      meta: m.meta,
      prompt: m.prompt,
      answer: m.answer,
      wrongCount: m.wrongCount || 1,
    };
  });
  const recentAttempts = (state.examAttempts || []).slice(0, 30);
  const examAttemptTimestamps = recentAttempts.map((a) =>
    a.createdAt?.seconds ? Math.trunc(a.createdAt.seconds * 1000) : 0
  );
  const examAttempts = recentAttempts.map((a) => ({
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
  const todayDoneCount = state.dailyAll?.date === t ? Number(state.dailyAll.count || 0) : memoDailyCount;
  const daysToExam = getCountdownPlan().daysLeft;
  const p = state.progress;
  const signature = [
    p.p1Correct, p.p1Total, p.p2Correct, p.p2Total,
    p.p3Correct, p.p3Total, p.p4Correct, p.p4Total,
    drillMasteredIds.length, drillUncertainIds.length, drillSrsDueCount,
    memoMasteredIds.length, memoStarredIds.length,
    p5ActiveIds.length, p6ActiveIds.length,
    mistakes.length, mistakes.reduce((a, m) => a + (m.wrongCount || 1), 0),
    examAttempts.length, memoDailyCount, todayDoneCount, daysToExam,
  ].join('|');

  return {
    signature,
    payload: {
      progress: state.progress,
      drillMasteredIds,
      drillUncertainIds,
      drillSrsDueCount,
      memoMasteredIds,
      memoStarredIds,
      p5ActiveIds,
      p6ActiveIds,
      daysToExam,
      todayDoneCount,
      mistakes,
      mistakeTimestamps,
      examAttempts,
      examAttemptTimestamps,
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

function openSubjectiveWorkbench(tab = 'p5') {
  cancelDrillAutoNext();
  cancelMockSubmitConfirm();
  stopMemoAutoPlay();
  state.mode = 'memo';
  state.memo.secId = tab === 'p6' ? 'part6' : 'part5';
  state.memo.grpId = 'all';
  state.memo.query = '';
  state.memo.viewMode = 'workbench';
  state.memo.wbTab = tab === 'p6' ? 'p6' : 'p5';
  saveMemoPrefs();
  render();
}

function executeSmartAction(act) {
  if (!act || !act.type) return;
  cancelDrillAutoNext();
  cancelMockSubmitConfirm();
  stopMemoAutoPlay();
  stopWbP6Timer();
  clearConfirmGuard();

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
  } else if (act.type === 'workbench') {
    openSubjectiveWorkbench(act.tab === 'p6' || act.secId === 'part6' ? 'p6' : 'p5');
  } else if (act.type === 'memo') {
    if ((act.secId === 'part5' || act.secId === 'part6') && (act.workbench || String(act.label || '').includes('实战'))) {
      openSubjectiveWorkbench(act.secId === 'part6' ? 'p6' : 'p5');
    } else {
      state.mode = 'memo';
      if (act.secId) state.memo.secId = act.secId;
      state.memo.grpId = 'all';
      state.memo.query = '';
      state.memo.fcScopeKey = '';
      saveMemoPrefs();
      render();
    }
  } else if (act.type === 'mock') {
    state.mode = 'mock';
    if (!state.mock.questions.length) initMockExam();
    else render();
  } else if (act.type === 'srs-due') {
    startSrsDueRetest();
  } else if (act.type === 'sprint') {
    startMicroSprint();
  } else if (act.type === 'uncertain-retest') {
    startUncertainRetest();
  } else if (act.type === 'mistake-hardest') {
    const list = Object.values(getActiveMistakesMap());
    state.mode = 'mistakes';
    if (list.length) {
      const queue = list
        .slice()
        .sort((a, b) => (b.wrongCount || 1) - (a.wrongCount || 1))
        .map((m) => ({
          ...m,
          _options: lookupOptionsForMistake(m),
        }));
      state.mistakeDrill = {
        active: true,
        mode: 'mistakes',
        queue,
        idx: 0,
        selected: null,
        showZh: false,
        usedHint: false,
        showPassage: true,
        lastStatus: '',
      };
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
    : '<div class="subcard muted" style="text-align:center;">🎉 各板块熟练度已全面达标！保持考前每天 1 套 70 分模考维持手感即可。</div>';

  const partsHtml = report.parts
    .map((pt) => {
      const detailLeft =
        pt.kind === 'objective'
          ? `掌握 ${pt.mastered}/${pt.total} (${pt.coveragePct}%) · 正确率 ${pt.answered ? `${pt.accPct}%` : '--'}${
              pt.mistakeCount ? ` · 错 ${pt.mistakeCount}` : ''
            }${pt.uncertainCount ? ` · 不稳 ${pt.uncertainCount}` : ''}`
          : `背诵 ${pt.mastered}/${pt.total} (${pt.coveragePct}%) · 实战工坊 ${pt.activeMastered || 0}/${pt.activeTotal || pt.total}`;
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

  const imrdSkills = Array.isArray(report.imrdSkills) ? report.imrdSkills : [];
  const imrdHtml = imrdSkills.length
    ? `<div class="stack">
         <div class="row-between">
           <h3 style="margin:2px 0 0;font-size:15px;">🧭 Part IV 学术阅读 IMRD 题型诊断（7 维）</h3>
           <button class="btn btn-sm" data-smart-act="${esc(JSON.stringify({ type: 'reading', readingIdx: 0 }))}">去刷 Part IV →</button>
         </div>
         <div class="imrd-grid">
           ${imrdSkills
             .map((sk) => {
               const started = sk.mastered > 0 || sk.uncertain > 0 || sk.mistakes > 0;
               const lvl = !started
                 ? 'level-unstarted'
                 : sk.mistakes > 0 && sk.accPct < 60
                 ? 'level-danger'
                 : sk.accPct >= 80 && sk.mastered === sk.total
                 ? 'level-strong'
                 : sk.accPct >= 60
                 ? 'level-growing'
                 : 'level-weak';
               const rightMeta = !started
                 ? '未刷'
                 : sk.mistakes
                 ? `错 ${sk.mistakes}`
                 : sk.uncertain
                 ? `不稳 ${sk.uncertain}`
                 : `${sk.accPct}%`;
               return `
                 <div class="imrd-chip ${lvl}">
                   <span class="imrd-chip-name">${esc(sk.label)}</span>
                   <span class="imrd-chip-meta">
                     <span>${sk.mastered}/${sk.total}</span>
                     <span>${esc(rightMeta)}</span>
                   </span>
                 </div>`;
             })
             .join('')}
         </div>
       </div>`
    : '';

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
         <div class="kpi-box"><div class="kpi-lbl">最新模考</div><div class="kpi-val">${mi.latestScore}/70</div></div>
         <div class="kpi-box"><div class="kpi-lbl">最高分</div><div class="kpi-val" style="color:var(--success);">${mi.bestScore}/70</div></div>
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
    : '<div class="subcard muted" style="text-align:center;">还没有保存过的限时模考记录。</div>';

  const resetArmed = state.confirmGuardKey === 'reset-progress';

  return `
    <section class="card stack-lg">
      <div class="row-between">
        <div>
          <h2 style="margin:0;font-size:16px;">后台智能熟练度分析</h2>
          <div class="muted">综合分值/分钟提分 ROI、SRS 防遗忘、主观工坊实战与 IMRD 能力实时诊断</div>
        </div>
        <div class="row-gap">
          <span class="badge ${report.engine === 'server' ? '' : 'badge-muted'}">${engineLabel}</span>
          <button class="btn btn-sm" data-action="refresh-proficiency">🔄 刷新诊断</button>
          ${canPersistPersonalData() ? `<button class="btn btn-sm ${resetArmed ? 'btn-danger' : ''}" data-action="reset-progress">${resetArmed ? '确认清零?' : '清零正确率'}</button>` : ''}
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
            <div class="prof-metric-sub">主观实战 P5:${t.p5ActiveMastered || 0}/${t.p5ActiveTotal || 24} · P6:${t.p6ActiveMastered || 0}/${t.p6ActiveTotal || 5}</div>
          </div>
          <div class="prof-metric">
            <div class="prof-metric-lbl">真掌握覆盖</div>
            <div class="prof-metric-val">${t.objMastered}<span class="muted" style="font-size:12px;">/${t.objTotal}</span></div>
            <div class="prof-metric-sub">覆盖 ${t.objCoveragePct}%${t.srsDueCount ? ` · <strong style="color:var(--primary);">到期 ${t.srsDueCount}</strong>` : ''}${t.uncertainCount ? ` · <strong style="color:var(--warning);">不稳 ${t.uncertainCount}</strong>` : ''}</div>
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
          <span class="muted" style="font-size:12px;">按单位时间提分 ROI 实时排序</span>
        </div>
        <div class="stack">${recsHtml}</div>
      </div>

      <div class="stack">
        <h3 style="margin:2px 0 0;font-size:15px;">📊 六大题型熟练度诊断（Part I–VI 全卷）</h3>
        <div class="stat-grid">${partsHtml}</div>
      </div>

      ${imrdHtml}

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
          <h3 style="margin:4px 0 0;font-size:15px;">📈 历史 70 分限时模考记录</h3>
          <button class="btn btn-primary btn-sm" data-mode="mock">去测 1 套 70 分模考</button>
        </div>
        ${mockInsightBar}
        ${attemptsHtml}
      </div>
    </section>
  `;
}

function getMemoActiveSection() {
  if (state.memo.secId === '__starred__') {
    const items = getStarredMemoItems();
    return {
      id: '__starred__',
      shortLabel: '⭐ 重点星标',
      title: '⭐ 我的考前重点星标夹',
      tip: '点击任意刷题或背诵卡片上的「☆」即可收藏到这里，考前 5 分钟专攻最容易忘的硬骨头。',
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

  const cdPill = document.querySelector('.countdown-pill');
  if (cdPill) {
    const plan = getCountdownPlan();
    cdPill.textContent = plan.label;
    cdPill.classList.toggle('is-met', plan.pct >= 100 && plan.dailyTarget > 0);
    cdPill.classList.toggle('is-urgent', plan.daysLeft <= 1 && !(plan.pct >= 100 && plan.dailyTarget > 0));
  }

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
  const item = lookupMemoCard(q[0].id);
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
      }, 2000);
    };
    if (frontEn) speakEnglish(frontEn, afterFront);
    else memoAutoPlayTimer = setTimeout(afterFront, 1200);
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
  acquireMemoWakeLock();
  const runId = memoAutoPlayRunId;
  render();
  memoAutoPlayTimer = setTimeout(() => stepMemoAutoPlay(runId), 250);
}

// ===================== SUBJECTIVE ACTIVE WORKBENCH (PART V & VI) =====================
function markSubjActive(partKey, itemId) {
  if (!itemId || !['p5', 'p6'].includes(partKey)) return;
  const already = !!state.subjActive[partKey][itemId];
  state.subjActive[partKey][itemId] = true;
  state.memo.mastered[itemId] = true;
  if (!already) {
    bumpMemoDailyCount(1);
  }
  saveSubjActive(state.subjActive, false);
  saveMemoMastered(state.memo.mastered, true);
}

function renderP5LintHtml(item, draft) {
  const lint = lintParaphrase(item.front, draft);
  const wcCls = lint.wordCount === 0 ? '' : lint.wordCount >= 5 ? 'is-ok' : 'is-bad';
  const copyCls = lint.wordCount === 0 ? '' : lint.verbatimRuns.length === 0 ? 'is-ok' : 'is-bad';
  const shiftCls = lint.wordCount < 5 ? '' : lint.lexicalShiftPct >= 30 ? 'is-ok' : 'is-warn';
  const passCls = lint.wordCount === 0 ? '' : lint.pass ? 'is-ok' : 'is-warn';
  const alreadyDone = !!state.subjActive.p5[item.id];

  return `
    <div class="redline-grid">
      <div class="redline-pill ${wcCls}"><span>词数</span><strong class="mono">${lint.wordCount} 词</strong></div>
      <div class="redline-pill ${copyCls}"><span>≥3词连抄</span><strong class="mono">${lint.verbatimRuns.length} 处</strong></div>
      <div class="redline-pill ${shiftCls}"><span>实词替换</span><strong class="mono">${lint.lexicalShiftPct}%</strong></div>
      <div class="redline-pill ${passCls}"><span>质检状态</span><strong>${lint.pass ? '✓ 达标' : '待完善'}</strong></div>
    </div>
    ${lint.wordCount > 0 ? `<div class="lint-preview">${lint.highlightedHtml}</div>` : ''}
    <div class="muted" style="font-size:12.5px;">${lint.feedback.map((f) => `<div>• ${esc(f)}</div>`).join('')}</div>
    ${
      lint.pass
        ? `<div class="row-between" style="gap:8px;">
             <span style="font-size:12.5px;color:var(--success);font-weight:700;">${alreadyDone ? '✓ 本句已计入 Part V 主动实战！' : '🎯 红线质检通过！登记即可计入 Part V 主动实战分'}</span>
             <button class="btn btn-sm btn-success" data-action="wb-p5-complete">${alreadyDone ? '✓ 已登记 · 下一句 →' : '✓ 登记本句通关'}</button>
           </div>`
        : ''
    }
  `;
}

function renderP6LintHtml(pair, draft) {
  const sourceText = pair.passage ? pair.passage.paragraphs : '';
  const res = lintSummary(sourceText, draft);
  const wcCls =
    res.wordCount === 0
      ? ''
      : res.wcStatus === 'ok'
      ? 'is-ok'
      : res.wcStatus === 'edge'
      ? 'is-warn'
      : 'is-bad';
  const wcNote =
    res.wordCount === 0
      ? '0/115–135'
      : res.wcStatus === 'ok'
      ? `${res.wordCount} 最佳`
      : res.wcStatus === 'edge'
      ? `${res.wordCount} 边缘`
      : `${res.wordCount} 越界`;
  const paraCls = res.wordCount === 0 ? '' : !res.hasMultiParagraph ? 'is-ok' : 'is-bad';
  const subjCls = res.wordCount === 0 ? '' : res.subjectiveHits.length === 0 ? 'is-ok' : 'is-bad';
  const copyCls = res.wordCount === 0 ? '' : res.verbatimRuns.length === 0 ? 'is-ok' : 'is-bad';
  const essayId = pair.essay?.id || `p6_passage_${pair.passageIdx}`;
  const alreadyDone = !!state.subjActive.p6[essayId];

  return `
    <div class="redline-grid">
      <div class="redline-pill ${wcCls}"><span>① 100–150词</span><strong class="mono">${esc(wcNote)}</strong></div>
      <div class="redline-pill ${paraCls}"><span>② 单自然段</span><strong>${res.hasMultiParagraph ? '✗ 已分段' : '✓ 单段'}</strong></div>
      <div class="redline-pill ${subjCls}"><span>③ 禁主观词</span><strong>${res.subjectiveHits.length ? `✗ ${esc(res.subjectiveHits.slice(0, 2).join(','))}` : '✓ 客观'}</strong></div>
      <div class="redline-pill ${copyCls}"><span>④ 禁≥4词连抄</span><strong>${res.verbatimRuns.length ? `✗ ${res.verbatimRuns.length} 处` : '✓ 无连抄'}</strong></div>
    </div>
    <div class="muted" style="font-size:12px;">
      学术引述动词 (${res.reportingVerbsFound.length})：<strong>${res.reportingVerbsFound.length ? esc(res.reportingVerbsFound.join(', ')) : '暂未检测到（建议用 examine / reveal / indicate / highlight / emphasize）'}</strong>
    </div>
    ${res.wordCount > 0 ? `<div class="lint-preview">${res.highlightedHtml}</div>` : ''}
    ${
      res.pass
        ? `<div class="row-between" style="gap:8px;">
             <span style="font-size:12.5px;color:var(--success);font-weight:700;">${alreadyDone ? '✓ 本篇已计入 Part VI 主动实战！' : '🏆 四条考场红线全部通过！'}</span>
             <button class="btn btn-sm btn-success" data-action="wb-p6-essay-pass">${alreadyDone ? '✓ 已通关' : '✓ 登记本篇实战通关'}</button>
           </div>`
        : ''
    }
  `;
}

function renderMemoWorkbenchHtml() {
  const m = state.memo;
  const p5DoneCnt = PART5_SENTENCES.filter((it) => !!state.subjActive.p5[it.id]).length;
  const p6Targets = [...PART6_PAIRED.templates, ...PART6_PAIRED.essays.map((e) => e.essay).filter(Boolean)];
  const p6DoneCnt = p6Targets.filter((it) => !!state.subjActive.p6[it.id]).length;

  const topTabs = `
    <div class="wb-tabs">
      <button class="pill ${m.wbTab === 'p5' ? 'active' : ''}" data-wb-tab="p5">✍️ Part V 改写实战 (${p5DoneCnt}/${PART5_SENTENCES.length})</button>
      <button class="pill ${m.wbTab === 'p6' ? 'active' : ''}" data-wb-tab="p6">📝 Part VI 摘要实战 (${p6DoneCnt}/${p6Targets.length})</button>
    </div>
  `;

  if (m.wbTab === 'p5') {
    if (!PART5_SENTENCES.length) {
      return `${topTabs}<div class="wb-card muted">暂无 Part V 改写句子数据。</div>`;
    }
    const idx = ((m.wbP5Idx % PART5_SENTENCES.length) + PART5_SENTENCES.length) % PART5_SENTENCES.length;
    const item = PART5_SENTENCES[idx];
    const cloze = buildPart5PivotCloze(item, PART5_SENTENCES);
    const isActiveDone = !!state.subjActive.p5[item.id];
    const selOpts = PART5_SENTENCES.map(
      (it, i) => `<option value="${i}" ${i === idx ? 'selected' : ''}>${state.subjActive.p5[it.id] ? '✓ ' : ''}${i + 1}. ${esc(it.tag)}</option>`
    ).join('');

    const navBar = `
      <div class="row-between">
        <div class="wb-tabs">
          <button class="pill ${m.wbP5Mode === 'cloze' ? 'active' : ''}" data-p5-mode="cloze">⚡ 手机核心词填空</button>
          <button class="pill ${m.wbP5Mode === 'rewrite' ? 'active' : ''}" data-p5-mode="rewrite">✍️ 整句改写自测</button>
        </div>
        <div class="row-gap">
          <button class="btn btn-sm" data-action="wb-p5-prev">←</button>
          <select class="select-box" id="wb-p5-sel" aria-label="选择 Part V 改写句">${selOpts}</select>
          <button class="btn btn-sm" data-action="wb-p5-next">→</button>
        </div>
      </div>
    `;

    if (m.wbP5Mode === 'cloze') {
      const blanks = cloze.blanks || [];
      const bStates = m.wbP5Blanks || {};
      const allFilled = blanks.length > 0 && blanks.every((b) => bStates[b.idx]?.ok);
      let activeIdx = m.wbP5ActiveBlank;
      if (!blanks[activeIdx] || bStates[activeIdx]?.ok) {
        const firstOpen = blanks.find((b) => !bStates[b.idx]?.ok);
        activeIdx = firstOpen ? firstOpen.idx : 0;
      }
      const activeBlank = blanks[activeIdx] || null;

      // Replace maskedTargetHtml slots cleanly with interactive buttons reflecting current state
      const enhancedClozeHtml = cloze.maskedTargetHtml.replace(
        /<span class="cloze-slot" data-blank-idx="(\d+)" data-from="([^"]*)">[^<]*<\/span>/g,
        (_full, idxStr, fromAttr) => {
          const bi = Number(idxStr);
          const st = bStates[bi];
          if (st?.ok) {
            return `<button type="button" class="cloze-slot filled" data-p5-slot="${bi}">${esc(st.chosen)}</button>`;
          }
          if (st && !st.ok) {
            return `<button type="button" class="cloze-slot wrong active" data-p5-slot="${bi}">(${bi + 1}) ${esc(st.chosen)} ✗</button>`;
          }
          return `<button type="button" class="cloze-slot ${bi === activeIdx && !allFilled ? 'active' : ''}" data-p5-slot="${bi}">(${bi + 1}) 替「${fromAttr}」</button>`;
        }
      );

      return `
        ${topTabs}
        ${navBar}
        <div class="wb-card">
          <div class="row-between">
            <div class="row-gap">
              <span class="badge badge-muted">${esc(item.tag)}</span>
              ${isActiveDone ? '<span class="badge" style="background:var(--success-soft);color:var(--success);">✓ 已实战通关</span>' : ''}
            </div>
            <div class="row-gap">
              <button class="btn btn-sm" data-action="wb-p5-speak" title="朗读范句">🔊</button>
              <button class="btn btn-sm" data-action="wb-p5-reveal-cloze">翻开答案</button>
              <button class="btn btn-sm" data-action="wb-p5-reset-cloze">重练本句</button>
            </div>
          </div>

          <div>
            <div class="muted" style="font-size:12px;margin-bottom:4px;">原句（注意被替换的核心词）：</div>
            <div class="wb-source-box">${esc(item.front)}</div>
          </div>

          <div>
            <div class="muted" style="font-size:12px;margin-bottom:4px;">点击下方空位并选择对应的学术改写词：</div>
            <div class="cloze-inline">${enhancedClozeHtml}</div>
          </div>

          ${
            blanks.length === 0
              ? `<div class="subcard stack">
                   <div class="muted">本句暂无预设单点词靶，可直接切换到「整句改写自测」练习并通过查重红线。</div>
                   <div><button class="btn btn-primary btn-sm" data-p5-mode="rewrite">前往整句改写自测 →</button></div>
                 </div>`
              : !allFilled && activeBlank
              ? `<div class="stack">
                   <div class="muted" style="font-size:12.5px;">
                     当前空位 <strong>(${activeBlank.idx + 1})</strong> · 替换原词 <strong style="color:var(--primary);">「${esc(activeBlank.from)}」</strong>：
                     ${bStates[activeBlank.idx] && !bStates[activeBlank.idx].ok ? '<span style="color:var(--error);font-weight:600;">再试一次！</span>' : ''}
                   </div>
                   <div class="cloze-choices">
                     ${activeBlank.choices
                       .map(
                         (c) => `<button type="button" class="btn" data-p5-choice="${esc(c)}" data-p5-bidx="${activeBlank.idx}">${esc(c)}</button>`
                       )
                       .join('')}
                   </div>
                 </div>`
              : `<div class="feedback ok">
                   <strong>${isActiveDone ? '🎯 核心词填空全部完成！' : '👀 已翻开参考替换'}</strong> ${
                     isActiveDone
                       ? '已计入 Part V 主动实战进度。'
                       : '点「重练本句」不看答案独立填对，即可计入 Part V 主动实战进度。'
                   }
                   ${item.note ? `<div class="memo-note" style="margin-top:6px;">${formatMemoRichText(item.note)}</div>` : ''}
                   <div class="row-gap" style="margin-top:8px;">
                     <button class="btn btn-primary btn-sm" data-action="wb-p5-next">下一句 →</button>
                     <button class="btn btn-sm" data-p5-mode="rewrite">进阶：整句盲写自测</button>
                   </div>
                 </div>`
          }
        </div>
      `;
    }

    // Part V Full Rewrite Mode
    const draft = m.wbP5Drafts[item.id] || '';
    const showModel = !!m.wbP5ShowModel[item.id];
    const swapHintHtml = m.wbP5ShowSwapHints && cloze.swaps.length
      ? `<div class="muted" style="font-size:12px;">💡 建议替换词靶：${cloze.swaps.map((s) => `<strong>${esc(s.from)}</strong> → ?`).join(' · ')}</div>`
      : '';

    return `
      ${topTabs}
      ${navBar}
      <div class="wb-card">
        <div class="row-between">
          <div class="row-gap">
            <span class="badge badge-muted">${esc(item.tag)}</span>
            ${isActiveDone ? '<span class="badge" style="background:var(--success-soft);color:var(--success);">✓ 已实战通关</span>' : ''}
          </div>
          <div class="row-gap">
            <button class="btn btn-sm" data-action="wb-p5-speak" title="朗读范句">🔊</button>
            <button class="btn btn-sm ${m.wbP5ShowSwapHints ? 'btn-soft' : ''}" data-action="wb-p5-toggle-swaps">💡 替换词靶</button>
            <button class="btn btn-sm ${showModel ? 'btn-soft' : ''}" data-action="wb-p5-toggle-model">${showModel ? '隐藏范句' : '对照官方范句'}</button>
          </div>
        </div>

        <div class="wb-split">
          <div class="stack">
            <div class="muted" style="font-size:12px;">原句（严禁连续 ≥3 词照抄）：</div>
            <div class="wb-source-box">${esc(item.front)}</div>
            ${swapHintHtml}
            ${
              showModel
                ? `<div class="subcard stack">
                     <strong style="font-size:12.5px;color:var(--success);">✓ 参考改写范句</strong>
                     <div style="font-size:14px;line-height:1.55;">${esc(item.back)}</div>
                     ${item.note ? `<div class="memo-note">${formatMemoRichText(item.note)}</div>` : ''}
                   </div>`
                : ''
            }
          </div>

          <div class="stack">
            <div class="muted" style="font-size:12px;">你的英文改写（实时检测 ≥3 词连抄与实词替换率）：</div>
            <textarea id="wb-p5-textarea" class="wb-textarea" placeholder="在此输入你的英文改写句（同义替换 + 词性转换 + 主被动转换）…">${esc(draft)}</textarea>
            <div id="wb-p5-lint" class="stack">${renderP5LintHtml(item, draft)}</div>
          </div>
        </div>
      </div>
    `;
  }

  // Part VI Workbench
  const subTabs = `
    <div class="wb-tabs">
      <button class="pill ${m.wbP6SubMode === 'tpl' ? 'active' : ''}" data-p6-sub="tpl">🧩 模板渐进挖空 (A/B)</button>
      <button class="pill ${m.wbP6SubMode === 'essay' ? 'active' : ''}" data-p6-sub="essay">⏱ ${PART6_PAIRED.essays.length} 篇原文限时摘要工作台</button>
    </div>
  `;

  if (m.wbP6SubMode === 'tpl') {
    const tpls = PART6_PAIRED.templates || [];
    if (!tpls.length) return `${topTabs}${subTabs}<div class="wb-card muted">暂无 Part VI 模板数据。</div>`;
    const tIdx = m.wbP6TplIdx % tpls.length;
    const tpl = tpls[tIdx];
    const cloze = buildPart6TemplateCloze(tpl.back, m.wbP6TplLevel);
    const revMap = m.wbP6TplRevealed || {};
    const isTplDone = !!state.subjActive.p6[tpl.id];

    const tokensHtml = cloze.tokens
      .map((tok) => {
        if (tok.type === 'text') return formatMemoRichText(tok.text);
        const isRev = !!revMap[tok.idx];
        return `<button type="button" class="cloze-slot ${isRev ? 'revealed' : ''}" data-p6-blank="${tok.idx}">${isRev ? esc(tok.text) : `(${tok.idx + 1}) 点击核对`}</button>`;
      })
      .join('');

    return `
      ${topTabs}
      ${subTabs}
      <div class="wb-card">
        <div class="row-between">
          <div class="wb-tabs">
            ${tpls
              .map(
                (t, i) =>
                  `<button class="pill ${i === tIdx ? 'active' : ''}" data-p6-tpl="${i}">${state.subjActive.p6[t.id] ? '✓ ' : ''}${i === 0 ? '模板 A · 实证研究型' : '模板 B · 科技原理型'}</button>`
              )
              .join('')}
          </div>
          <div class="wb-tabs">
            <button class="pill ${m.wbP6TplLevel === 1 ? 'active' : ''}" data-p6-lvl="1">Lv1 (30%)</button>
            <button class="pill ${m.wbP6TplLevel === 2 ? 'active' : ''}" data-p6-lvl="2">Lv2 (60%)</button>
            <button class="pill ${m.wbP6TplLevel === 3 ? 'active' : ''}" data-p6-lvl="3">Lv3 (100% 盲默)</button>
          </div>
        </div>

        <div class="row-between muted" style="font-size:12.5px;">
          <span>${esc(tpl.front)} · 已遮挡 <strong>${cloze.blankCount}/${cloze.totalFrames}</strong> 处学术骨架词（保留中文槽位）</span>
          ${isTplDone ? '<span class="badge" style="background:var(--success-soft);color:var(--success);">✓ 已通关</span>' : ''}
        </div>

        <div class="cloze-inline">${tokensHtml}</div>
        ${tpl.note ? `<div class="muted" style="font-size:12px;">💡 ${esc(tpl.note)}</div>` : ''}

        <div class="row-between">
          <div class="row-gap">
            <button class="btn btn-sm" data-action="wb-p6-tpl-reveal-all">全部翻开</button>
            <button class="btn btn-sm" data-action="wb-p6-tpl-hide-all">全部遮住</button>
            <button class="btn btn-sm" data-action="wb-p6-tpl-speak">🔊 朗读骨架</button>
          </div>
          <button class="btn btn-sm btn-success" data-action="wb-p6-tpl-pass">${isTplDone ? '✓ 本模板已默写通关' : '✓ 我已能盲默 · 登记实战'}</button>
        </div>

        ${
          PART6_PAIRED.rulesItem
            ? `<div class="subcard muted" style="font-size:12px;"><strong>⚠️ 4 条死红线：</strong>${esc(PART6_PAIRED.rulesItem.back)}</div>`
            : ''
        }
      </div>
    `;
  }

  // Part VI 3-Passage Timed Summary Workbench
  const essays = PART6_PAIRED.essays || [];
  if (!essays.length) return `${topTabs}${subTabs}<div class="wb-card muted">暂无可配对的 Part VI 摘要篇目。</div>`;
  const eIdx = m.wbP6EssayIdx % essays.length;
  const pair = essays[eIdx];
  const essay = pair.essay;
  const passage = pair.passage;
  const essayId = essay?.id || `p6_passage_${eIdx}`;
  const draft = m.wbP6Drafts[essayId] || '';
  const showModel = !!m.wbP6ShowModel[essayId];
  const isEssayDone = !!state.subjActive.p6[essayId];

  return `
    ${topTabs}
    ${subTabs}
    <div class="wb-card">
      <div class="row-between">
        <div class="wb-tabs">
          ${essays
            .map((ep, i) => {
              const eid = ep.essay?.id || `p6_passage_${i}`;
              const unitMatch = String(ep.essay?.tag || ep.passage?.title || '').match(/Unit\s*\d+/i);
              const lbl = unitMatch ? `篇 ${i + 1} (${unitMatch[0]})` : `篇 ${i + 1}`;
              return `<button class="pill ${i === eIdx ? 'active' : ''}" data-p6-essay="${i}">${state.subjActive.p6[eid] ? '✓ ' : ''}${esc(lbl)}</button>`;
            })
            .join('')}
        </div>
        <div class="row-gap">
          <span class="timer-pill" id="wb-p6-timer-val">⏱ ${fmtClock(m.wbP6TimerSecs)}</span>
          <button class="btn btn-sm ${m.wbP6TimerRunning ? 'btn-soft' : ''}" data-action="wb-p6-timer-toggle">${m.wbP6TimerRunning ? '暂停' : '15分计时'}</button>
          <button class="btn btn-sm" data-action="wb-p6-timer-reset">重置</button>
        </div>
      </div>

      <div class="wb-split">
        <div class="stack">
          <div class="row-between">
            <strong style="font-size:13.5px;">📖 ${esc(passage?.title || essay?.front || 'Source Passage')}</strong>
            <div class="row-gap">
              ${passage?.paragraphsZh ? `<button class="btn btn-sm ${m.wbP6ShowPassageZh ? 'btn-soft' : ''}" data-action="wb-p6-toggle-zh">${m.wbP6ShowPassageZh ? '藏译文' : '译文'}</button>` : ''}
              ${PART6_PAIRED.verbsItem ? `<button class="btn btn-sm ${m.wbP6ShowVerbs ? 'btn-soft' : ''}" data-action="wb-p6-toggle-verbs">引述动词</button>` : ''}
            </div>
          </div>
          ${
            m.wbP6ShowVerbs && PART6_PAIRED.verbsItem
              ? `<div class="subcard muted" style="font-size:12px;"><strong>常用引述动词：</strong>${esc(PART6_PAIRED.verbsItem.back)}</div>`
              : ''
          }
          <div class="wb-source-box">
            ${
              passage
                ? passage.paragraphs
                    .map(
                      (p, pi) =>
                        `<p style="margin:0 0 8px;">${esc(p)}</p>${
                          m.wbP6ShowPassageZh && passage.paragraphsZh?.[pi]
                            ? `<p class="para-zh" style="margin:0 0 8px;">${esc(passage.paragraphsZh[pi])}</p>`
                            : ''
                        }`
                    )
                    .join('')
                : '<span class="muted">本篇暂未关联原文，可直接按题干练习 100–150 词单段摘要。</span>'
            }
          </div>
        </div>

        <div class="stack">
          <div class="row-between">
            <span class="muted" style="font-size:12px;">4 条红线实时质检仪（写 1 段 · 100–150 词 · 禁主观 · 禁连抄≥4词）</span>
            ${isEssayDone ? '<span class="badge" style="background:var(--success-soft);color:var(--success);">✓ 已通关</span>' : ''}
          </div>
          <textarea id="wb-p6-textarea" class="wb-textarea" rows="7" placeholder="Write a single-paragraph academic summary in 100–150 words (target 115–135 words)…">${esc(draft)}</textarea>
          <div id="wb-p6-lint" class="stack">${renderP6LintHtml(pair, draft)}</div>
          ${
            essay
              ? `<div class="row-between">
                   <button class="btn btn-sm ${showModel ? 'btn-soft' : ''}" data-action="wb-p6-toggle-model">${showModel ? '隐藏满分范文' : '👀 对照满分范文'}</button>
                   <button class="btn btn-sm" data-action="wb-p6-speak-model">🔊 听满分范文</button>
                 </div>`
              : ''
          }
          ${
            essay && showModel
              ? `<div class="subcard stack">
                   <strong style="font-size:12.5px;color:var(--success);">✓ ${esc(essay.tag)}</strong>
                   <div style="font-size:13.5px;line-height:1.6;">${esc(essay.back)}</div>
                   ${essay.note ? `<div class="memo-note">${formatMemoRichText(essay.note)}</div>` : ''}
                 </div>`
              : ''
          }
        </div>
      </div>
    </div>
  `;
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

  const undoToastHtml = state.memo.fcLastUndo
    ? `<div class="undo-toast" role="status">
         <span>${esc(state.memo.fcLastUndo.actionLabel)}</span>
         <button class="btn btn-sm" data-action="fc-undo">↩ 撤销</button>
       </div>`
    : '';

  if (!q.length) {
    if (sec?.id === '__starred__' && !scopedItems.length) {
      return `
        ${undoToastHtml}
        <div class="subcard stack" style="text-align:center;padding:28px 18px;">
          <div style="font-size:26px;">⭐</div>
          <strong>重点星标夹还是空的</strong>
          <div class="muted">刷任意板块时点「☆」，就能把最容易忘的词、错搭和模板收进这里，考前 5 分钟一键冲刺。</div>
          <div><button class="btn btn-primary btn-sm" data-memo-jump="part6">前往第 1 顺位开始背 →</button></div>
        </div>
      `;
    }

    if (remainingUnmastered > 0) {
      const nextChunk = state.memo.fcBatchSize > 0 ? Math.min(state.memo.fcBatchSize, remainingUnmastered) : remainingUnmastered;
      return `
        ${undoToastHtml}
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
      ${undoToastHtml}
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
  const item = lookupMemoCard(entry.id);
  if (!item) return '<div class="subcard muted">加载中…</div>';

  const flipped = state.memo.fcFlipped;
  const isStar = !!state.memo.starred[item.id];
  const hasSpeech = !!extractEnglishForSpeech(item);
  const showCopy = !!item.mono || (item._secId === 'part5' && item.id.startsWith('m_p5_q')) || (item._secId === 'part6' && item.id.includes('essay'));

  const frontRaw = state.memo.fcSwap ? item.back : item.front;
  const backRaw = state.memo.fcSwap ? item.front : item.back;

  return `
    ${undoToastHtml}
    <div class="row-between muted">
      <div class="row-gap">
        <span class="badge mono">剩 ${q.length} 张</span>
        <span class="badge badge-muted mono">已背 ${state.memo.fcSessionDone}</span>
        ${state.memo.fcSwap ? '<span class="badge badge-muted">反→正</span>' : ''}
        ${entry._retry ? '<span class="badge" style="background:var(--warning-soft);color:var(--warning);">回炉 · 需再稳答</span>' : ''}
        ${entry._reverify ? '<span class="badge" style="background:var(--primary-soft);color:var(--primary);">复核通过即毕业</span>' : ''}
        ${state.memo.fcAutoPlay ? '<span class="badge" style="background:var(--primary-soft);color:var(--primary);">🎧 连播</span>' : ''}
      </div>
      <span class="muted"><span class="mobile-hide">点卡翻面 · </span>翻面后右滑已会</span>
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
               <button class="btn btn-success" data-fc-action="known">${entry._retry && q.length > 1 ? '✓ 先记熟 · 末位复核' : '✓ 已背会 · 下一张'}</button>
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
  if (state.memo.viewMode === 'workbench') {
    return renderMemoWorkbenchHtml();
  }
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
        <div class="muted">看到容易忘的单词、错搭、改写句或模板，点卡片上的「☆」即可收藏到这里，考前 5 分钟一键冲刺。</div>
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
  const isWbMode = state.memo.viewMode === 'workbench';
  const isZen = isCardMode && state.memo.zenMode;
  const rateLabel = `${state.memo.speechRate}×`;
  const resetSecArmed = state.confirmGuardKey === 'memo-reset-sec';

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
    !isWbMode && sec && sec.id !== '__starred__' && sec.groups.length > 1 && (isCardMode || !state.memo.query.trim())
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

  const p5ActiveCnt = PART5_SENTENCES.filter((it) => !!state.subjActive.p5[it.id]).length;
  const p6Targets = [...PART6_PAIRED.templates, ...PART6_PAIRED.essays.map((e) => e.essay).filter(Boolean)];
  const p6ActiveCnt = p6Targets.filter((it) => !!state.subjActive.p6[it.id]).length;

  const wbLauncherHtml =
    !isWbMode && (state.memo.secId === 'part5' || state.memo.secId === 'part6')
      ? `<div class="sprint-banner">
           <span>${
             state.memo.secId === 'part5'
               ? `✍️ Part V 改写主动实战工坊（已完成 ${p5ActiveCnt}/${PART5_SENTENCES.length} 句 · 解锁满额 15 分）`
               : `📝 Part VI 摘要主动实战工坊（已完成 ${p6ActiveCnt}/${p6Targets.length} 项 · 模板挖空 + 4 红线检测）`
           }</span>
           <button class="btn btn-primary btn-sm" data-open-wb="${state.memo.secId === 'part6' ? 'p6' : 'p5'}">进入实战 →</button>
         </div>`
      : '';

  const controlsHtml = isWbMode
    ? ''
    : isCardMode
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
         <button class="btn btn-sm ${resetSecArmed ? 'btn-danger' : ''}" data-action="memo-reset-sec">${resetSecArmed ? '确认重置本节?' : '重置本节'}</button>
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
           <button class="btn btn-sm ${resetSecArmed ? 'btn-danger' : ''}" data-action="memo-reset-sec">${resetSecArmed ? '确认重置本节?' : '重置本节'}</button>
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
            <button class="pill ${!isCardMode && !isWbMode ? 'active' : ''}" data-memo-view="list">清单</button>
            <button class="pill ${isCardMode ? 'active' : ''}" data-memo-view="card">⚡ 闪卡</button>
            <button class="pill ${isWbMode ? 'active' : ''}" data-memo-view="workbench">✍️ 主观实战</button>
          </div>
        </div>
      </div>

      <div class="bar-track"><div class="bar-fill" id="memo-total-bar" style="width:${pct}%"></div></div>

      ${!isWbMode ? `<div class="scroll-row">${secTabs}</div>` : ''}
      ${subGroupHtml}
      ${wbLauncherHtml}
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

function pushFcUndo(snapshot) {
  if (fcUndoTimer) {
    clearTimeout(fcUndoTimer);
    fcUndoTimer = null;
  }
  state.memo.fcLastUndo = snapshot;
  fcUndoTimer = setTimeout(() => {
    fcUndoTimer = null;
    if (state.memo.fcLastUndo === snapshot) {
      state.memo.fcLastUndo = null;
      if (state.mode === 'memo' && state.memo.viewMode === 'card') {
        refreshMemoListInPlace();
      }
    }
  }, 4500);
}

function handleFlashcardUndo() {
  const undo = state.memo.fcLastUndo;
  if (!undo) return;
  if (fcUndoTimer) {
    clearTimeout(fcUndoTimer);
    fcUndoTimer = null;
  }
  stopMemoAutoPlay();
  state.memo.fcQueue = undo.queueSnapshot.map((x) => ({ ...x }));
  if (undo.prevMastered) state.memo.mastered[undo.itemId] = true;
  else delete state.memo.mastered[undo.itemId];
  saveMemoMastered(state.memo.mastered, true);
  state.memo.fcSessionDone = undo.prevSessionDone;
  if (state.memo.daily.date === todayKey()) {
    state.memo.daily.count = undo.prevDailyCount;
    writeLocalJson(LS_KEYS.memoDaily, state.memo.daily);
  }
  state.memo.fcFlipped = true;
  state.memo.fcLastUndo = null;
  refreshMemoListInPlace();
  updateMemoCountersInPlace();
}

function handleFlashcardAction(act) {
  const q = state.memo.fcQueue;
  if (act === 'flip') {
    if (!q.length) return;
    stopMemoAutoPlay();
    state.memo.fcFlipped = !state.memo.fcFlipped;
    if (state.memo.fcFlipped && state.memo.fcAutoSpeak) {
      speakEnglish(extractEnglishForSpeech(lookupMemoCard(q[0].id)));
    }
    refreshMemoListInPlace();
  } else if (act === 'retry') {
    if (!q.length) return;
    stopMemoAutoPlay();
    const snap = q.map((x) => ({ ...x }));
    const cur = q.shift();
    pushFcUndo({
      queueSnapshot: snap,
      itemId: cur.id,
      prevMastered: !!state.memo.mastered[cur.id],
      prevSessionDone: state.memo.fcSessionDone,
      prevDailyCount: state.memo.daily.count,
      actionLabel: '已标「还没熟 · 稍后重来」',
    });
    cur._retry = true;
    cur._reverify = false;
    const offset = Math.min(q.length, 3 + Math.floor(Math.random() * 3));
    q.splice(offset, 0, cur);
    state.memo.fcFlipped = false;
    refreshMemoListInPlace();
  } else if (act === 'known') {
    if (!q.length || !state.memo.fcFlipped) return;
    stopMemoAutoPlay();
    const snap = q.map((x) => ({ ...x }));
    const cur = q.shift();
    const prevMastered = !!state.memo.mastered[cur.id];
    const prevSessionDone = state.memo.fcSessionDone;
    const prevDailyCount = state.memo.daily.count;

    // Leak (c) fix: retried card must be recalled cleanly once more before permanent mastery when queue has other cards
    if (cur._retry && q.length >= 1) {
      pushFcUndo({
        queueSnapshot: snap,
        itemId: cur.id,
        prevMastered,
        prevSessionDone,
        prevDailyCount,
        actionLabel: '回炉首过 → 末位再复核 1 次毕业',
      });
      q.push({ id: cur.id, _retry: false, _reverify: true });
      state.memo.fcFlipped = false;
      refreshMemoListInPlace();
      return;
    }

    pushFcUndo({
      queueSnapshot: snap,
      itemId: cur.id,
      prevMastered,
      prevSessionDone,
      prevDailyCount,
      actionLabel: '已标记「✓ 已背会」',
    });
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
    if (!q.length) return;
    stopMemoAutoPlay();
    const snap = q.map((x) => ({ ...x }));
    const cur = q[0];
    pushFcUndo({
      queueSnapshot: snap,
      itemId: cur.id,
      prevMastered: !!state.memo.mastered[cur.id],
      prevSessionDone: state.memo.fcSessionDone,
      prevDailyCount: state.memo.daily.count,
      actionLabel: '已跳过当前卡片',
    });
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
      const canKnown = !!state.memo.fcFlipped;
      stage.style.transform = `translateX(${dx * 0.55}px) rotate(${dx * 0.02}deg)`;
      stage.classList.toggle('swipe-ok', canKnown && dx >= 32);
      stage.classList.toggle('swipe-retry', dx <= -32);
      if (hint) {
        if (dx >= 65) {
          hint.textContent = canKnown
            ? '👉 松手标记「✓ 已背会」'
            : '👆 请先点击翻面核对答案，再右滑「已背会」';
        } else if (dx <= -65) {
          hint.textContent = '👈 松手「还没熟 · 稍后重来」';
        } else {
          hint.textContent = '';
        }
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
    // Leak (c) fix: block right-swipe 'known' unless card has been flipped!
    if (dx >= 65 && state.memo.fcFlipped) handleFlashcardAction('known');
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

function bindWorkbenchEvents(scope) {
  scope.querySelectorAll('[data-wb-tab]').forEach((el) => {
    el.addEventListener('click', () => {
      state.memo.wbTab = el.dataset.wbTab === 'p6' ? 'p6' : 'p5';
      state.memo.secId = state.memo.wbTab === 'p6' ? 'part6' : 'part5';
      saveMemoPrefs();
      refreshMemoListInPlace();
    });
  });

  // Part V Workbench bindings
  scope.querySelectorAll('[data-p5-mode]').forEach((el) => {
    el.addEventListener('click', () => {
      state.memo.wbP5Mode = el.dataset.p5Mode === 'rewrite' ? 'rewrite' : 'cloze';
      refreshMemoListInPlace();
    });
  });

  const p5Sel = scope.querySelector('#wb-p5-sel');
  if (p5Sel) {
    p5Sel.addEventListener('change', () => {
      state.memo.wbP5Idx = Number(p5Sel.value) || 0;
      state.memo.wbP5Blanks = {};
      state.memo.wbP5ActiveBlank = 0;
      refreshMemoListInPlace();
    });
  }

  scope.querySelector('[data-action="wb-p5-prev"]')?.addEventListener('click', () => {
    if (!PART5_SENTENCES.length) return;
    state.memo.wbP5Idx = (state.memo.wbP5Idx - 1 + PART5_SENTENCES.length) % PART5_SENTENCES.length;
    state.memo.wbP5Blanks = {};
    state.memo.wbP5ActiveBlank = 0;
    refreshMemoListInPlace();
  });

  scope.querySelector('[data-action="wb-p5-next"]')?.addEventListener('click', () => {
    if (!PART5_SENTENCES.length) return;
    state.memo.wbP5Idx = (state.memo.wbP5Idx + 1) % PART5_SENTENCES.length;
    state.memo.wbP5Blanks = {};
    state.memo.wbP5ActiveBlank = 0;
    refreshMemoListInPlace();
  });

  scope.querySelector('[data-action="wb-p5-speak"]')?.addEventListener('click', () => {
    const item = PART5_SENTENCES[state.memo.wbP5Idx % Math.max(1, PART5_SENTENCES.length)];
    if (item) speakEnglish(item.back);
  });

  scope.querySelectorAll('[data-p5-slot]').forEach((el) => {
    el.addEventListener('click', () => {
      state.memo.wbP5ActiveBlank = Number(el.dataset.p5Slot) || 0;
      refreshMemoListInPlace();
    });
  });

  scope.querySelectorAll('[data-p5-choice]').forEach((el) => {
    el.addEventListener('click', () => {
      const idx = state.memo.wbP5Idx % Math.max(1, PART5_SENTENCES.length);
      const item = PART5_SENTENCES[idx];
      if (!item) return;
      const cloze = buildPart5PivotCloze(item, PART5_SENTENCES);
      const bidx = Number(el.dataset.p5Bidx);
      const blank = cloze.blanks[bidx];
      if (!blank) return;
      const chosen = el.dataset.p5Choice;
      const ok = chosen.toLowerCase() === blank.targetWord.toLowerCase();
      state.memo.wbP5Blanks[bidx] = { chosen, ok };
      if (ok) {
        const nextOpen = cloze.blanks.find((b) => !state.memo.wbP5Blanks[b.idx]?.ok);
        if (nextOpen) {
          state.memo.wbP5ActiveBlank = nextOpen.idx;
        } else {
          markSubjActive('p5', item.id);
          updateMemoCountersInPlace();
        }
      }
      refreshMemoListInPlace();
    });
  });

  scope.querySelector('[data-action="wb-p5-reveal-cloze"]')?.addEventListener('click', () => {
    const item = PART5_SENTENCES[state.memo.wbP5Idx % Math.max(1, PART5_SENTENCES.length)];
    if (!item) return;
    const cloze = buildPart5PivotCloze(item, PART5_SENTENCES);
    const next = {};
    for (const b of cloze.blanks) next[b.idx] = { chosen: b.targetWord, ok: true };
    state.memo.wbP5Blanks = next;
    refreshMemoListInPlace();
  });

  scope.querySelector('[data-action="wb-p5-reset-cloze"]')?.addEventListener('click', () => {
    state.memo.wbP5Blanks = {};
    state.memo.wbP5ActiveBlank = 0;
    refreshMemoListInPlace();
  });

  scope.querySelector('[data-action="wb-p5-toggle-swaps"]')?.addEventListener('click', () => {
    state.memo.wbP5ShowSwapHints = !state.memo.wbP5ShowSwapHints;
    refreshMemoListInPlace();
  });

  scope.querySelector('[data-action="wb-p5-toggle-model"]')?.addEventListener('click', () => {
    const item = PART5_SENTENCES[state.memo.wbP5Idx % Math.max(1, PART5_SENTENCES.length)];
    if (!item) return;
    state.memo.wbP5ShowModel[item.id] = !state.memo.wbP5ShowModel[item.id];
    refreshMemoListInPlace();
  });

  const bindP5CompleteBtn = (container) => {
    container?.querySelector('[data-action="wb-p5-complete"]')?.addEventListener('click', () => {
      const item = PART5_SENTENCES[state.memo.wbP5Idx % Math.max(1, PART5_SENTENCES.length)];
      if (!item) return;
      const wasDone = !!state.subjActive.p5[item.id];
      markSubjActive('p5', item.id);
      updateMemoCountersInPlace();
      if (wasDone) {
        state.memo.wbP5Idx = (state.memo.wbP5Idx + 1) % PART5_SENTENCES.length;
        state.memo.wbP5Blanks = {};
        state.memo.wbP5ActiveBlank = 0;
      }
      refreshMemoListInPlace();
    });
  };
  bindP5CompleteBtn(scope);

  const p5Textarea = scope.querySelector('#wb-p5-textarea');
  if (p5Textarea) {
    p5Textarea.addEventListener('input', () => {
      const item = PART5_SENTENCES[state.memo.wbP5Idx % Math.max(1, PART5_SENTENCES.length)];
      if (!item) return;
      state.memo.wbP5Drafts[item.id] = p5Textarea.value;
      const lintRoot = document.getElementById('wb-p5-lint');
      if (lintRoot) {
        lintRoot.innerHTML = renderP5LintHtml(item, p5Textarea.value);
        bindP5CompleteBtn(lintRoot);
      }
    });
  }

  // Part VI Workbench bindings
  scope.querySelectorAll('[data-p6-sub]').forEach((el) => {
    el.addEventListener('click', () => {
      state.memo.wbP6SubMode = el.dataset.p6Sub === 'essay' ? 'essay' : 'tpl';
      refreshMemoListInPlace();
    });
  });

  scope.querySelectorAll('[data-p6-tpl]').forEach((el) => {
    el.addEventListener('click', () => {
      state.memo.wbP6TplIdx = Number(el.dataset.p6Tpl) || 0;
      state.memo.wbP6TplRevealed = {};
      refreshMemoListInPlace();
    });
  });

  scope.querySelectorAll('[data-p6-lvl]').forEach((el) => {
    el.addEventListener('click', () => {
      state.memo.wbP6TplLevel = Number(el.dataset.p6Lvl) || 1;
      state.memo.wbP6TplRevealed = {};
      refreshMemoListInPlace();
    });
  });

  scope.querySelectorAll('[data-p6-blank]').forEach((el) => {
    el.addEventListener('click', () => {
      const bi = Number(el.dataset.p6Blank);
      if (state.memo.wbP6TplRevealed[bi]) delete state.memo.wbP6TplRevealed[bi];
      else state.memo.wbP6TplRevealed[bi] = true;
      refreshMemoListInPlace();
    });
  });

  scope.querySelector('[data-action="wb-p6-tpl-reveal-all"]')?.addEventListener('click', () => {
    const tpls = PART6_PAIRED.templates || [];
    const tpl = tpls[state.memo.wbP6TplIdx % Math.max(1, tpls.length)];
    if (!tpl) return;
    const cloze = buildPart6TemplateCloze(tpl.back, state.memo.wbP6TplLevel);
    const next = {};
    cloze.blanks.forEach((b) => { next[b.idx] = true; });
    state.memo.wbP6TplRevealed = next;
    refreshMemoListInPlace();
  });

  scope.querySelector('[data-action="wb-p6-tpl-hide-all"]')?.addEventListener('click', () => {
    state.memo.wbP6TplRevealed = {};
    refreshMemoListInPlace();
  });

  scope.querySelector('[data-action="wb-p6-tpl-speak"]')?.addEventListener('click', () => {
    const tpls = PART6_PAIRED.templates || [];
    const tpl = tpls[state.memo.wbP6TplIdx % Math.max(1, tpls.length)];
    if (tpl) speakEnglish(cleanEnglishSpeechChunk(tpl.back));
  });

  scope.querySelector('[data-action="wb-p6-tpl-pass"]')?.addEventListener('click', () => {
    const tpls = PART6_PAIRED.templates || [];
    const tpl = tpls[state.memo.wbP6TplIdx % Math.max(1, tpls.length)];
    if (!tpl) return;
    markSubjActive('p6', tpl.id);
    updateMemoCountersInPlace();
    refreshMemoListInPlace();
  });

  scope.querySelectorAll('[data-p6-essay]').forEach((el) => {
    el.addEventListener('click', () => {
      state.memo.wbP6EssayIdx = Number(el.dataset.p6Essay) || 0;
      refreshMemoListInPlace();
    });
  });

  scope.querySelector('[data-action="wb-p6-timer-toggle"]')?.addEventListener('click', () => {
    if (state.memo.wbP6TimerRunning) {
      stopWbP6Timer();
      refreshMemoListInPlace();
    } else {
      stopWbP6Timer();
      state.memo.wbP6TimerRunning = true;
      wbP6TimerId = setInterval(() => {
        if (!state.memo.wbP6TimerRunning) return;
        state.memo.wbP6TimerSecs = Math.max(0, state.memo.wbP6TimerSecs - 1);
        const tEl = document.getElementById('wb-p6-timer-val');
        if (tEl) tEl.textContent = `⏱ ${fmtClock(state.memo.wbP6TimerSecs)}`;
        if (state.memo.wbP6TimerSecs === 0) stopWbP6Timer();
      }, 1000);
      refreshMemoListInPlace();
    }
  });

  scope.querySelector('[data-action="wb-p6-timer-reset"]')?.addEventListener('click', () => {
    stopWbP6Timer();
    state.memo.wbP6TimerSecs = 15 * 60;
    refreshMemoListInPlace();
  });

  scope.querySelector('[data-action="wb-p6-toggle-zh"]')?.addEventListener('click', () => {
    state.memo.wbP6ShowPassageZh = !state.memo.wbP6ShowPassageZh;
    refreshMemoListInPlace();
  });

  scope.querySelector('[data-action="wb-p6-toggle-verbs"]')?.addEventListener('click', () => {
    state.memo.wbP6ShowVerbs = !state.memo.wbP6ShowVerbs;
    refreshMemoListInPlace();
  });

  scope.querySelector('[data-action="wb-p6-toggle-model"]')?.addEventListener('click', () => {
    const essays = PART6_PAIRED.essays || [];
    const pair = essays[state.memo.wbP6EssayIdx % Math.max(1, essays.length)];
    if (!pair) return;
    const eid = pair.essay?.id || `p6_passage_${state.memo.wbP6EssayIdx}`;
    state.memo.wbP6ShowModel[eid] = !state.memo.wbP6ShowModel[eid];
    refreshMemoListInPlace();
  });

  scope.querySelector('[data-action="wb-p6-speak-model"]')?.addEventListener('click', () => {
    const essays = PART6_PAIRED.essays || [];
    const pair = essays[state.memo.wbP6EssayIdx % Math.max(1, essays.length)];
    if (pair?.essay) speakEnglish(pair.essay.back);
  });

  const bindP6PassBtn = (container) => {
    container?.querySelector('[data-action="wb-p6-essay-pass"]')?.addEventListener('click', () => {
      const essays = PART6_PAIRED.essays || [];
      const pair = essays[state.memo.wbP6EssayIdx % Math.max(1, essays.length)];
      if (!pair) return;
      const eid = pair.essay?.id || `p6_passage_${state.memo.wbP6EssayIdx}`;
      markSubjActive('p6', eid);
      updateMemoCountersInPlace();
      refreshMemoListInPlace();
    });
  };
  bindP6PassBtn(scope);

  const p6Textarea = scope.querySelector('#wb-p6-textarea');
  if (p6Textarea) {
    p6Textarea.addEventListener('input', () => {
      const essays = PART6_PAIRED.essays || [];
      const pair = essays[state.memo.wbP6EssayIdx % Math.max(1, essays.length)];
      if (!pair) return;
      const eid = pair.essay?.id || `p6_passage_${state.memo.wbP6EssayIdx}`;
      state.memo.wbP6Drafts[eid] = p6Textarea.value;
      const lintRoot = document.getElementById('wb-p6-lint');
      if (lintRoot) {
        lintRoot.innerHTML = renderP6LintHtml(pair, p6Textarea.value);
        bindP6PassBtn(lintRoot);
      }
    });
  }
}

function bindMemoListEvents() {
  const scope = document.getElementById('memo-list-root');
  if (!scope) return;

  if (state.memo.viewMode === 'workbench') {
    bindWorkbenchEvents(scope);
    return;
  }

  const fcStage = scope.querySelector('#fc-stage');
  if (fcStage) bindFlashcardSwipe(fcStage);

  scope.querySelector('[data-action="fc-undo"]')?.addEventListener('click', (e) => {
    e.stopPropagation();
    handleFlashcardUndo();
  });

  scope.querySelectorAll('[data-memo-speak]').forEach((el) => {
    el.addEventListener('click', (e) => {
      e.stopPropagation();
      const item = lookupMemoCard(el.dataset.memoSpeak);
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
      const item = lookupMemoCard(el.dataset.memoCopy);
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

let lastRenderContextKey = '';

function getRenderContextKey() {
  return [
    state.mode,
    state.drillPart,
    state.drillPart === 'p4' ? state.readingIdx : state.drillIdx,
    state.mock.idx,
    state.mistakeDrill.active ? `${state.mistakeDrill.mode}:${state.mistakeDrill.idx}` : '',
    state.mode === 'sprint' ? `${state.sprint.idx}:${state.sprint.finished}` : '',
    state.mode === 'memo'
      ? `${state.memo.viewMode}:${state.memo.secId}:${state.memo.grpId}:${state.memo.wbTab}:${state.memo.wbP5Mode}:${state.memo.wbP5Idx}:${state.memo.wbP6SubMode}:${state.memo.wbP6TplIdx}:${state.memo.wbP6EssayIdx}`
      : '',
  ].join('|');
}

function render() {
  const root = document.getElementById('app');
  if (!root) return;

  // Save scrollable pane positions when re-rendering within the same view/question
  const nextCtxKey = getRenderContextKey();
  const sameContext = nextCtxKey === lastRenderContextKey;
  let savedScroll = null;
  if (sameContext) {
    const passageEl = root.querySelector('.reading-drawer-wrap .sticky-passage');
    const qStackEl = root.querySelector('.reading-drawer-wrap > .reading-grid > .stack');
    const oneScreenBodyEl = root.querySelector('.one-screen-body');
    savedScroll = {
      passage: passageEl ? passageEl.scrollTop : null,
      qStack: qStackEl ? qStackEl.scrollTop : null,
      body: oneScreenBodyEl ? oneScreenBodyEl.scrollTop : null,
    };
  }
  lastRenderContextKey = nextCtxKey;

  const zenActive = state.mode === 'memo' && state.memo.viewMode === 'card' && state.memo.zenMode;
  const curMockQ = state.mock.questions[state.mock.idx];
  const oneScreenActive =
    (state.mode === 'drill' && state.drillPart !== 'p4') ||
    state.mode === 'sprint' ||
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
  else if (state.mode === 'sprint') body = renderSprint();
  else if (state.mode === 'mock') body = renderMock();
  else if (state.mode === 'memo') body = renderMemo();
  else if (state.mode === 'mistakes') body = renderMistakes();
  else if (state.mode === 'stats') body = renderStats();

  root.innerHTML = `<div class="wrap">${renderHeader()}${body}</div>`;
  bindEvents();

  // Restore scroll positions immediately when staying on the same view/passage/question
  if (savedScroll) {
    const passageEl = root.querySelector('.reading-drawer-wrap .sticky-passage');
    const qStackEl = root.querySelector('.reading-drawer-wrap > .reading-grid > .stack');
    const oneScreenBodyEl = root.querySelector('.one-screen-body');
    if (passageEl && savedScroll.passage !== null) passageEl.scrollTop = savedScroll.passage;
    if (qStackEl && savedScroll.qStack !== null) qStackEl.scrollTop = savedScroll.qStack;
    if (oneScreenBodyEl && savedScroll.body !== null) oneScreenBodyEl.scrollTop = savedScroll.body;
  }

  // Keep active horizontal pill / mock question dot visible on mobile screens
  requestAnimationFrame(() => {
    document.querySelectorAll('.scroll-row .active, .tabs .active, .nav-dots .current').forEach((el) => {
      try {
        el.scrollIntoView({ inline: 'nearest', block: 'nearest' });
      } catch {}
    });
  });
}

function bindCardSwipe(container, { onSwipeLeft, onSwipeRight }) {
  if (!container) return;
  let startX = -1;
  let startY = 0;
  container.addEventListener(
    'touchstart',
    (e) => {
      if (e.touches.length !== 1) return;
      const tx = e.touches[0].clientX;
      if (tx < 24 || tx > window.innerWidth - 24) {
        startX = -1;
        return;
      }
      startX = tx;
      startY = e.touches[0].clientY;
    },
    { passive: true }
  );
  container.addEventListener(
    'touchend',
    (e) => {
      if (startX < 0 || !e.changedTouches?.length) return;
      const dx = e.changedTouches[0].clientX - startX;
      const dy = e.changedTouches[0].clientY - startY;
      startX = -1;
      if (Math.abs(dx) < 65 || Math.abs(dx) < Math.abs(dy) * 1.4) return;
      if (dx < 0 && typeof onSwipeLeft === 'function') onSwipeLeft();
      else if (dx > 0 && typeof onSwipeRight === 'function') onSwipeRight();
    },
    { passive: true }
  );
}

function scrollPassageToPara(paraIdx) {
  requestAnimationFrame(() => {
    try {
      const target =
        document.querySelector(`.sticky-passage [data-para-idx="${paraIdx}"]`) ||
        document.querySelector('.para.hl');
      target?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    } catch {}
  });
}

function bindEvents() {
  document.querySelectorAll('[data-mode]').forEach((el) => {
    el.addEventListener('click', () => {
      cancelDrillAutoNext();
      cancelMockSubmitConfirm();
      clearConfirmGuard();
      if (el.dataset.mode !== 'memo') {
        stopMemoAutoPlay();
        stopWbP6Timer();
      }
      state.mode = el.dataset.mode;
      if (state.mode === 'mock' && !state.mock.questions.length) initMockExam();
      else render();
    });
  });

  document.querySelectorAll('[data-action="start-sprint"]').forEach((el) => {
    el.addEventListener('click', () => startMicroSprint());
  });

  document.querySelector('[data-action="countdown-click"]')?.addEventListener('click', () => {
    if (state.mode === 'stats') {
      startMicroSprint();
    } else {
      cancelDrillAutoNext();
      cancelMockSubmitConfirm();
      stopMemoAutoPlay();
      stopWbP6Timer();
      state.mode = 'stats';
      render();
    }
  });

  document.querySelectorAll('[data-toggle-qstar]').forEach((el) => {
    el.addEventListener('click', (e) => {
      e.stopPropagation();
      const qid = el.dataset.toggleQstar;
      toggleQuestionStar(qid);
      render();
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
  document.querySelector('[data-action="toggle-drill-zh"]')?.addEventListener('click', () => {
    state.drillShowZh = !state.drillShowZh;
    if (state.drillShowZh && state.drillSelected === null) state.drillUsedHint = true;
    render();
  });
  document.querySelector('[data-action="drill-footer-hint"]')?.addEventListener('click', (e) => {
    e.stopPropagation();
    const q = state.drillQueue[state.drillIdx % Math.max(1, state.drillQueue.length)];
    if (!q) return;
    const nextOpen = !(state.drillShowZh || state.drillShowHint);
    if (q.promptZh) state.drillShowZh = nextOpen;
    if (q.clue) state.drillShowHint = nextOpen;
    if (nextOpen && state.drillSelected === null) state.drillUsedHint = true;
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
    markQuestionMastered(q.id, 'cold-pass');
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

  bindCardSwipe(document.getElementById('drill-swipe-body'), {
    onSwipeLeft: () => advanceDrill(1),
    onSwipeRight: () => advanceDrill(-1),
  });

  // Reading (Part IV) controls
  document.querySelectorAll('[data-ridx]').forEach((el) => {
    el.addEventListener('click', () => {
      state.readingIdx = Number(el.dataset.ridx);
      state.readingEvidencePara = -1;
      state.readingShowZh = false;
      state.readingRevealedZh = {};
      state.readingFocusQi = 0;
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
      delete state.readingOptionOrder[q.id];
      delete state.readingUsedLocator[q.id];
    });
    state.readingEvidencePara = -1;
    state.readingShowZh = false;
    state.readingFocusQi = 0;
    render();
  });
  document.querySelectorAll('[data-para-jump]').forEach((el) => {
    el.addEventListener('click', () => {
      const pi = Number(el.dataset.paraJump);
      state.readingShowPassageMobile = true;
      state.readingEvidencePara = pi;
      render();
      scrollPassageToPara(pi);
    });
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
      const paraIdx = Number(el.dataset.hlPara);
      const qid = el.dataset.hlQid;
      // Gate pre-answer evidence locator: penalize ONLY if question is still unanswered!
      if (qid && state.readingAnswers[qid] === undefined) {
        state.readingUsedLocator[qid] = true;
      }
      state.readingShowPassageMobile = true;
      state.readingEvidencePara = paraIdx;
      render();
      scrollPassageToPara(paraIdx);
    });
  });
  document.querySelectorAll('[data-rqid]').forEach((el) => {
    el.addEventListener('click', async () => {
      const qid = el.dataset.rqid;
      const val = el.dataset.ropt;
      const passage = BANK.part4[state.readingIdx];
      const qObj = passage.questions.find((x) => x.id === qid);
      if (!qObj || state.readingAnswers[qid] !== undefined) return;
      state.readingAnswers[qid] = val;
      const ok = val === qObj.answer;
      bumpDailyAll(1);

      const mistakeObj = {
        id: qid,
        part: 'p4',
        meta: `${passage.title} · ${qObj.type}`,
        prompt: qObj.prompt,
        answer: qObj.answer,
        explain: qObj.explain,
      };

      if (ok) {
        const usedReadingHint = !!(
          state.readingUsedLocator[qid] ||
          state.readingRevealedZh[qid] ||
          state.readingShowZh
        );
        if (usedReadingHint) {
          recordDrillSrs(qid, 'hint');
        } else {
          const wasDue = isSrsItemDue(qid, state.drillSrsMeta);
          recordDrillSrs(qid, wasDue ? 'due-pass' : 'cold-pass');
        }
      } else {
        // Revoke drillMastered & demote to Box 0 on Part IV Drill miss + save local mistake fallback
        recordDrillSrs(qid, 'wrong');
        recordLocalMistake(mistakeObj);
      }

      const nextOpenQi = passage.questions.findIndex((x) => state.readingAnswers[x.id] === undefined);
      if (nextOpenQi >= 0) state.readingFocusQi = nextOpenQi;

      render();
      if (canPersistPersonalData()) {
        try {
          await persistProgressDelta({ p4Total: 1, p4Correct: ok ? 1 : 0 });
          if (!ok) await saveMistakeDoc(mistakeObj, false);
        } catch {
          // Offline fallback already saved locally
        }
      }
    });
  });
  document.querySelectorAll('[data-rq-uncertain]').forEach((el) => {
    el.addEventListener('click', (e) => {
      e.stopPropagation();
      const qid = el.dataset.rqUncertain;
      if (state.drillUncertain[qid]) markQuestionMastered(qid, 'cold-pass');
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
      state.mock.highlightPara = -1;
      render();
    });
  });
  document.querySelectorAll('[data-msec]').forEach((el) => {
    el.addEventListener('click', () => {
      state.mock.idx = Number(el.dataset.msec);
      state.mock.highlightPara = -1;
      render();
    });
  });
  document.querySelectorAll('[data-mopt]').forEach((el) => {
    el.addEventListener('click', () => {
      if (state.mock.submitted) return;
      state.mock.answers[state.mock.idx] = el.dataset.mopt;
      render();
    });
  });
  document.querySelector('[data-action="mock-prev"]')?.addEventListener('click', () => {
    state.mock.idx = Math.max(0, state.mock.idx - 1);
    state.mock.highlightPara = -1;
    render();
  });
  document.querySelector('[data-action="mock-next"]')?.addEventListener('click', () => {
    state.mock.idx = Math.min(state.mock.questions.length - 1, state.mock.idx + 1);
    state.mock.highlightPara = -1;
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
  document.querySelector('[data-action="mock-toggle-weak"]')?.addEventListener('click', () => {
    const nextWeak = !state.mock.weakWeighted;
    state.mock.weakWeighted = nextWeak;
    const answered = Object.keys(state.mock.answers).length;
    if (answered === 0 || state.mock.submitted) {
      initMockExam(nextWeak);
    } else {
      state.syncNotice = nextWeak
        ? '已开启「🎯 薄弱加权组卷」，为避免清掉当前作答，点「换新卷」即可生成薄弱加权卷。'
        : '已切回「标准分层组卷」，点「换新卷」生效。';
      render();
    }
  });
  document.querySelector('[data-action="mock-new"]')?.addEventListener('click', () => {
    if (!armOrConfirmGuard('mock-new')) return;
    initMockExam(state.mock.weakWeighted);
  });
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
  document.querySelector('[data-action="toggle-mock-passage"]')?.addEventListener('click', () => {
    state.mock.showPassage = !state.mock.showPassage;
    render();
  });
  document.querySelectorAll('[data-mock-para-jump]').forEach((el) => {
    el.addEventListener('click', () => {
      const pi = Number(el.dataset.mockParaJump);
      state.mock.showPassage = true;
      state.mock.highlightPara = pi;
      render();
      scrollPassageToPara(pi);
    });
  });
  document.querySelector('[data-action="toggle-mock-passage-zh"]')?.addEventListener('click', () => {
    state.mock.showPassageZh = !state.mock.showPassageZh;
    render();
  });
  document.querySelector('[data-action="save-mock-cloud"]')?.addEventListener('click', () => {
    if (state.mock.result) saveExamAttemptDoc(state.mock.result, state.mock.result.wrongList);
  });

  // Micro-Sprint controls
  document.querySelectorAll('[data-spopt]').forEach((el) => {
    el.addEventListener('click', () => answerSprint(el.dataset.spopt));
  });
  document.querySelector('[data-action="sprint-prev"]')?.addEventListener('click', () => advanceSprint(-1));
  document.querySelector('[data-action="sprint-next"]')?.addEventListener('click', () => advanceSprint(1));
  document.querySelector('[data-action="sprint-restart"]')?.addEventListener('click', () => startMicroSprint());
  document.querySelector('[data-action="sprint-toggle-zh"]')?.addEventListener('click', () => {
    state.sprint.showZh = !state.sprint.showZh;
    if (state.sprint.showZh && state.sprint.selected === null) state.sprint.usedHint = true;
    render();
  });
  document.querySelector('[data-action="sprint-footer-hint"]')?.addEventListener('click', (e) => {
    e.stopPropagation();
    const q = state.sprint.queue[state.sprint.idx];
    if (!q) return;
    const nextOpen = !(state.sprint.showZh || state.sprint.showHint);
    if (q.promptZh) state.sprint.showZh = nextOpen;
    if (q.clue) state.sprint.showHint = nextOpen;
    if (nextOpen && state.sprint.selected === null) state.sprint.usedHint = true;
    render();
  });
  document.querySelector('[data-action="sprint-speak"]')?.addEventListener('click', (e) => {
    e.stopPropagation();
    const q = state.sprint.queue[state.sprint.idx];
    if (q) speakEnglish(getQuestionSpeechText(q, state.sprint.selected !== null));
  });
  document.querySelector('[data-action="sprint-mark-uncertain"]')?.addEventListener('click', (e) => {
    e.stopPropagation();
    cancelDrillAutoNext();
    const q = state.sprint.queue[state.sprint.idx];
    if (!q) return;
    markQuestionUncertain(q.id, false);
    render();
  });
  bindCardSwipe(document.getElementById('sprint-swipe-body'), {
    onSwipeLeft: () => {
      if (state.sprint.selected !== null) advanceSprint(1);
    },
    onSwipeRight: () => {
      if (state.sprint.idx > 0) advanceSprint(-1);
    },
  });

  // Mistake notebook, uncertain & SRS due retest controls
  document.querySelector('[data-action="toggle-emergency-compact"]')?.addEventListener('click', () => {
    state.mistakesCompactMode = !state.mistakesCompactMode;
    render();
  });
  document.querySelector('[data-action="uncertain-show-all"]')?.addEventListener('click', () => {
    state.mistakesShowAllUncertain = true;
    render();
  });
  document.querySelectorAll('[data-compact-row]').forEach((el) => {
    const toggle = () => {
      const qid = el.dataset.compactRow;
      if (state.mistakesOpenRows[qid]) delete state.mistakesOpenRows[qid];
      else state.mistakesOpenRows[qid] = true;
      render();
    };
    el.addEventListener('click', toggle);
    el.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        toggle();
      }
    });
  });
  document.querySelectorAll('[data-del-mistake]').forEach((el) => {
    el.addEventListener('click', () => removeMistakeDoc(el.dataset.delMistake));
  });
  document.querySelectorAll('[data-mspeak]').forEach((el) => {
    el.addEventListener('click', (e) => {
      e.stopPropagation();
      const activeMistakes = getActiveMistakesMap();
      const m = activeMistakes[el.dataset.mspeak] || lookupQuestionById(el.dataset.mspeak);
      if (m) speakEnglish(getQuestionSpeechText(m, true));
    });
  });
  document.querySelectorAll('[data-uncertain-pass]').forEach((el) => {
    el.addEventListener('click', () => {
      markQuestionMastered(el.dataset.uncertainPass, 'cold-pass');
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
  document.querySelector('[data-action="srs-due-start"]')?.addEventListener('click', () => {
    startSrsDueRetest();
  });
  document.querySelector('[data-action="uncertain-start"]')?.addEventListener('click', () => {
    startUncertainRetest();
  });
  document.querySelector('[data-action="md-start"]')?.addEventListener('click', () => {
    const queue = shuffle(Object.values(getActiveMistakesMap())).map((m) => ({
      ...m,
      _options: lookupOptionsForMistake(m),
    }));
    state.mistakeDrill = {
      active: true,
      mode: 'mistakes',
      queue,
      idx: 0,
      selected: null,
      showZh: false,
      usedHint: false,
      showPassage: true,
      lastStatus: '',
    };
    render();
  });
  document.querySelectorAll('[data-action="md-exit"]').forEach((el) => {
    el.addEventListener('click', () => {
      state.mistakeDrill.active = false;
      render();
    });
  });
  document.querySelector('[data-action="md-toggle-passage"]')?.addEventListener('click', () => {
    state.mistakeDrill.showPassage = !state.mistakeDrill.showPassage;
    render();
  });
  document.querySelector('[data-action="toggle-md-zh"]')?.addEventListener('click', () => {
    state.mistakeDrill.showZh = !state.mistakeDrill.showZh;
    if (state.mistakeDrill.showZh && state.mistakeDrill.selected === null) state.mistakeDrill.usedHint = true;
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
      let shouldDeleteMistake = false;
      bumpDailyAll(1);

      if (md.mode === 'srs-due') {
        if (ok && !md.usedHint) {
          recordDrillSrs(item.questionId, 'due-pass');
          md.lastStatus = '⏰ 到期防遗忘复习通过！已晋级至更稳固 SRS 箱';
        } else if (ok && md.usedHint) {
          recordDrillSrs(item.questionId, 'hint');
          md.lastStatus = '🎲 看提示答对 → 退回 Box 0，下次裸考通过再晋级';
        } else {
          recordDrillSrs(item.questionId, 'wrong');
          recordLocalMistake(item);
          md.lastStatus = '✗ 复习失手 → 已退回 Box 0 并收录错题本';
        }
      } else if (md.mode === 'uncertain') {
        if (ok && !md.usedHint) {
          recordDrillSrs(item.questionId, 'cold-pass');
          md.lastStatus = '🎯 裸考复测通过！已晋级至 Box 2 巩固箱';
        } else if (ok && md.usedHint) {
          recordDrillSrs(item.questionId, 'hint');
          md.lastStatus = '🎲 答对了但看过提示 → 保留在 Box 0，下次不看提示答对即可毕业';
        } else {
          recordDrillSrs(item.questionId, 'wrong');
          recordLocalMistake(item);
          md.lastStatus = '✗ 复测失手 → 保留在 Box 0 并收录错题本';
        }
      } else {
        // 'mistakes' mode with Leak (c) protection
        if (ok && !md.usedHint) {
          if ((item.wrongCount || 1) >= 2 && !state.stubbornPassOnce[item.questionId]) {
            state.stubbornPassOnce[item.questionId] = true;
            recordDrillSrs(item.questionId, 'requeue-pass');
            const insertAt = Math.min(md.queue.length, md.idx + 3);
            md.queue.splice(insertAt, 0, {
              ...item,
              _options: lookupOptionsForMistake(item),
            });
            md.lastStatus = `🛡️ 高频顽固错题（曾错 ${item.wrongCount} 次）：第 1 次裸考通过 → 暂入 Box 1，稍后再独立答对 1 次才正式移出！`;
          } else {
            recordDrillSrs(item.questionId, 'cold-pass');
            shouldDeleteMistake = true;
            md.lastStatus = '✓ 裸考通过（已正式移出错题本并晋级 Box 2）！';
          }
        } else if (ok && md.usedHint) {
          // Do NOT delete mistake when hint was used!
          recordDrillSrs(item.questionId, 'hint');
          md.lastStatus = '🎲 看提示答对 → 暂不移出错题本（留在 Box 0），不看提示再答对即可移出';
        } else {
          recordDrillSrs(item.questionId, 'wrong');
          recordLocalMistake(item);
          md.lastStatus = '✗ 仍需巩固（继续保留并退回 Box 0）';
        }
      }

      render();
      requestAnimationFrame(() => {
        const fb = document.querySelector('.one-screen-body .feedback');
        if (fb) {
          try { fb.scrollIntoView({ behavior: 'smooth', block: 'nearest' }); } catch {}
        }
      });

      if (shouldDeleteMistake) {
        await removeMistakeDoc(item.questionId);
      } else if (!ok && canPersistPersonalData()) {
        try {
          await saveMistakeDoc({ id: item.questionId, ...item }, false);
        } catch {
          // Local mistake already stored
        }
      }
    });
  });
  document.querySelector('[data-action="md-prev"]')?.addEventListener('click', () => {
    if (state.mistakeDrill.idx <= 0) return;
    state.mistakeDrill.idx -= 1;
    state.mistakeDrill.selected = null;
    state.mistakeDrill.showZh = false;
    state.mistakeDrill.usedHint = false;
    state.mistakeDrill.lastStatus = '';
    render();
  });
  document.querySelector('[data-action="md-next"]')?.addEventListener('click', () => {
    state.mistakeDrill.idx += 1;
    state.mistakeDrill.selected = null;
    state.mistakeDrill.showZh = false;
    state.mistakeDrill.usedHint = false;
    state.mistakeDrill.lastStatus = '';
    render();
  });
  bindCardSwipe(document.getElementById('md-swipe-body'), {
    onSwipeLeft: () => {
      if (state.mistakeDrill.selected !== null) {
        state.mistakeDrill.idx += 1;
        state.mistakeDrill.selected = null;
        state.mistakeDrill.showZh = false;
        state.mistakeDrill.usedHint = false;
        state.mistakeDrill.lastStatus = '';
        render();
      }
    },
    onSwipeRight: () => {
      if (state.mistakeDrill.idx > 0) {
        state.mistakeDrill.idx -= 1;
        state.mistakeDrill.selected = null;
        state.mistakeDrill.showZh = false;
        state.mistakeDrill.usedHint = false;
        state.mistakeDrill.lastStatus = '';
        render();
      }
    },
  });

  // Memorization checklist & Subjective Workbench controls
  document.querySelectorAll('[data-memo-view]').forEach((el) => {
    el.addEventListener('click', () => {
      stopMemoAutoPlay();
      if (el.dataset.memoView !== 'workbench') stopWbP6Timer();
      state.memo.viewMode = el.dataset.memoView;
      if (state.memo.viewMode === 'card') {
        state.memo.query = '';
        buildMemoFlashQueue(false);
      } else if (state.memo.viewMode === 'workbench') {
        state.memo.wbTab = state.memo.secId === 'part6' ? 'p6' : state.memo.secId === 'part5' ? 'p5' : state.memo.wbTab;
      }
      saveMemoPrefs();
      render();
    });
  });

  document.querySelectorAll('[data-open-wb]').forEach((el) => {
    el.addEventListener('click', () => {
      openSubjectiveWorkbench(el.dataset.openWb === 'p6' ? 'p6' : 'p5');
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
    saveMemoPrefs();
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
    if (!armOrConfirmGuard('memo-reset-sec')) return;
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
  document.querySelector('[data-action="reset-progress"]')?.addEventListener('click', () => {
    if (!armOrConfirmGuard('reset-progress')) return;
    resetCloudProgress();
  });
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

// Full-app keyboard shortcuts (desktop & iPad Magic Keyboard)
document.addEventListener('keydown', (e) => {
  if (['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName)) return;
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  const k = e.key.toLowerCase();
  const idxMap = { '1': 0, '2': 1, '3': 2, '4': 3, a: 0, b: 1, c: 2, d: 3 };

  // 1. Memo Flashcards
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
    } else if (k === 'z' && state.memo.fcLastUndo) {
      handleFlashcardUndo();
    } else if (k === 'escape' && state.memo.zenMode) {
      state.memo.zenMode = false;
      saveMemoPrefs();
      render();
    } else if (state.memo.fcFlipped && (k === '1' || k === 'arrowleft')) {
      handleFlashcardAction('retry');
    } else if (state.memo.fcFlipped && (k === '2' || k === 'arrowright' || k === 'enter')) {
      handleFlashcardAction('known');
    }
    return;
  }

  // 2. Mock Exam (all Parts I–IV)
  if (state.mode === 'mock' && state.mock.questions.length) {
    if (k === 'arrowleft') {
      document.querySelector('[data-action="mock-prev"]')?.click();
    } else if (k === 'arrowright' || k === 'enter') {
      document.querySelector('[data-action="mock-next"]')?.click();
    } else if (k === 'f') {
      document.querySelector('[data-action="mock-flag"]')?.click();
    } else if (k === 'r') {
      const cur = state.mock.questions[state.mock.idx];
      if (cur) speakEnglish(getQuestionSpeechText(cur, state.mock.submitted));
    } else if (k in idxMap && !state.mock.submitted) {
      document.querySelector(`[data-mopt-idx="${idxMap[k]}"]`)?.click();
    }
    return;
  }

  // 3. Mistake / Uncertain / SRS Due Retest
  if (state.mode === 'mistakes' && state.mistakeDrill.active && state.mistakeDrill.queue.length) {
    const md = state.mistakeDrill;
    if (k === 'h' && md.selected === null) {
      document.querySelector('[data-action="toggle-md-zh"]')?.click();
    } else if (k === 'r') {
      document.querySelector('[data-action="md-speak"]')?.click();
    } else if (k === 'u') {
      document.querySelector('[data-action="md-mark-uncertain"]')?.click();
    } else if (k === 's') {
      const item = md.queue[md.idx];
      if (item) {
        toggleQuestionStar(item.questionId);
        render();
      }
    } else if (k === 'arrowleft' && md.idx > 0) {
      document.querySelector('[data-action="md-prev"]')?.click();
    } else if ((k === 'enter' || k === 'arrowright') && md.selected !== null) {
      document.querySelector('[data-action="md-next"]')?.click();
    } else if (k in idxMap && md.selected === null) {
      document.querySelector(`[data-mdidx="${idxMap[k]}"]`)?.click();
    }
    return;
  }

  // 4. 5-Min Micro-Sprint
  if (state.mode === 'sprint' && !state.sprint.finished && state.sprint.queue.length) {
    const sp = state.sprint;
    if (k === 'h' && sp.selected === null) {
      document.querySelector('[data-action="sprint-footer-hint"]')?.click();
    } else if (k === 'r') {
      document.querySelector('[data-action="sprint-speak"]')?.click();
    } else if (k === 'u') {
      document.querySelector('[data-action="sprint-mark-uncertain"]')?.click();
    } else if (k === 's') {
      const q = sp.queue[sp.idx];
      if (q) {
        toggleQuestionStar(q.id);
        render();
      }
    } else if (k === 'arrowleft' && sp.idx > 0) {
      advanceSprint(-1);
    } else if ((k === 'enter' || k === 'arrowright') && sp.selected !== null) {
      advanceSprint(1);
    } else if (k in idxMap && sp.selected === null) {
      document.querySelector(`[data-spidx="${idxMap[k]}"]`)?.click();
    }
    return;
  }

  // 5. Drill Part IV Reading
  if (state.mode === 'drill' && state.drillPart === 'p4') {
    const passage = BANK.part4[state.readingIdx];
    if (!passage) return;
    let qi = state.readingFocusQi;
    if (!passage.questions[qi] || state.readingAnswers[passage.questions[qi].id] !== undefined) {
      const openQi = passage.questions.findIndex((x) => state.readingAnswers[x.id] === undefined);
      qi = openQi >= 0 ? openQi : Math.min(qi, passage.questions.length - 1);
      state.readingFocusQi = qi;
    }
    const q = passage.questions[qi];
    if (!q) return;
    if (k in idxMap && state.readingAnswers[q.id] === undefined) {
      document.querySelector(`[data-rq-opt="${qi}:${idxMap[k]}"]`)?.click();
    } else if (k === 'h' && state.readingAnswers[q.id] === undefined) {
      if (state.readingRevealedZh[q.id]) delete state.readingRevealedZh[q.id];
      else state.readingRevealedZh[q.id] = true;
      render();
    } else if (k === 'r') {
      speakEnglish(q.prompt);
    } else if (k === 'u') {
      document.querySelector(`[data-rq-uncertain="${q.id}"]`)?.click();
    } else if (k === 'arrowleft') {
      state.readingIdx = (state.readingIdx - 1 + BANK.part4.length) % BANK.part4.length;
      state.readingEvidencePara = -1;
      state.readingFocusQi = 0;
      render();
    } else if (k === 'arrowright') {
      state.readingIdx = (state.readingIdx + 1) % BANK.part4.length;
      state.readingEvidencePara = -1;
      state.readingFocusQi = 0;
      render();
    }
    return;
  }

  // 6. Drill Part I–III
  if (state.mode !== 'drill') return;
  if (k === 'h' && state.drillSelected === null) {
    document.querySelector('[data-action="drill-footer-hint"]')?.click();
  } else if (k === 'r') {
    const q = state.drillQueue[state.drillIdx % Math.max(1, state.drillQueue.length)];
    speakEnglish(getQuestionSpeechText(q, state.drillSelected !== null));
  } else if (k === 'u') {
    document.querySelector('[data-action="drill-mark-uncertain"]')?.click();
  } else if (k === 's') {
    const q = state.drillQueue[state.drillIdx % Math.max(1, state.drillQueue.length)];
    if (q) {
      toggleQuestionStar(q.id);
      render();
    }
  } else if (k === 'arrowleft') {
    advanceDrill(-1);
  } else if (k in idxMap && state.drillSelected === null) {
    document.querySelector(`[data-didx="${idxMap[k]}"]`)?.click();
  } else if ((k === 'enter' || k === 'arrowright') && state.drillSelected !== null) {
    advanceDrill(1);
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
} else if (state.mode === 'sprint') {
  startMicroSprint();
} else {
  render();
}
