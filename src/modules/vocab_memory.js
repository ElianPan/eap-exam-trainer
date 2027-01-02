/**
 * Pure ES module for Part I–III Rapid Vocabulary Memory, Confusion-Pair Diff,
 * Collocation Anchoring, Part IV Active-Reading Signal Highlighting,
 * Cross-Part Contagion + 48h High-Yield Core, and Zero-Asset Web Audio Chimes.
 *
 * Zero top-level DOM/window assumptions: runs identically in Node.js tests, live PWA, and OSS repo.
 */

// ============================================================================
// Internal Pure String, Stemming & Escaping Utilities
// ============================================================================

function defaultEsc(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function escapeRegExp(str) {
  return String(str ?? '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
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

/**
 * Generates candidate normalized lookup keys for an English word or short phrase
 * (handles inflections like `constituted` -> `constitute`, `exemplified` -> `exemplify`,
 * `were immune to` -> `immune`, `a prerequisite` -> `prerequisite`).
 */
function candidateLookupKeys(raw) {
  const s = String(raw || '').trim().toLowerCase();
  if (!s) return [];
  const keys = [];
  const push = (k) => {
    const clean = String(k || '').trim();
    if (clean && !keys.includes(clean)) keys.push(clean);
  };

  push(s);

  // Strip leading articles / auxiliaries and trailing prepositions for phrase options
  const stripped = s
    .replace(/^(?:a|an|the|to|be|is|are|was|were|being|been)\s+/i, '')
    .replace(/\s+(?:to|of|by|in|on|for|with|from|into|as|at)$/i, '')
    .trim();
  if (stripped && stripped !== s) push(stripped);

  const expandSingle = (tok) => {
    const w = tok.replace(/^[^a-z]+|[^a-z]+$/g, '');
    if (!w) return;
    push(w);
    const st = stemWord(w);
    push(st);
    if (st && !st.endsWith('e')) push(`${st}e`);
    if (w.endsWith('ed') && w.length >= 5) {
      push(w.slice(0, -1)); // constituted -> constitute, allocated -> allocate
      push(w.slice(0, -2)); // rendered -> render
    }
    if (w.endsWith('ing') && w.length >= 6) {
      push(w.slice(0, -3));
      push(`${w.slice(0, -3)}e`);
    }
    if (w.endsWith('es') && w.length >= 5) {
      push(w.slice(0, -1)); // assumes -> assume, constitutes -> constitute
      push(w.slice(0, -2)); // assesses -> assess
    }
    if (w.endsWith('s') && w.length >= 4 && !w.endsWith('ss')) {
      push(w.slice(0, -1));
    }
    if (w.endsWith('ly') && w.length >= 6) {
      const base = w.slice(0, -2);
      push(base);
      if (base.endsWith('i')) push(`${base.slice(0, -1)}y`);
      if (base.endsWith('al')) push(base.slice(0, -2));
    }
    if (w.endsWith('ance') && w.length >= 7) push(`${w.slice(0, -4)}ant`);
    if (w.endsWith('ence') && w.length >= 7) push(`${w.slice(0, -4)}ent`);
    if (w.endsWith('ity') && w.length >= 7) {
      const b = w.slice(0, -3);
      push(b);
      push(`${b}ous`); // anonymity -> anonymous
      push(`${b}e`);
    }
    if (w.endsWith('tion') && w.length >= 7) {
      const b = w.slice(0, -4);
      push(`${b}te`);
    }
    if (w.endsWith('fication') && w.length >= 10) {
      push(`${w.slice(0, -7)}fy`); // falsification -> falsify
    }
    if (w.endsWith('fy') && w.length >= 5) {
      push(`${w.slice(0, -2)}fication`); // falsify -> falsification
    }
    if (w.endsWith('ate') && w.length >= 6) {
      push(`${w.slice(0, -1)}ion`); // fabricate -> fabrication
    }
  };

  expandSingle(stripped || s);
  // If multi-word phrase (e.g. "deceptive episodes", "borderline occurrences"), check head tokens too
  if (stripped.includes(' ')) {
    const parts = stripped.split(/\s+/).filter((p) => p.length >= 4 && !STOP_STEMS.has(p));
    for (const part of parts) expandSingle(part);
  }

  return keys;
}

/**
 * Produces a concise Chinese gloss (<= maxLen chars) suitable for inline buttons/chips.
 */
export function shortZh(raw, maxLen = 12) {
  let s = String(raw || '').trim();
  if (!s) return '';
  // Remove trailing punctuation
  s = s.replace(/[。！!？?；;，,、]+$/g, '').trim();
  // Remove long parenthetical notes when shortening
  const noParen = s.replace(/[（(][^）)]*[）)]/g, '').trim();
  if (noParen && (s.length > maxLen || /Appendix|教参|注意|高频|形近|反义|干扰|原书/i.test(s))) {
    s = noParen;
  }
  s = s.replace(/[。！!？?；;，,、]+$/g, '').trim();
  if (s.length <= maxLen) return s;

  // Try splitting on primary separators to keep first crisp sense
  const segs = s.split(/[；;，,]/).map((x) => x.trim()).filter(Boolean);
  if (segs.length > 1) {
    let acc = segs[0];
    if (acc.length <= maxLen) {
      if (segs[1] && acc.length + 1 + segs[1].length <= maxLen) {
        acc = `${acc}/${segs[1]}`;
      }
      return acc;
    }
    s = acc;
  }
  if (s.length <= maxLen) return s;

  // Try slash split if still too long
  const slashSegs = s.split(/[\/／、]/).map((x) => x.trim()).filter(Boolean);
  if (slashSegs.length > 1 && slashSegs[0].length <= maxLen) {
    if (slashSegs[1] && slashSegs[0].length + 1 + slashSegs[1].length <= maxLen) {
      return `${slashSegs[0]}/${slashSegs[1]}`;
    }
    return slashSegs[0];
  }
  return `${s.slice(0, Math.max(1, maxLen - 1))}…`;
}

// ============================================================================
// Curated Part III Collocation Anchor Map (100 Live Sentence Items)
// Guarded at runtime: anchors are only used if they actually exist in q.sentence,
// so OSS bank items sharing IDs p3_1..p3_15 cleanly fall back to auto-extraction!
// ============================================================================

const P3_CURATED_ANCHORS = {
  p3_1: ['conception'],
  p3_2: ['commonly held'],
  p3_3: ['survey', 'invalid'],
  p3_4: ['by'],
  p3_5: ['public'],
  p3_6: ['tendency'],
  p3_7: ['profitable jobs'],
  p3_8: ['formal education'],
  p3_9: ['larger', 'of'],
  p3_10: ['prospects', 'seem'],
  p3_11: ['means'],
  p3_12: ['by'],
  p3_13: ['health hazard'],
  p3_14: ['doctors'],
  p3_15: ['high among'],
  p3_16: ['sources'],
  p3_17: ['for'],
  p3_18: ['reason'],
  p3_19: ['in'],
  p3_20: ['into'],
  p3_21: ['Data'],
  p3_22: ['an', 'increase'],
  p3_23: ['assess'],
  p3_24: ['life'],
  p3_25: ['considerable', 'as to'],
  p3_26: ['biggest', 'to'],
  p3_27: ['to'],
  p3_28: ['popular misconception'],
  p3_29: ['unavoidable'],
  p3_30: ['stage'],
  p3_31: ['30 private schools'],
  p3_32: ['way'],
  p3_33: ['effect'],
  p3_34: ['well', 'that'],
  p3_35: ['physical growth'],
  p3_36: ['exerts', 'effects'],
  p3_37: ['to'],
  p3_38: ['disease'],
  p3_39: ['provide'],
  p3_40: ['important'],
  p3_41: ['symptoms'],
  p3_42: ['study'],
  p3_43: ['effects'],
  p3_44: ['It is', 'that'],
  p3_45: ['died'],
  p3_46: ['that'],
  p3_47: ['identified as'],
  p3_48: ['loss of'],
  p3_49: ['between'],
  p3_50: ['cheating'],
  p3_51: ['near future'],
  p3_52: ['problem'],
  p3_53: ['grave seriousness'],
  p3_54: ['problem'],
  p3_55: ['lives'],
  p3_56: ['on'],
  p3_57: ['belief'],
  p3_58: ['Racial discrimination'],
  p3_59: ['is that'],
  p3_60: ['academic reputation'],
  p3_61: ['exposed to', 'misconduct'],
  p3_62: ['further information'],
  p3_63: ['to deal with'],
  p3_64: ['competitors'],
  p3_65: ['warning'],
  p3_66: ['government'],
  p3_67: ['Science misconduct'],
  p3_68: ['experiments'],
  p3_69: ['rigorous investigation'],
  p3_70: ['findings'],
  p3_71: ['frequent'],
  p3_72: ['movement'],
  p3_73: ['changed'],
  p3_74: ['result'],
  p3_75: ['growth'],
  p3_76: ['beyond', 'of imagination'],
  p3_77: ['threat'],
  p3_78: ['disease'],
  p3_79: ['expressed opinions'],
  p3_80: ['approaches'],
  p3_81: ['to switch'],
  p3_82: ['investigation'],
  p3_83: ['designed for'],
  p3_84: ['managers'],
  p3_85: ['program'],
  p3_86: ['medical problems'],
  p3_87: ['problem'],
  p3_88: ['issue'],
  p3_89: ['major part'],
  p3_90: ['experiments'],
  p3_91: ['pace of change'],
  p3_92: ['unexpected problems'],
  p3_93: ['evidence'],
  p3_94: ['lengthy experiment'],
  p3_95: ['character'],
  p3_96: ['fact'],
  p3_97: ['debates'],
  p3_98: ['from'],
  p3_99: ['importance'],
  p3_100: ['interest'],
};

// Concise fallback glosses for frequent Part III distractors & academic words
// not directly listed in Part I
const EXTRA_ACADEMIC_GLOSSES = {
  accelerate: '加速',
  accord: '一致；协议',
  adverse: '不利的；有害的',
  alteration: '改变；变更',
  amplify: '放大；增强',
  anonymity: '匿名',
  approximately: '大约',
  assess: '评估；评定',
  assist: '协助；帮助',
  attempt: '尝试；试图',
  attribute: '归因于；归功于',
  augment: '增加；扩充',
  automatically: '自动地',
  bring: '带来',
  calibrate: '校准',
  catalyst: '催化剂；促成因素',
  caution: '警告；告诫',
  challenge: '挑战',
  characterize: '以…为特征',
  collaborate: '合作',
  comment: '评论',
  component: '组成部分',
  compose: '组成；构成',
  concept: '概念',
  conception: '观念；概念',
  conduct: '开展；实施',
  confidential: '机密的；保密的',
  confirm: '证实；确认',
  considerable: '相当大的',
  consultation: '咨询；会诊',
  contradict: '与…矛盾',
  contribute: '贡献；促成',
  contributor: '促成因素；贡献者',
  conventional: '传统的；常规的',
  convergence: '趋同；汇聚',
  convincingly: '令人信服地',
  corroborate: '证实；佐证',
  curtail: '削减；限制',
  depict: '描绘；描述',
  design: '设计',
  deteriorate: '恶化；退化',
  develop: '发展；形成',
  diminish: '减弱；减小',
  discrepancy: '差异；不一致',
  distinguish: '区分；辨别',
  dominate: '主导；支配',
  drastically: '剧烈地；彻底地',
  effort: '努力',
  eliminate: '消除；根除',
  embed: '嵌入；根植于',
  embrace: '包含；接受',
  empirical: '实证的；基于观察的',
  encounter: '遇到；遭遇',
  ensure: '确保',
  eradicate: '根除；消灭',
  erroneously: '错误地',
  establish: '建立；证实',
  evaporate: '蒸发；消失',
  examine: '检验；审查',
  exclusively: '专门地；排他地',
  exert: '施加（影响）',
  exotic: '奇特的；异域的',
  explain: '解释',
  exploit: '开发；利用',
  exponential: '指数级的',
  facilitate: '促进；使便利',
  fatigue: '疲惫的',
  fatigued: '疲惫的',
  fluctuation: '波动；起伏',
  fundamental: '根本的；基本的',
  generate: '引发；产生',
  heterogeneous: '异质的；多元的',
  highlight: '强调；凸显',
  impede: '阻碍；妨碍',
  implication: '暗示；潜在含义',
  impoverished: '贫困的',
  incorporate: '纳入；合并',
  incremental: '渐进的；递增的',
  institute: '制定；建立',
  intermediate: '中间的；过渡的',
  introduce: '引入；提出',
  investigate: '调查；研究',
  lengthy: '漫长的',
  manipulate: '操纵；操控',
  militate: '妨碍；不利于',
  minimal: '极小的；最低的',
  misconception: '错误观念；误解',
  novel: '新颖的',
  obstruct: '阻塞；妨碍',
  occurrence: '发生事件',
  outcome: '结果；后果',
  phenomenon: '现象',
  plan: '计划',
  possibility: '可能性',
  prestige: '威望；威信',
  prevalence: '盛行；普遍程度',
  program: '编程；设置',
  raise: '提出；提高',
  rearrange: '重新安排',
  reconcile: '使一致；调和',
  reduce: '减少',
  reiterate: '重申；反复强调',
  retain: '保持；保留',
  reverse: '扭转；逆转',
  salary: '薪水',
  secure: '谋得；确保获得',
  sensitive: '敏感的',
  solid: '确凿的；坚实的',
  student: '学生',
  suppress: '压制；隐瞒',
  synonymous: '同义的',
  target: '目标；瞄准',
  unanimity: '一致同意；共识',
  underlying: '深层的；内在的',
  underline: '强调；凸显',
  underscore: '凸显；强调',
  unprecedented: '史无前例的',
  vitally: '极其；至关重要地',
  weight: '重量；体重',
  yield: '产生；得出',
};

// ============================================================================
// Compact Curated Root / Prefix / Suffix & Memory-Hook Dictionary (<=22 chars)
// Covers all 136 live Part I words + high-frequency Part II / III / OSS words.
// ============================================================================

const MNEMONIC_HOOKS = {
  // --- Part I Unit 1 (65) ---
  shroud: '遮布/裹布→笼罩、掩盖',
  exaggerate: 'ex(出)+agger(堆)→夸大',
  doomsday: 'doom(厄运)+day→世界末日',
  destine: 'de+stine(定)→注定/指定',
  prevalent: 'pre(前)+val(强)→普遍盛行',
  perception: 'per+cept(抓)→认知/看法',
  pragmatic: 'pragma(实事)→务实实用的',
  disposal: 'dis(分)+pos(放)→处理处置',
  laypeople: 'lay(外行)+people→外行',
  interaction: 'inter(互)+act→相互作用',
  external: 'ex(外)+ternal→外部的',
  prior: 'pri(前)→先前的(prior to)',
  respondent: 'respond+ent(人)→受访者',
  administer: 'ad+minister(管)→施用/管理',
  accessible: 'ac+cess(走)+ible→易获取',
  assume: 'as+sume(拿)→无证先假定',
  indicative: 'in+dic(指)+ative→表明的',
  bias: 'bi(斜偏)→偏见/偏差',
  render: 'render sth adj→使变得…',
  coverage: 'cover(覆盖/报道)+age',
  refer: 're(回)+fer(带)→提及参考',
  constitute: 'con+stitut(立)→构成组成',
  foodstuff: 'food+stuff(料)→食品粮食',
  spice: '源自珍品species→香料调味',
  bacteria: 'bacter(小杆)+ia→细菌',
  submarine: 'sub(下)+marine(海)→潜艇',
  explicitly: 'ex(出)+plic(折)→明确地',
  assign: 'as+sign(标)→分配/指定',
  appoint: 'ap+point(点名)→任命委任',
  maximum: 'maxim(最大)+um→最大值',
  overview: 'over(俯)+view(看)→概览',
  decay: 'de(下)+cay(落)→衰变腐烂',
  differentiation: 'different+iation→区分分化',
  lichen: '音“来啃”石头→附石“地衣”',
  graze: '草grass变音→吃草/放牧',
  hazard: '骰子险局→潜在危险/危害',
  countermeasure: 'counter(反)+measure→对策',
  irradiation: 'ir+radi(辐射)→照射/辐射',
  betray: 'be+tray(交出)→暴露/背叛',
  disintegration: 'dis(拆)+integr→衰变瓦解',
  absorption: 'ab+sorb(吸)→吸收',
  affirmative: 'af+firm(坚定)→肯定的',
  agent: 'ag(作用)+ent→作用物/介质',
  initiate: 'in+it(迈步)+iate→发起',
  proportion: 'pro(按)+portion(份)→比例',
  antagonist: 'ant(反)+agon(争)→反对者',
  protagonist: 'prot(主)+agon(争)→支持者',
  alternative: 'alter(另一)→替代/其他的',
  standpoint: 'stand(站)+point→立场观点',
  leakage: 'leak(漏)+age→泄漏/渗漏',
  rank: '排位次→位居(rank high)',
  catastrophic: 'cata(下)+stroph(翻)→灾难性',
  involuntary: 'in(不)+volunt(愿)→非自愿',
  aura: '微风光环→氛围/气场',
  exemplify: 'exempli(例)+fy→举例说明',
  localize: 'local(局部)+ize→局限局部',
  cautiousness: 'caut(小心)+ness→谨慎小心',
  prerequisite: 'pre(先)+require→先决条件',
  realm: 'reg(王)+lm→王国疆域/领域',
  ring: '圆环/链环→环状物/团伙',
  deplete: 'de(去)+plet(满)→抽干耗尽',
  gloomy: 'glow微光反面→黯淡悲观的',
  rational: 'ratio(理性)+nal→理性的',
  impasse: 'im(不)+pass(过)→僵局绝境',
  integration: 'integr(完整)+ation→整合',

  // --- Part I Unit 3 (35) ---
  transfer: 'trans(跨)+fer(带)→转移',
  novel: 'nov(新)→新颖的(不修饰人)',
  guarantee: '同warrant担保→保证担保',
  unintended: 'un(非)+intend→非预期的',
  inherent: 'in(内)+her(黏)→固有的',
  vital: 'vit(生命)+al→至关重要的',
  detrimental: 'de+tri(磨损)→有害不利的',
  insertion: 'in(进)+sert(放)→插入植入',
  stunt: '压矮停长→阻碍(stunt growth)',
  immune: 'im(免)+mun(负)→免疫的',
  persist: 'per(彻)+sist(站)→持续存在',
  fragmented: 'frag(碎，同fragile)→碎裂的',
  pregnant: 'pre(前)+gn(生)→怀孕的',
  undertake: 'under+take→扛起承担/开展',
  mortality: 'mort(死)+ality→死亡率',
  supplement: 'sup+ple(填满)→补充增补',
  maturity: 'matur(熟)+ity→成熟期',
  feed: '熟词僻义(n.)→动物饲料',
  allocate: 'al+loc(位置)+ate→分配',
  trace: 'track踪迹→微量/痕迹',
  construct: 'con+struct(建)→建造构建',
  mate: 'match配对→伴侣/交配',
  infection: 'in(入)+fect(染)→感染',
  dose: 'do(给，同donate)→剂量',
  distribution: 'dis(散)+tribut(给)→分布',
  internal: 'in(内)+ternal→内部的',
  reproductive: 're+produce(产)→生殖繁殖的',
  mechanism: 'mechan(机器)+ism→机制机理',
  offspring: 'off+spring(涌出)→后代',
  wean: '音“喂完”→给幼崽/婴儿断奶',
  optimally: 'optim(最佳)+ally→最优地',
  speculate: 'spec(看)+ulate→眺望推测',
  presume: 'pre(先)+sume(拿)→推定假定',
  accumulation: 'ac+cumul(堆积)→积累',
  residue: 're(留)+sid(坐)→沉底残留物',

  // --- Part I Unit 5 (36) ---
  endemic: 'en(内)+dem(地)→地方固有/普遍',
  undermine: 'under(下)+mine(挖)→削弱',
  clandestine: 'clan(藏)+destine→秘密暗中',
  consequential: 'consequence(后果)→重大的',
  routinely: 'routine(常规)+ly→例行常规地',
  methodological: 'method+ology→方法论的',
  anonymous: 'an(无)+onym(名)→匿名的',
  accompany: 'ac+company(伴)→伴随陪同',
  distribute: 'dis(散)+tribute(给)→分发',
  accordance: 'ac+cord(心)→心一致/符合',
  deliberate: 'de+liber(秤)→权衡后故意的',
  mislead: 'mis(错)+lead(领)→误导',
  borderline: 'border(界)+line→临界模糊的',
  disclose: 'dis(开)+close(关)→披露公开',
  fax: 'facsimile缩写→发传真',
  motive: 'mot(动)+ive→做事动机',
  proximity: 'proxim(近)+ity→接近邻近',
  fabrication: 'fabric(编织)→凭空伪造捏造',
  falsification: 'false(假)+ify→添假篡改',
  suppression: 'sup(下)+press(压)→压制隐瞒',
  deletion: 'delete(删)+ion→删除删去',
  deceptive: 'de+cept(骗)+ive→欺骗性的',
  intervene: 'inter(间)+ven(来)→干预介入',
  suspect: 'sub(暗)+spect(看)→怀疑',
  episode: 'epi(附)+sode(路)→事件插曲',
  generalizability: 'general+ability→普适推广性',
  motivation: 'motiv(动)+ation→动力诱因',
  protocol: 'proto(首)+col→协议/实验方案',
  privy: 'priv(私)→知晓机密(privy to)',
  prepublication: 'pre(前)+publication→发表前',
  collaborator: 'col(共)+labor(劳)→合作者',
  optimistic: 'optim(最好)+istic→乐观的',
  ambiguous: 'ambi(两)+ig(走)→模棱两可的',
  regulatory: 'regul(规)+atory→监管调控的',
  amenable: 'a+men(引导)→易受引导/经得起',
  validity: 'val(效)+idity→有效性',

  // --- High-Yield Part II / III / OSS Academic Words ---
  adverse: 'ad+vers(反转)→不利有害的',
  deteriorate: 'deterior(更差)→恶化退化',
  corroborate: 'cor(共)+robor(强)→佐证证实',
  empirical: 'empir(实验)+ical→实证的',
  attribute: 'at+tribute(归)→归因于',
  contribute: 'con(共)+tribute(给)→贡献促成',
  discrepancy: 'dis(异)+crep(响)→差异不合',
  fluctuation: 'fluct(波浪)+ion→波动起伏',
  incorporate: 'in+corpor(体)→纳入合并',
  incremental: 'in+cre(增)+mental→渐进的',
  intermediate: 'inter(中)+medi→中间过渡的',
  manipulate: 'mani(手)+pul→用手操纵数据',
  misconception: 'mis(错)+conception→误解',
  prestige: '拉丁“威望”→声望/威信',
  reiterate: 're(再)+iter(重复)→反复重申',
  retain: 're(回)+tain(拿)→保持保留',
  unanimity: 'un(一)+anim(心)→一致共识',
  unprecedented: 'un(无)+preced(先例)→空前的',
  underscore: 'under(下)+score(划)→强调',
  eradicate: 'e(出)+radic(根)→连根根除',
  diminish: 'di+min(小)→减弱(不搭weight)',
  contradict: 'contra(反)+dict(说)→矛盾',
  exponential: 'ex+pon(放)→指数级暴涨的',
  impoverished: 'im+pover(贫，poor)→贫困的',
  conventional: 'con+vent(成俗)→传统常规的',
  exclusively: 'ex(外)+clus(关)→专门排他地',
  erroneously: 'err(错，error)+ous→错误地',
  heterogeneous: 'hetero(异)+gen(类)→异质多元',
  reconcile: 're+concil(合)→调和/使一致',
  militate: 'milit(对抗)→妨碍(against)',
  exotic: 'exo(外)+tic→域外奇特的',
  confidential: 'con+fid(信)→凭信保密/机密',
  abolish: 'ab(离)+ol→废除/取消',
  institute: 'in+stitut(立)→建立/制定',
  calibrate: 'caliber(刻度)+ate→校准',
  catalyst: 'cata+lys(解)→催化剂/促成因',
  facilitate: 'facil(易)+itate→促进便利',
  amplify: 'ampl(大)+ify→放大增强',
  curtail: 'curt(短)+ail→截短削减',
  impede: 'im(入)+ped(脚)→绊脚阻碍',
  obstruct: 'ob(挡)+struct(建)→阻塞妨碍',
};

// ============================================================================
// Part II Explain Gloss Parser (98/98 live + 10/10 OSS)
// ============================================================================

function cleanP2Clause(raw, ans) {
  let s = String(raw || '').trim();
  if (!s) return '';
  // Tidy special phrasing in 3 live Part II odd items
  if (/^主动\s*compose\s*方向相反/i.test(s)) return '主动方向相反';
  if (/greatness.*非同义/i.test(s)) return '伟大/重大(非范围)';
  if (/复制.*不可用\s*repeat/i.test(s)) return '重复(非复制实物)';
  // Strip leading "<ans>=" if captured
  if (ans) {
    s = s.replace(new RegExp(`^${escapeRegExp(ans)}\\s*[=：:]\\s*`, 'i'), '').trim();
  }
  return s;
}

function parsePart2Glosses(item) {
  const ex = String(item?.explain || '');
  const ans = String(item?.answer || '').trim();
  if (!ex) return { synZh: '', oddZh: '', synFull: '', oddFull: '' };

  const mSyn =
    ex.match(/解析：([^；;。]+)/) ||
    ex.match(/同属「[^（]+（([^）]+)）」/) ||
    ex.match(/均表示?[^「]*「([^」]+)」/);
  const synFull = mSyn ? mSyn[1].trim() : '';

  const escAns = ans ? escapeRegExp(ans) : '';
  const mAns =
    ex.match(/异类是「[^」]+」（(?:意为：)?([^）]+)）/) ||
    (escAns && ex.match(new RegExp(`[；;]\\s*(?:[^；;。]*?\\b)?${escAns}\\s*=\\s*([^。；;]+)`, 'i'))) ||
    (escAns && ex.match(new RegExp(`${escAns}\\s*表示「([^」]+)」`, 'i'))) ||
    (escAns && ex.match(new RegExp(`[；;]\\s*([^。；;]*${escAns}[^。；;]*)`, 'i')));
  const oddFull = mAns ? cleanP2Clause(mAns[1], ans) : '';

  return {
    synZh: shortZh(synFull, 10),
    oddZh: shortZh(oddFull, 10),
    synFull,
    oddFull,
  };
}

// ============================================================================
// Part III Collocation Anchor Extractor
// ============================================================================

const ANCHOR_STOP = new Set([
  'a', 'an', 'the', 'is', 'are', 'was', 'were', 'be', 'been', 'being',
  'it', 'this', 'that', 'these', 'those', 'and', 'or', 'but', 'if',
  'he', 'she', 'they', 'we', 'you', 'his', 'her', 'their', 'our', 'its',
  'one', 'some', 'many', 'very', 'can', 'will', 'would', 'could', 'should',
  'may', 'might', 'has', 'have', 'had', 'not', 'no', 'more', 'most',
  'sth', 'sb', 'adj', 'adv', 'n', 'v', 'such', 'which', 'who', 'what',
]);

const ANCHOR_PREPS = new Set([
  'to', 'by', 'with', 'into', 'of', 'for', 'from', 'in', 'on', 'as', 'at', 'against', 'out', 'up', 'over',
]);

function sentenceContainsAnchor(sentence, anchor) {
  const s = String(sentence || '');
  const a = String(anchor || '').trim();
  if (!s || !a) return false;
  // Remove blank before checking
  const noBlank = s.replace(/_{2,}/g, ' ');
  const re = new RegExp(`(?<![A-Za-z])${escapeRegExp(a)}(?![A-Za-z])`, 'i');
  return re.test(noBlank);
}

function autoExtractP3Anchors(item) {
  const sent = String(item?.sentence || item?.prompt || '');
  const src = String(item?.source || '');
  const ex = String(item?.explain || '');
  const ans = String(item?.answer || '').trim().toLowerCase();

  // 1. Negative Colloc with quoted anchor(s)
  if (src.startsWith('Colloc') && /"([^"]+)"/.test(sent)) {
    const out = [];
    const re = /"([^"]+)"/g;
    let m;
    while ((m = re.exec(sent)) !== null) {
      if (m[1] && !out.includes(m[1])) out.push(m[1]);
    }
    if (out.length) return out;
  }

  // 2. Curated map (validated against actual sentence text so OSS IDs never misfire!)
  const curated = P3_CURATED_ANCHORS[item?.id];
  if (Array.isArray(curated) && curated.length) {
    const valid = curated.filter((a) => sentenceContainsAnchor(sent, a));
    if (valid.length) return valid;
  }

  // 3. Auto-overlap with q.explain within a 5-word window around blank
  if (/_{2,}/.test(sent)) {
    const parts = sent.split(/_{2,}/);
    const beforeWords = (parts[0] || '').match(/[A-Za-z0-9']+/g) || [];
    const afterWords = (parts[1] || '').match(/[A-Za-z0-9']+/g) || [];
    const nearBefore = beforeWords.slice(-5);
    const nearAfter = afterWords.slice(0, 5);
    const immediate = new Set(
      [nearBefore[nearBefore.length - 1], nearAfter[0]].filter(Boolean).map((w) => w.toLowerCase())
    );
    const exTokens = new Set((ex.match(/[A-Za-z']+/g) || []).map((w) => w.toLowerCase()));
    const ansTokens = new Set(ans.split(/\s+/).filter(Boolean));

    const hits = [];
    // Prefer words closer to the blank first
    const orderedCandidates = [
      nearAfter[0],
      nearBefore[nearBefore.length - 1],
      nearAfter[1],
      nearBefore[nearBefore.length - 2],
      ...nearAfter.slice(2),
      ...nearBefore.slice(0, -2).reverse(),
    ].filter(Boolean);

    for (const rawW of orderedCandidates) {
      const wl = rawW.toLowerCase();
      if (ansTokens.has(wl)) continue;
      if (exTokens.has(wl) && ((!ANCHOR_STOP.has(wl) && wl.length >= 3) || (ANCHOR_PREPS.has(wl) && immediate.has(wl)))) {
        if (!hits.some((h) => h.toLowerCase() === wl)) {
          hits.push(rawW);
          if (hits.length >= 2) break;
        }
      }
    }
    if (hits.length) return hits;

    // 4. Clean fallback: closest non-stopword content word adjacent to blank
    for (const rawW of orderedCandidates) {
      const wl = rawW.toLowerCase();
      if (!ANCHOR_STOP.has(wl) && !ANCHOR_PREPS.has(wl) && wl.length >= 4 && !ansTokens.has(wl)) {
        return [rawW];
      }
    }
  }

  return [];
}

// ============================================================================
// 1. buildVocabMemoryIndex(bank, memo)
// ============================================================================

/**
 * Builds unified lookup indices for Part I–III post-answer glosses, wrong-pick diffs,
 * lookalike chips, and Part III collocation anchors.
 *
 * @param {object} bank
 * @param {object} [memo]
 * @returns {{
 *   p1ByWord: Record<string, { id: string, answer: string, zh: string, def: string, unit: number }>,
 *   p1ById: Record<string, { id: string, answer: string, zh: string, def: string, unit: number }>,
 *   p2GlossMap: Record<string, { synZh: string, oddZh: string, synFull: string, oddFull: string }>,
 *   p3AnchorMap: Record<string, string[]>,
 *   wordGlossMap: Record<string, string>
 * }}
 */
export function buildVocabMemoryIndex(bank, memo = null) {
  const p1ByWord = {};
  const p1ById = {};
  const p2GlossMap = {};
  const p3AnchorMap = {};
  const glossPrio = new Map(); // key -> { zh, prio }

  const upsertGloss = (rawWord, rawZh, prio) => {
    const zh = shortZh(rawZh, 12);
    if (!rawWord || !zh) return;
    const wl = String(rawWord).trim().toLowerCase();
    if (!wl) return;
    const cur = glossPrio.get(wl);
    if (!cur || prio > cur.prio) {
      glossPrio.set(wl, { zh, prio });
    }
    const st = stemWord(wl);
    if (st && st.length >= 4 && !STOP_STEMS.has(st)) {
      const curS = glossPrio.get(st);
      if (!curS || prio - 1 > curS.prio) {
        glossPrio.set(st, { zh, prio: prio - 1 });
      }
    }
  };

  // Seed curated academic fallback glosses at low priority (2)
  for (const [w, zh] of Object.entries(EXTRA_ACADEMIC_GLOSSES)) {
    upsertGloss(w, zh, 2);
  }

  // 1. Part I (highest priority 10)
  for (const item of bank?.part1 || []) {
    if (!item?.id || !item?.answer) continue;
    const rec = {
      id: String(item.id),
      answer: String(item.answer).trim(),
      zh: String(item.zh || '').trim(),
      def: String(item.def || '').trim(),
      unit: Number(item.unit) || 0,
    };
    const key = rec.answer.toLowerCase();
    p1ByWord[key] = rec;
    p1ById[rec.id] = rec;
    upsertGloss(rec.answer, rec.zh, 10);
  }

  // 2. Part II gloss map + medium/low priority word glosses
  for (const item of bank?.part2 || []) {
    if (!item?.id) continue;
    const parsed = parsePart2Glosses(item);
    p2GlossMap[String(item.id)] = parsed;
    if (parsed.oddZh) upsertGloss(item.answer, parsed.oddZh, 5);
    if (parsed.synZh) {
      for (const s of item.syns || []) {
        upsertGloss(s, parsed.synZh, 3);
      }
    }
  }

  // 3. Part III anchors + answer glosses (priority 8)
  for (const item of bank?.part3 || []) {
    if (!item?.id) continue;
    const qid = String(item.id);
    p3AnchorMap[qid] = autoExtractP3Anchors(item);

    if (!String(item.source || '').startsWith('Colloc')) {
      const ex = String(item.explain || '');
      const m =
        ex.match(/=\s*([^（(。；;]+)/) ||
        ex.match(/→\s*[A-Za-z][A-Za-z /\-]*（([^）]+)）/) ||
        ex.match(/意为「([^」]+)」/);
      if (m && m[1]) {
        upsertGloss(item.answer, m[1], 8);
      }
    }
  }

  // 4. Memo dictionary enrichment (priority 6)
  for (const sec of memo?.sections || []) {
    if (!['part1', 'part2', 'part3'].includes(sec?.id)) continue;
    for (const grp of sec.groups || []) {
      for (const it of grp.items || []) {
        if (grp.id === 'g_p2_app') {
          const m = String(it.back || '').match(/正式词：\s*([A-Za-z][A-Za-z -]*?)（([^）]+)）/);
          if (m) upsertGloss(m[1], m[2], 7);
        } else if (grp.id === 'g_p3_sent') {
          const note = String(it.note || '');
          const re = /([A-Za-z][A-Za-z -]{2,24})\s*=\s*([^；;。，,]+)/g;
          let m;
          while ((m = re.exec(note)) !== null) {
            upsertGloss(m[1], m[2], 6);
          }
        }
      }
    }
  }

  const wordGlossMap = {};
  for (const [k, v] of glossPrio.entries()) {
    wordGlossMap[k] = v.zh;
  }

  return {
    p1ByWord,
    p1ById,
    p2GlossMap,
    p3AnchorMap,
    wordGlossMap,
  };
}

function lookupStemGloss(rawWord, memIndex) {
  if (!rawWord) return '';
  const p1ByWord = memIndex?.p1ByWord || {};
  const map = memIndex?.wordGlossMap || {};
  const keys = candidateLookupKeys(rawWord);
  for (const k of keys) {
    if (p1ByWord[k]?.zh) return shortZh(p1ByWord[k].zh, 12);
    if (map[k]) return map[k];
  }
  // Fallback directly to built-in academic map even if memIndex wasn't passed
  for (const k of keys) {
    if (EXTRA_ACADEMIC_GLOSSES[k]) return shortZh(EXTRA_ACADEMIC_GLOSSES[k], 12);
  }
  return '';
}

// ============================================================================
// 2. getOptionPostMeta(q, opt, memIndex)
// ============================================================================

/**
 * Returns post-answer inline gloss / badge metadata for a single `.opt-btn`.
 *
 * @param {object} q
 * @param {string} opt
 * @param {object} memIndex
 * @returns {{ gloss: string, badge: string, badgeCls: string }}
 */
export function getOptionPostMeta(q, opt, memIndex) {
  if (!q || !opt) return { gloss: '', badge: '', badgeCls: '' };
  const part = q.part;

  if (part === 'p1') {
    const low = String(opt).trim().toLowerCase();
    const rec = memIndex?.p1ByWord?.[low];
    const gloss = rec ? shortZh(rec.zh, 12) : lookupStemGloss(opt, memIndex);
    return { gloss, badge: '', badgeCls: '' };
  }

  if (part === 'p2') {
    const g = memIndex?.p2GlossMap?.[q.id] || parsePart2Glosses(q);
    if (opt === q.answer) {
      return {
        gloss: '',
        badge: g?.oddZh ? `异类·${g.oddZh}` : '异类',
        badgeCls: 'odd-tag',
      };
    }
    return {
      gloss: '',
      badge: g?.synZh ? `同义·${g.synZh}` : '同义群',
      badgeCls: 'syn-tag',
    };
  }

  if (part === 'p3') {
    return {
      gloss: lookupStemGloss(opt, memIndex),
      badge: '',
      badgeCls: '',
    };
  }

  return { gloss: '', badge: '', badgeCls: '' };
}

// ============================================================================
// 3. getWrongPickDiff(q, chosenOpt, memIndex)
// ============================================================================

function hasOverlappingZh(a, b) {
  if (!a || !b) return false;
  const tok = (s) =>
    String(s)
      .replace(/[（(][^）)]*[）)]/g, '')
      .split(/[；;、，,/／\s]+/)
      .map((x) => x.trim())
      .filter((x) => x.length >= 2);
  const setA = new Set(tok(a));
  for (const t of tok(b)) {
    if (setA.has(t)) return true;
  }
  return shortZh(a, 10) === shortZh(b, 10);
}

/**
 * Generates an instant side-by-side wrong-pick vs correct-answer contrast object
 * when the learner picks a wrong option in Part I or Part III.
 *
 * @param {object} q
 * @param {string} chosenOpt
 * @param {object} memIndex
 * @returns {{ text: string, chosenWord: string, chosenGloss: string, answerWord: string, answerGloss: string, chosenDef: string, answerDef: string } | null}
 */
export function getWrongPickDiff(q, chosenOpt, memIndex) {
  if (!q || !chosenOpt || chosenOpt === q.answer) return null;
  if (q.part !== 'p1' && q.part !== 'p3') return null;

  const chosenLow = String(chosenOpt).trim().toLowerCase();
  const ansLow = String(q.answer || '').trim().toLowerCase();
  const chosenRec = memIndex?.p1ByWord?.[chosenLow] || null;
  const ansRec = memIndex?.p1ByWord?.[ansLow] || null;

  const chosenGloss = chosenRec?.zh || lookupStemGloss(chosenOpt, memIndex);
  const answerGloss = ansRec?.zh || lookupStemGloss(q.answer, memIndex);
  const chosenDef = chosenRec?.def || '';
  const answerDef = ansRec?.def || '';

  if (q.part === 'p1') {
    if (!chosenGloss && !answerGloss) return null;
    const overlap = hasOverlappingZh(chosenGloss, answerGloss);
    let text;
    if (overlap && chosenDef && answerDef) {
      const cDefShort = chosenDef.length > 52 ? `${chosenDef.slice(0, 50)}…` : chosenDef;
      const aDefShort = answerDef.length > 52 ? `${answerDef.slice(0, 50)}…` : answerDef;
      text = `⚠️ 你选了 ${chosenOpt}（${chosenGloss} — ${cDefShort}） ≠ 正解 ${q.answer}（${answerGloss} — ${aDefShort}）`;
    } else {
      text = `⚠️ 你选了 ${chosenOpt}${chosenGloss ? `（${chosenGloss}）` : ''} ≠ 正解 ${q.answer}${answerGloss ? `（${answerGloss}）` : ''}`;
    }
    return {
      text,
      chosenWord: chosenOpt,
      chosenGloss,
      answerWord: q.answer,
      answerGloss,
      chosenDef,
      answerDef,
    };
  }

  // Part III
  const collocSum = getCollocSummary(q);
  if (collocSum) {
    const text = `⚠️ 你选了 ${chosenOpt}${chosenGloss ? `（${chosenGloss}）` : ''} 可正常搭配「${collocSum.anchor}」，真正不可搭的是 ${q.answer}${answerGloss ? `（${answerGloss}）` : ''}`;
    return {
      text,
      chosenWord: chosenOpt,
      chosenGloss,
      answerWord: q.answer,
      answerGloss,
      chosenDef,
      answerDef,
    };
  }

  if (!chosenGloss && !answerGloss) return null;
  const text = `⚠️ 你选了 ${chosenOpt}${chosenGloss ? `（${chosenGloss}）` : ''} ≠ 正解 ${q.answer}${answerGloss ? `（${answerGloss}）` : ''}`;
  return {
    text,
    chosenWord: chosenOpt,
    chosenGloss,
    answerWord: q.answer,
    answerGloss,
    chosenDef,
    answerDef,
  };
}

// ============================================================================
// 4. getLookalikeTwinChips(q, p1MetaMap, memIndex)
// ============================================================================

/**
 * Returns up to 3 lookalike twin objects from `p1MetaMap[q.id].lookalikes`
 * for the Part I auto `易混词对比卡`.
 *
 * @param {object} q
 * @param {Record<string, { lookalikes?: string[] }>} p1MetaMap
 * @param {object} memIndex
 * @returns {Array<{ id: string, word: string, zh: string }>}
 */
export function getLookalikeTwinChips(q, p1MetaMap, memIndex) {
  if (!q || q.part !== 'p1' || !p1MetaMap || !memIndex) return [];
  const rawList = Array.isArray(p1MetaMap[q.id]?.lookalikes) ? p1MetaMap[q.id].lookalikes : [];
  if (!rawList.length) return [];

  const ansLow = String(q.answer || '').trim().toLowerCase();
  const seen = new Set(ansLow ? [ansLow] : []);
  const chips = [];

  for (const ref of rawList) {
    const key = String(ref || '').trim();
    if (!key) continue;
    const rec = memIndex.p1ById?.[key] || memIndex.p1ByWord?.[key.toLowerCase()];
    if (!rec || rec.id === q.id) continue;
    const wl = rec.answer.toLowerCase();
    if (seen.has(wl)) continue;
    seen.add(wl);
    chips.push({
      id: rec.id,
      word: rec.answer,
      zh: shortZh(rec.zh, 12),
    });
    if (chips.length >= 3) break;
  }

  return chips;
}

// ============================================================================
// 5. getMnemonicHook(word)
// ============================================================================

/**
 * Looks up a concise (<=22 chars) root/prefix/suffix or memory hook for an English word.
 * Handles inflected forms and short Part III phrases cleanly.
 *
 * @param {string} word
 * @returns {string}
 */
export function getMnemonicHook(word) {
  if (!word) return '';
  const keys = candidateLookupKeys(word);
  for (const k of keys) {
    if (MNEMONIC_HOOKS[k]) return MNEMONIC_HOOKS[k];
  }
  return '';
}

// ============================================================================
// 6. formatPromptEnhanced(q, opts) & getCollocSummary(q)
// ============================================================================

function highlightNegationInEscaped(escapedText) {
  return String(escapedText || '')
    .replace(/\bNOT\b/g, '<span class="neg-hl">NOT</span>')
    .replace(/「不是」/g, '<span class="neg-hl">「不是」</span>');
}

/**
 * Highlights anchor phrases in a raw text segment safely before HTML escaping.
 * When `preferSide` is `'end'` or `'start'`, picks the occurrence closest to the blank.
 */
function renderSegmentWithAnchors(rawSeg, anchors, preferSide, esc) {
  if (!rawSeg) return '';
  if (!Array.isArray(anchors) || !anchors.length) {
    return highlightNegationInEscaped(esc(rawSeg));
  }

  const spans = [];
  for (const rawAnchor of anchors) {
    const a = String(rawAnchor || '').trim();
    if (!a) continue;
    const re = new RegExp(`(?<![A-Za-z])${escapeRegExp(a)}(?![A-Za-z])`, 'gi');
    const matches = [];
    let m;
    while ((m = re.exec(rawSeg)) !== null) {
      matches.push({ start: m.index, end: m.index + m[0].length });
    }
    if (!matches.length) continue;
    const chosen = preferSide === 'end' ? matches[matches.length - 1] : matches[0];
    spans.push(chosen);
  }

  if (!spans.length) {
    return highlightNegationInEscaped(esc(rawSeg));
  }

  // Sort & drop overlapping spans (prefer longer or earlier)
  spans.sort((a, b) => a.start - b.start || (b.end - b.start) - (a.end - a.start));
  const merged = [];
  for (const sp of spans) {
    if (!merged.length || sp.start >= merged[merged.length - 1].end) {
      merged.push(sp);
    }
  }

  let out = '';
  let cursor = 0;
  for (const sp of merged) {
    if (sp.start > cursor) {
      out += highlightNegationInEscaped(esc(rawSeg.slice(cursor, sp.start)));
    }
    out += `<mark class="colloc-anchor">${esc(rawSeg.slice(sp.start, sp.end))}</mark>`;
    cursor = sp.end;
  }
  if (cursor < rawSeg.length) {
    out += highlightNegationInEscaped(esc(rawSeg.slice(cursor)));
  }
  return out;
}

/**
 * Formats a Part I–IV question prompt with:
 * - XSS-safe HTML escaping
 * - `NOT` / `「不是」` visual alerts (`.neg-hl`)
 * - Quoted `Colloc` anchor highlights (`.colloc-anchor`)
 * - Part III blank pill (`.blank-pill`, `.filled`, `.wrong-fill`)
 * - Post-answer collocating frame word highlights (`.colloc-anchor`)
 *
 * @param {object} q
 * @param {{ done?: boolean, selectedOpt?: string|null, memIndex?: object|null, esc?: Function }} [opts]
 * @returns {string}
 */
export function formatPromptEnhanced(q, opts = {}) {
  if (!q) return '';
  const { done = false, selectedOpt = null, memIndex = null, esc = defaultEsc } = opts || {};
  const escapeFn = typeof esc === 'function' ? esc : defaultEsc;

  if (q.part === 'p2') {
    return `找出 <span class="neg-hl">NOT</span> / <span class="neg-hl">「不是」</span> 其余 3 词同义词的异类：`;
  }

  const rawText = String(q.prompt || q.sentence || '');

  if (q.part === 'p3') {
    // Case A: Negative Colloc with quoted anchor(s) and no blank
    if (!/_{2,}/.test(rawText) && /"([^"]+)"/.test(rawText)) {
      let out = '';
      let cursor = 0;
      const re = /"([^"]+)"/g;
      let m;
      while ((m = re.exec(rawText)) !== null) {
        if (m.index > cursor) {
          out += highlightNegationInEscaped(escapeFn(rawText.slice(cursor, m.index)));
        }
        out += `<mark class="colloc-anchor">${escapeFn(m[0])}</mark>`;
        cursor = m.index + m[0].length;
      }
      if (cursor < rawText.length) {
        out += highlightNegationInEscaped(escapeFn(rawText.slice(cursor)));
      }
      return out;
    }

    // Case B: Sentence with blank(s) `_{2,}`
    const blankMatch = rawText.match(/_{2,}/);
    if (blankMatch) {
      const idx = blankMatch.index;
      const before = rawText.slice(0, idx);
      const after = rawText.slice(idx + blankMatch[0].length);

      let blankHtml;
      if (!done) {
        blankHtml = '<span class="blank-pill">______</span>';
      } else if (selectedOpt && selectedOpt !== q.answer) {
        blankHtml = `<span class="blank-pill wrong-fill">${escapeFn(selectedOpt)}</span> <span class="blank-pill filled">${escapeFn(q.answer)}</span>`;
      } else {
        blankHtml = `<span class="blank-pill filled">${escapeFn(q.answer)}</span>`;
      }

      if (!done) {
        return `${highlightNegationInEscaped(escapeFn(before))}${blankHtml}${highlightNegationInEscaped(escapeFn(after))}`;
      }

      const anchors = memIndex?.p3AnchorMap?.[q.id] || autoExtractP3Anchors(q);
      // Partition anchors to whichever side of the blank contains them closest
      const beforeAnchors = [];
      const afterAnchors = [];
      for (const a of anchors) {
        const inBefore = sentenceContainsAnchor(before, a);
        const inAfter = sentenceContainsAnchor(after, a);
        if (inBefore && inAfter) {
          // Pick whichever side has the anchor closer to the blank
          const re = new RegExp(`(?<![A-Za-z])${escapeRegExp(a)}(?![A-Za-z])`, 'gi');
          let lastBeforeEnd = -1;
          let m;
          while ((m = re.exec(before)) !== null) lastBeforeEnd = m.index + m[0].length;
          const distBefore = before.length - lastBeforeEnd;
          re.lastIndex = 0;
          const firstAfter = re.exec(after);
          const distAfter = firstAfter ? firstAfter.index : Infinity;
          if (distAfter <= distBefore) afterAnchors.push(a);
          else beforeAnchors.push(a);
        } else if (inAfter) {
          afterAnchors.push(a);
        } else if (inBefore) {
          beforeAnchors.push(a);
        }
      }

      const beforeHtml = renderSegmentWithAnchors(before, beforeAnchors, 'end', escapeFn);
      const afterHtml = renderSegmentWithAnchors(after, afterAnchors, 'start', escapeFn);
      return `${beforeHtml}${blankHtml}${afterHtml}`;
    }
  }

  return highlightNegationInEscaped(escapeFn(rawText));
}

/**
 * Returns structured red/green collocation summary for negative `Colloc` questions
 * (e.g. `Which verb does NOT collocate with "concept"?`), or `null` otherwise.
 *
 * @param {object} q
 * @returns {{ anchor: string, badWord: string, goodWords: string[], badPair: string, goodPairs: string } | null}
 */
export function getCollocSummary(q) {
  if (!q || q.part !== 'p3') return null;
  const text = String(q.prompt || q.sentence || '');
  if (!/\bNOT\b/i.test(text)) return null;
  const anchorMatch = text.match(/"([^"]+)"/);
  if (!anchorMatch || !anchorMatch[1]) return null;

  const anchor = anchorMatch[1].trim();
  const badWord = String(q.answer || '').trim();
  const opts = Array.isArray(q.options) ? q.options : Array.isArray(q._options) ? q._options : [];
  const goodWords = opts.filter((o) => o && o !== badWord);
  if (!badWord || !goodWords.length) return null;

  // "Which noun does NOT collocate with ..." -> anchor precedes noun (e.g. "novel student", "diminish weight")
  // "Which verb does NOT collocate with ..." -> verb precedes anchor (e.g. "administer concept")
  const anchorFirst = /\bwhich\s+noun\b/i.test(text);
  const badPair = anchorFirst ? `❌ 错搭：${anchor} ${badWord}` : `❌ 错搭：${badWord} ${anchor}`;
  const goodPairs = anchorFirst
    ? `✅ 正搭：${anchor} + ${goodWords.join(' / ')}`
    : `✅ 正搭：${goodWords.join(' / ')} + ${anchor}`;

  return { anchor, badWord, goodWords, badPair, goodPairs };
}

/**
 * Concise speech string for auto-pronounce on answer reveal (~0.6s) without blocking rapid drill.
 *
 * @param {object} q
 * @returns {string}
 */
export function getRevealSpeechText(q) {
  if (!q || !q.answer) return '';
  return String(q.answer).trim();
}

// ============================================================================
// 7. Part IV Active-Reading Signal Highlighter & Extreme Trap Highlighter
// ============================================================================

const READING_SIGNAL_TIERS = [
  {
    cls: 'sig-contrast',
    phrases: [
      'on the other hand',
      'in spite of',
      'rather than',
      'even though',
      'in contrast',
      'by contrast',
      'instead of',
      'nevertheless',
      'nonetheless',
      'conversely',
      'although',
      'whereas',
      'however',
      'despite',
      'instead',
      'unlike',
      'yet',
    ],
  },
  {
    cls: 'sig-finding',
    phrases: [
      'demonstrated',
      'demonstrates',
      'demonstrate',
      'underscored',
      'underscores',
      'underscore',
      'highlighted',
      'highlights',
      'highlight',
      'indicated',
      'indicates',
      'indicate',
      'concluded',
      'concludes',
      'conclude',
      'confirmed',
      'confirms',
      'confirm',
      'revealed',
      'reveals',
      'reveal',
      'findings',
      'evidence',
      'results',
      'showed',
      'shown',
      'shows',
      'found',
      'finds',
    ],
  },
  {
    cls: 'sig-hedge',
    phrases: [
      'not necessarily',
      'tended to',
      'tends to',
      'tend to',
      'appears to',
      'appear to',
      'seems to',
      'seem to',
      'limitations',
      'limitation',
      'potentially',
      'speculated',
      'speculates',
      'speculate',
      'suggesting',
      'suggested',
      'suggests',
      'suggest',
      'cautioned',
      'cautious',
      'caution',
      'possibly',
      'unlikely',
      'tentative',
      'partially',
      'uncertain',
      'likely',
      'rarely',
      'seldom',
      'merely',
      'might',
      'may',
    ],
  },
];

// Build one combined longest-first word-boundary RegExp + lowercase -> class map
const SIGNAL_CLASS_MAP = new Map();
const ALL_SIGNAL_PHRASES = [];
for (const tier of READING_SIGNAL_TIERS) {
  for (const ph of tier.phrases) {
    const low = ph.toLowerCase();
    if (!SIGNAL_CLASS_MAP.has(low)) {
      SIGNAL_CLASS_MAP.set(low, tier.cls);
      ALL_SIGNAL_PHRASES.push(ph);
    }
  }
}
ALL_SIGNAL_PHRASES.sort((a, b) => b.length - a.length);
const COMBINED_SIGNAL_RE = new RegExp(
  `(?<![A-Za-z])(?:${ALL_SIGNAL_PHRASES.map(escapeRegExp).join('|')})(?![A-Za-z])`,
  'gi'
);

/**
 * Highlights 3 academic active-reading signal tiers in a Part IV paragraph:
 * - `.sig-contrast` (contrast/concession)
 * - `.sig-finding` (empirical findings/conclusions)
 * - `.sig-hedge` (hedging/caution/limitations)
 *
 * 100% XSS-safe (escapes every raw slice via `esc` before wrapping `<mark>`).
 *
 * @param {string} text
 * @param {boolean} enabled
 * @param {Function} [esc]
 * @returns {string}
 */
export function highlightReadingSignals(text, enabled, esc = defaultEsc) {
  const escapeFn = typeof esc === 'function' ? esc : defaultEsc;
  const raw = String(text ?? '');
  if (!raw) return '';
  if (!enabled) return escapeFn(raw);

  COMBINED_SIGNAL_RE.lastIndex = 0;
  let out = '';
  let cursor = 0;
  let m;
  while ((m = COMBINED_SIGNAL_RE.exec(raw)) !== null) {
    if (m.index > cursor) {
      out += escapeFn(raw.slice(cursor, m.index));
    }
    const cls = SIGNAL_CLASS_MAP.get(m[0].toLowerCase()) || 'sig-finding';
    out += `<mark class="${cls}">${escapeFn(m[0])}</mark>`;
    cursor = m.index + m[0].length;
  }
  if (cursor < raw.length) {
    out += escapeFn(raw.slice(cursor));
  }
  return out;
}

const EXTREME_OPTION_RE =
  /(?<![A-Za-z])(?:exclusively|completely|definitively|definitive|universally|absolutely|inevitably|entirely|totally|always|solely|never|only|all)(?![A-Za-z])/gi;

/**
 * Highlights extreme absolute trap words inside wrong Part IV options post-answer.
 * 100% XSS-safe.
 *
 * @param {string} text
 * @param {boolean} enabled
 * @param {Function} [esc]
 * @returns {string}
 */
export function highlightExtremeOptionWords(text, enabled, esc = defaultEsc) {
  const escapeFn = typeof esc === 'function' ? esc : defaultEsc;
  const raw = String(text ?? '');
  if (!raw) return '';
  if (!enabled) return escapeFn(raw);

  EXTREME_OPTION_RE.lastIndex = 0;
  let out = '';
  let cursor = 0;
  let m;
  while ((m = EXTREME_OPTION_RE.exec(raw)) !== null) {
    if (m.index > cursor) {
      out += escapeFn(raw.slice(cursor, m.index));
    }
    out += `<mark class="trap-extreme">${escapeFn(m[0])}</mark>`;
    cursor = m.index + m[0].length;
  }
  if (cursor < raw.length) {
    out += escapeFn(raw.slice(cursor));
  }
  return out;
}

// ============================================================================
// 8. computeContagionAndCore48h(bank, mistakesMap, crossPartMap)
// ============================================================================

function extractMistakeIdSet(mistakesInput) {
  const out = new Set();
  if (!mistakesInput) return out;
  if (mistakesInput instanceof Set) {
    for (const v of mistakesInput) {
      if (typeof v === 'string' && v.trim()) out.add(v.trim());
    }
    return out;
  }
  if (Array.isArray(mistakesInput)) {
    for (const v of mistakesInput) {
      if (typeof v === 'string' && v.trim()) out.add(v.trim());
      else if (v && typeof v === 'object') {
        const id = String(v.questionId || v.id || '').trim();
        if (id) out.add(id);
      }
    }
    return out;
  }
  if (typeof mistakesInput === 'object') {
    for (const [k, v] of Object.entries(mistakesInput)) {
      if (!v) continue;
      if (typeof v === 'object') {
        const id = String(v.questionId || v.id || k).trim();
        if (id) out.add(id);
      } else if (k.trim()) {
        out.add(k.trim());
      }
    }
  }
  return out;
}

function extractTextStems(text) {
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

/**
 * Computes:
 * 1. `p1MissedWords`: Set of Part I words currently in `mistakesMap`.
 * 2. `contagionQids`: Map of Part II/III question ID -> missed Part I word(s) it touches
 *    (answer, options, synonyms, or sentence).
 * 3. `core48hByPart`: `{ p1: Set, p2: Set, p3: Set }` high-yield 48h exam core
 *    (`p1`: `crossPart>=3`; `p2`: `p2_app` + `crossPart>=3`; `p3`: `Colloc` + `P180` + `crossPart>=3`).
 * 4. `core48hAll`: convenience Set union of `core48hByPart.{p1,p2,p3}`.
 *
 * @param {object} bank
 * @param {object|Array|Set} [mistakesMap={}]
 * @param {Record<string, { score?: number }>} [crossPartMap={}]
 * @returns {{
 *   p1MissedWords: Set<string>,
 *   contagionQids: Map<string, string[]>,
 *   core48hByPart: { p1: Set<string>, p2: Set<string>, p3: Set<string> },
 *   core48hAll: Set<string>
 * }}
 */
export function computeContagionAndCore48h(bank, mistakesMap = {}, crossPartMap = {}) {
  const mistakeIds = extractMistakeIdSet(mistakesMap);
  const cpMap = crossPartMap && typeof crossPartMap === 'object' ? crossPartMap : {};

  const p1MissedWords = new Set();
  const missedStemToWords = new Map(); // stem -> string[]
  const core48hByPart = {
    p1: new Set(),
    p2: new Set(),
    p3: new Set(),
  };

  for (const q of bank?.part1 || []) {
    const qid = String(q?.id || '');
    if (!qid) continue;
    if ((Number(cpMap[qid]?.score) || 1) >= 3) {
      core48hByPart.p1.add(qid);
    }
    if (mistakeIds.has(qid) && q.answer) {
      const w = String(q.answer).trim().toLowerCase();
      p1MissedWords.add(w);
      const st = stemWord(w);
      if (st.length >= 4 && !STOP_STEMS.has(st)) {
        if (!missedStemToWords.has(st)) missedStemToWords.set(st, []);
        if (!missedStemToWords.get(st).includes(w)) missedStemToWords.get(st).push(w);
      }
      // Also index base forms (e.g. falsification -> falsify, fabrication -> fabricate)
      for (const ck of candidateLookupKeys(w)) {
        const cst = stemWord(ck);
        if (cst.length >= 4 && !STOP_STEMS.has(cst)) {
          if (!missedStemToWords.has(cst)) missedStemToWords.set(cst, []);
          if (!missedStemToWords.get(cst).includes(w)) missedStemToWords.get(cst).push(w);
        }
      }
    }
  }

  const contagionQids = new Map();

  // Scan Part II
  for (const q of bank?.part2 || []) {
    const qid = String(q?.id || '');
    if (!qid) continue;
    if (qid.startsWith('p2_app') || (Number(cpMap[qid]?.score) || 1) >= 3) {
      core48hByPart.p2.add(qid);
    }
    if (missedStemToWords.size > 0) {
      const hitWords = [];
      const tokens = [q.answer, ...(q.options || []), ...(q.syns || [])].join(' ');
      for (const st of extractTextStems(tokens)) {
        const ws = missedStemToWords.get(st);
        if (ws) {
          for (const w of ws) {
            if (!hitWords.includes(w)) hitWords.push(w);
          }
        }
      }
      if (hitWords.length) contagionQids.set(qid, hitWords);
    }
  }

  // Scan Part III
  for (const q of bank?.part3 || []) {
    const qid = String(q?.id || '');
    if (!qid) continue;
    const src = String(q.source || '');
    if (src.startsWith('Colloc') || src.startsWith('P180') || (Number(cpMap[qid]?.score) || 1) >= 3) {
      core48hByPart.p3.add(qid);
    }
    if (missedStemToWords.size > 0) {
      const hitWords = [];
      const tokens = [q.answer, ...(q.options || []), q.sentence || q.prompt || ''].join(' ');
      for (const st of extractTextStems(tokens)) {
        const ws = missedStemToWords.get(st);
        if (ws) {
          for (const w of ws) {
            if (!hitWords.includes(w)) hitWords.push(w);
          }
        }
      }
      if (hitWords.length) contagionQids.set(qid, hitWords);
    }
  }

  const core48hAll = new Set([
    ...core48hByPart.p1,
    ...core48hByPart.p2,
    ...core48hByPart.p3,
  ]);

  return {
    p1MissedWords,
    contagionQids,
    core48hByPart,
    core48hAll,
  };
}

// ============================================================================
// 9. playUiSound(kind) — Zero-Asset Offline Web Audio API Micro-Chime
// ============================================================================

let sharedAudioCtx = null;

function getAudioContext() {
  if (typeof window === 'undefined') return null;
  const Ctx = window.AudioContext || window.webkitAudioContext;
  if (!Ctx) return null;
  if (!sharedAudioCtx) {
    sharedAudioCtx = new Ctx();
  }
  if (sharedAudioCtx.state === 'suspended') {
    sharedAudioCtx.resume?.().catch(() => {});
  }
  return sharedAudioCtx;
}

function scheduleTone(ctx, freq, startOffset, duration, peakGain, type = 'sine', endFreq = null) {
  const now = ctx.currentTime + startOffset;
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, now);
  if (endFreq && endFreq !== freq) {
    osc.frequency.exponentialRampToValueAtTime(endFreq, now + duration);
  }
  gain.gain.setValueAtTime(0.0001, now);
  gain.gain.linearRampToValueAtTime(peakGain, now + 0.01);
  gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);
  osc.connect(gain);
  gain.connect(ctx.destination);
  osc.start(now);
  osc.stop(now + duration + 0.015);
}

/**
 * Plays a subtle zero-asset Web Audio API micro-chime.
 * Safe no-op in Node.js or unsupported browsers.
 *
 * @param {'ok'|'bad'|'tap'|'win'} kind
 */
export function playUiSound(kind) {
  if (typeof window === 'undefined') return;
  try {
    const ctx = getAudioContext();
    if (!ctx) return;
    if (kind === 'ok') {
      scheduleTone(ctx, 523.25, 0, 0.085, 0.06, 'sine');
      scheduleTone(ctx, 783.99, 0.065, 0.12, 0.065, 'sine');
    } else if (kind === 'bad') {
      scheduleTone(ctx, 196.0, 0, 0.11, 0.055, 'triangle', 155.56);
    } else if (kind === 'tap') {
      scheduleTone(ctx, 640.0, 0, 0.024, 0.032, 'sine');
    } else if (kind === 'win') {
      scheduleTone(ctx, 523.25, 0, 0.09, 0.055, 'sine');
      scheduleTone(ctx, 659.25, 0.075, 0.09, 0.055, 'sine');
      scheduleTone(ctx, 783.99, 0.15, 0.1, 0.06, 'sine');
      scheduleTone(ctx, 1046.5, 0.225, 0.18, 0.065, 'sine');
    }
  } catch {
    // Ignore autoplay/audio restriction errors gracefully
  }
}
