// Shared smart proficiency analytics engine (runs in both Node.js backend API and browser client)

export function extractP3Prefix(source) {
  return String(source || '').split(/\s*[#·:]\s*/)[0].trim();
}

function p3UnitLabel(prefix) {
  if (/^U\d+$/.test(prefix)) return `Unit ${prefix.slice(1)}`;
  if (prefix === 'P180') return 'P180 正式词';
  if (prefix === 'Colloc') return '学术错搭排雷';
  if (prefix === 'Formal') return '正式学术词汇';
  return prefix || '其他';
}

export function buildBankIndex(bank, memo) {
  const p1 = (bank?.part1 || []).map((x) => ({
    id: String(x.id),
    unit: String(x.unit),
  }));
  const p2 = (bank?.part2 || []).map((x) => ({
    id: String(x.id),
    bucket: String(x.id).startsWith('p2_odd') ? 'odd' : 'grp',
  }));
  const p3 = (bank?.part3 || []).map((x) => ({
    id: String(x.id),
    prefix: extractP3Prefix(x.source),
  }));
  const p4 = (bank?.part4 || []).map((p, idx) => ({
    idx,
    title: String(p.title || `Passage ${idx + 1}`).slice(0, 80),
    questionIds: (p.questions || []).map((q) => String(q.id)),
  }));

  const memoSections = {};
  for (const sec of memo?.sections || []) {
    const ids = [];
    for (const grp of sec.groups || []) {
      for (const it of grp.items || []) {
        if (it?.id) ids.push(String(it.id));
      }
    }
    memoSections[String(sec.id)] = {
      id: String(sec.id),
      shortLabel: String(sec.shortLabel || sec.id),
      ids,
    };
  }

  return { p1, p2, p3, p4, memoSections };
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

function normalizeMistakes(input) {
  const arr = Array.isArray(input) ? input : Object.values(input || {});
  const out = [];
  for (const m of arr) {
    if (!m || typeof m !== 'object') continue;
    const qid = String(m.questionId || m.id || '').trim();
    if (!qid) continue;
    out.push({
      questionId: qid,
      part: ['p1', 'p2', 'p3', 'p4'].includes(m.part) ? m.part : 'p1',
      meta: String(m.meta || '').slice(0, 120),
      prompt: String(m.prompt || '').slice(0, 260),
      answer: String(m.answer || '').slice(0, 120),
      wrongCount: Math.max(1, Math.min(999, Math.trunc(Number(m.wrongCount) || 1))),
    });
  }
  return out;
}

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

export function analyzeProficiency(rawInput, catalog) {
  const progress = rawInput?.progress || {};
  const drillSet = toIdSet(rawInput?.drillMasteredIds ?? rawInput?.drillMastered);
  const rawUncertainSet = toIdSet(rawInput?.drillUncertainIds ?? rawInput?.drillUncertain);
  const uncertainSet = new Set([...rawUncertainSet].filter((id) => !drillSet.has(id)));
  const memoSet = toIdSet(rawInput?.memoMasteredIds ?? rawInput?.memoMastered);
  const starSet = toIdSet(rawInput?.memoStarredIds ?? rawInput?.memoStarred);
  const mistakes = normalizeMistakes(rawInput?.mistakes);
  const examAttempts = Array.isArray(rawInput?.examAttempts) ? rawInput.examAttempts : [];
  const memoDailyCount = Math.max(0, Math.trunc(Number(rawInput?.memoDailyCount) || 0));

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
  const memoSecs = catalog?.memoSections || {};

  function memoStatsFor(secId) {
    const sec = memoSecs[secId];
    if (!sec || !sec.ids.length) return { mastered: 0, total: 0, pct: 0 };
    let mastered = 0;
    for (const id of sec.ids) {
      if (memoSet.has(id)) mastered += 1;
    }
    return {
      mastered,
      total: sec.ids.length,
      pct: Math.round((mastered / sec.ids.length) * 100),
    };
  }

  // Objective part specs matching the real exam weights (70 pts total)
  const objSpecs = [
    {
      key: 'p1',
      name: 'Part I · 英英释义',
      shortName: 'Part I 释义',
      weight: 15,
      ids: p1Items.map((x) => x.id),
      correct: Math.max(0, Number(progress.p1Correct || 0)),
      total: Math.max(0, Number(progress.p1Total || 0)),
      memoKey: 'part1',
    },
    {
      key: 'p2',
      name: 'Part II · 非同义词',
      shortName: 'Part II 非同义',
      weight: 10,
      ids: p2Items.map((x) => x.id),
      correct: Math.max(0, Number(progress.p2Correct || 0)),
      total: Math.max(0, Number(progress.p2Total || 0)),
      memoKey: 'part2',
    },
    {
      key: 'p3',
      name: 'Part III · 单句与搭配',
      shortName: 'Part III 搭配',
      weight: 15,
      ids: p3Items.map((x) => x.id),
      correct: Math.max(0, Number(progress.p3Correct || 0)),
      total: Math.max(0, Number(progress.p3Total || 0)),
      memoKey: 'part3',
    },
    {
      key: 'p4',
      name: 'Part IV · 学术阅读',
      shortName: 'Part IV 阅读',
      weight: 30,
      ids: p4Ids,
      correct: Math.max(0, Number(progress.p4Correct || 0)),
      total: Math.max(0, Number(progress.p4Total || 0)),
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
      statusText,
      action: { type: 'drill', part: sp.key, filter: 'all', label: started ? '去强化' : '去破零' },
    });
  }

  // Subjective Parts V (15%) & VI (15%) from memorization checklist mastery
  const subjSpecs = [
    { key: 'p5', name: 'Part V · 句子改写', shortName: 'Part V 改写', weight: 15, memoKey: 'part5' },
    { key: 'p6', name: 'Part VI · 摘要写作', shortName: 'Part VI 摘要', weight: 15, memoKey: 'part6' },
  ];

  let subjEst = 0;
  for (const sp of subjSpecs) {
    const ms = memoStatsFor(sp.memoKey);
    const started = ms.mastered > 0;
    const proficiency = started ? clamp(ms.pct, 1, 100) : 0;
    const estScore = started ? sp.weight * clamp((ms.pct / 100) * 0.9, 0, 1) : 0;
    subjEst += estScore;
    const tier = getProficiencyTier(proficiency, started);
    const statusText = !started
      ? `背诵清单 0/${ms.total}，高性价比提分项`
      : ms.pct >= 80
      ? `核心句型/模板已背 ${ms.mastered}/${ms.total}，考前默写一遍即可`
      : `已背 ${ms.mastered}/${ms.total} 条，继续用闪卡清完剩余 ${ms.total - ms.mastered} 条`;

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
      statusText,
      action: { type: 'memo', secId: sp.memoKey, label: started ? '继续开背' : '去背模板' },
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

  // Part II buckets
  const p2OddIds = p2Items.filter((x) => x.bucket === 'odd').map((x) => x.id);
  const p2GrpIds = p2Items.filter((x) => x.bucket === 'grp').map((x) => x.id);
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

  // Part IV passages
  for (const p of p4Passages) {
    pushObjectiveUnit(`p4_p${p.idx}`, 'p4', 'Part IV', `Passage ${p.idx + 1}`, p.questionIds, {
      type: 'reading',
      readingIdx: p.idx,
    });
  }

  // Weighted overall proficiency (100% exam weighted) & objective proficiency (70% weighted)
  const overallScore = Math.round(parts.reduce((acc, p) => acc + (p.proficiency * p.weight) / 100, 0));
  const objParts = parts.filter((p) => p.kind === 'objective');
  const objWeightSum = objParts.reduce((a, p) => a + p.weight, 0) || 70;
  const objectiveProficiency = Math.round(
    objParts.reduce((acc, p) => acc + (p.proficiency * p.weight) / objWeightSum, 0)
  );

  // Memorization totals across all sections
  let memoMasteredTotal = 0;
  let memoTotal = 0;
  for (const sec of Object.values(memoSecs)) {
    memoTotal += sec.ids.length;
    for (const id of sec.ids) {
      if (memoSet.has(id)) memoMasteredTotal += 1;
    }
  }

  const anyStarted = totalAnswered > 0 || objMasteredTotal > 0 || objUncertainTotal > 0 || memoMasteredTotal > 0;
  const overallTier = getProficiencyTier(overallScore, anyStarted);

  // Stubborn mistakes sorted by wrongCount descending
  const stubbornMistakes = mistakes
    .slice()
    .sort((a, b) => b.wrongCount - a.wrongCount || a.questionId.localeCompare(b.questionId))
    .slice(0, 8);
  const stubbornCount = mistakes.filter((m) => m.wrongCount >= 2).length;

  // Mock exam trajectory insights
  let mockInsights = null;
  if (examAttempts.length > 0) {
    const scores = examAttempts.map((a) => Number(a.totalScore || 0));
    const latest = examAttempts[0];
    const prev = examAttempts[1];
    const bestScore = Math.max(...scores);
    const avgScore = Number((scores.reduce((a, b) => a + b, 0) / scores.length).toFixed(1));
    const delta = prev ? Number(latest.totalScore || 0) - Number(prev.totalScore || 0) : null;
    const totalDur = examAttempts.reduce((a, x) => a + Math.max(0, Number(x.durationSeconds || 0)), 0);
    const totalAns = examAttempts.reduce((a, x) => a + Math.max(0, Number(x.answeredCount || 0)), 0);
    const avgSecsPerQ = totalAns > 0 ? Math.round(totalDur / totalAns) : null;

    const pRates = [
      { label: 'Part I', rate: Number(latest.part1Score || 0) / 15 },
      { label: 'Part II', rate: Number(latest.part2Score || 0) / 10 },
      { label: 'Part III', rate: Number(latest.part3Score || 0) / 15 },
      { label: 'Part IV', rate: Number(latest.part4Score || 0) / 30 },
    ].sort((a, b) => a.rate - b.rate);

    mockInsights = {
      count: examAttempts.length,
      latestScore: Number(latest.totalScore || 0),
      bestScore,
      avgScore,
      delta,
      avgSecsPerQ,
      weakestPartLabel: pRates[0]?.label || '',
    };
  }

  // Generate Top 3 highest-ROI actionable study recommendations
  const candidates = [];

  if (objUncertainTotal >= 2) {
    candidates.push({
      roi: 98 + Math.min(28, objUncertainTotal * 3),
      badge: `防虚假掌握 · ${objUncertainTotal} 题待裸考`,
      title: `复测 ${objUncertainTotal} 道「蒙对 / 看提示」不稳题`,
      reason: `这些题上次靠猜、看过提示或模考标记存疑，考场最易失手；不看提示独立答对 1 次即可正式毕业。`,
      action: { type: 'uncertain-retest', label: '🎲 开始裸考复测 →' },
    });
  }

  if (mistakes.length >= 4 || stubbornCount >= 2) {
    candidates.push({
      roi: 95 + Math.min(30, mistakes.length * 1.5 + stubbornCount * 4),
      badge: stubbornCount > 0 ? `高频雷区 · ${stubbornCount} 题连错` : `错题积压 · ${mistakes.length} 题`,
      title: `优先清空 ${mistakes.length} 道未消化错题`,
      reason:
        stubbornCount > 0
          ? `其中 ${stubbornCount} 道题已错 2 次以上，按错次从高到低专攻最容易止损提分。`
          : `先把做错过的题答对移出，避免考前在同类词上反复丢分。`,
      action: { type: 'mistake-hardest', label: '🔥 专攻高频错题' },
    });
  }

  // Unstarted or low-proficiency high-weight parts (ROI = examWeight * (1 - proficiency/100))
  const sortedPartsByGap = parts
    .slice()
    .map((p) => {
      const gap = (100 - p.proficiency) / 100;
      const zeroBoost = p.proficiency === 0 ? 1.25 : 1.0;
      return { p, roi: p.weight * gap * zeroBoost * 3.2 };
    })
    .sort((a, b) => b.roi - a.roi);

  for (const { p, roi } of sortedPartsByGap) {
    if (p.proficiency >= 85) continue;
    if (p.kind === 'objective') {
      // Find weakest unit inside this part
      const subUnits = units
        .filter((u) => u.part === p.key)
        .sort((a, b) => a.proficiency - b.proficiency || b.mistakeHits - a.mistakeHits);
      const targetUnit = subUnits[0];
      const rem = Math.max(0, p.total - p.mastered);
      const isReading = p.key === 'p4';
      candidates.push({
        roi,
        badge: `占卷面 ${p.weight} 分 · 熟练度 ${p.proficiency}`,
        title:
          p.proficiency === 0
            ? `启动 ${p.shortName}（分值大项）`
            : targetUnit
            ? `攻坚 ${p.shortName} · ${targetUnit.label}`
            : `提升 ${p.shortName}`,
        reason:
          p.proficiency === 0
            ? `该板块占总分 ${p.weight}% 但当前进度为 0%，尽早开刷提分空间最大。`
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
        roi,
        badge: `主观保底 ${p.weight} 分 · 已背 ${p.mastered}/${p.total}`,
        title: p.proficiency === 0 ? `开背 ${p.shortName} 核心模板` : `补齐 ${p.shortName} 剩余条目`,
        reason:
          p.key === 'p6'
            ? `Part VI 摘要仅 ${p.total} 条必背模板/范文却占 15 分，投入产出比全场最高。`
            : `Part V 改写占 15 分，已背 ${p.mastered}/${p.total} 条，用闪卡速过 2 轮即可稳拿基础分。`,
        action: { type: 'memo', secId: p.key === 'p5' ? 'part5' : 'part6', label: '去背诵清单 →' },
      });
    }
  }

  // Mock exam recommendation if user has practiced enough but hasn't done a timed mock
  const objCoveragePct = objBankTotal ? Math.round((objMasteredTotal / objBankTotal) * 100) : 0;
  if (examAttempts.length === 0 && (objCoveragePct >= 25 || totalAnswered >= 50)) {
    candidates.push({
      roi: 78,
      badge: '考场节奏摸底',
      title: '完成 1 套 70 分全真限时模考',
      reason: `你已累计刷题 ${totalAnswered} 次（掌握 ${objMasteredTotal} 题），建议限时实测 1 套检验真实得分与答题节奏。`,
      action: { type: 'mock', label: '去测 70 分模考 →' },
    });
  }

  const recommendations = candidates
    .sort((a, b) => b.roi - a.roi)
    .slice(0, 3)
    .map(({ roi: _roi, ...rest }, idx) => ({ rank: idx + 1, ...rest }));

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
      memoMastered: memoMasteredTotal,
      memoTotal,
      memoCoveragePct: memoTotal ? Math.round((memoMasteredTotal / memoTotal) * 100) : 0,
      memoStarred: starSet.size,
      memoDailyCount,
      totalAnswered,
      totalCorrect,
      overallAccPct: totalAnswered > 0 ? Math.round((totalCorrect / totalAnswered) * 100) : 0,
      unresolvedMistakes: mistakes.length,
      stubbornCount,
      mockCount: examAttempts.length,
    },
    parts,
    units,
    recommendations,
    stubbornMistakes,
    mockInsights,
  };
}
