// Pure ES module for Part V (Active Paraphrase) & Part VI (Timed 100–150w Summary) Workbench.
// Zero DOM / window dependencies — runs identically in Vite browser bundles and Node.js tests.

const STOPWORDS = new Set([
  'a', 'an', 'the', 'and', 'or', 'but', 'nor', 'so', 'yet', 'for',
  'in', 'on', 'at', 'to', 'of', 'by', 'from', 'with', 'into', 'onto',
  'about', 'over', 'under', 'after', 'before', 'between', 'through', 'during',
  'is', 'am', 'are', 'was', 'were', 'be', 'been', 'being',
  'have', 'has', 'had', 'having', 'do', 'does', 'did', 'doing',
  'can', 'could', 'may', 'might', 'shall', 'should', 'will', 'would', 'must', 'ought',
  'that', 'which', 'who', 'whom', 'whose', 'what', 'where', 'when', 'why', 'how',
  'this', 'these', 'those', 'it', 'its', 'itself', 'they', 'them', 'their', 'theirs',
  'he', 'him', 'his', 'she', 'her', 'hers', 'we', 'us', 'our', 'ours',
  'i', 'me', 'my', 'mine', 'you', 'your', 'yours',
  'as', 'if', 'than', 'then', 'there', 'here', 'not', 'no', 'only', 'also',
  'very', 'just', 'more', 'most', 'some', 'any', 'all', 'both', 'each', 'few',
  'other', 'such', 'own', 'same', 'too', 'still', 'while', 'because', 'since',
]);

const FALLBACK_SWAP_POOL = [
  'reveals', 'indicate', 'examine', 'investigate', 'considerable', 'adverse impact',
  'misconduct', 'prevalence', 'dependable evidence', 'essential foundations',
  'conventional', 'minor adverse impact', 'uneducated', 'extended', 'uncertain',
  'safeguards', 'reliance', 'finite natural', 'reduce', 'domain', 'solely',
  'overstated', 'extreme', 'decay', 'produces', 'regarded as', 'considering',
  'integrate', 'false belief', 'rely on', 'transitional', 'merge', 'offspring',
  'impair', 'households', 'accommodation', 'refuting', 'guidance', 'hinder',
  'secretly', 'identify misconduct', 'uniquely situated', 'prior to publication',
  'additional studies', 'link', 'loss', 'achieving dominance', 'nevertheless',
];

// Academic reporting verbs (includes all 24 required + caution/speculate from Part VI bank)
const REPORTING_VERB_SPECS = [
  { base: 'examine', re: /\bexamin(?:e|es|ed|ing)\b/i },
  { base: 'investigate', re: /\binvestigat(?:e|es|ed|ing)\b/i },
  { base: 'explore', re: /\bexplor(?:e|es|ed|ing)\b/i },
  { base: 'analyze', re: /\banaly[sz](?:e|es|ed|ing)\b/i },
  { base: 'demonstrate', re: /\bdemonstrat(?:e|es|ed|ing)\b/i },
  { base: 'show', re: /\bshow(?:s|ed|n|ing)?\b/i },
  { base: 'find', re: /\b(?:find|finds|finding|found)\b/i },
  { base: 'reveal', re: /\breveal(?:s|ed|ing)?\b/i },
  { base: 'indicate', re: /\bindicat(?:e|es|ed|ing)\b/i },
  { base: 'suggest', re: /\bsuggest(?:s|ed|ing)?\b/i },
  { base: 'argue', re: /\bargu(?:e|es|ed|ing)\b/i },
  { base: 'point out', re: /\bpoint(?:s|ed|ing)?\s+out\b/i },
  { base: 'conclude', re: /\bconclud(?:e|es|ed|ing)\b/i },
  { base: 'highlight', re: /\bhighlight(?:s|ed|ing)?\b/i },
  { base: 'emphasize', re: /\bempha[sz]i[sz](?:e|es|ed|ing)\b/i },
  { base: 'note', re: /\bnot(?:e|es|ed|ing)\b/i },
  { base: 'report', re: /\breport(?:s|ed|ing)?\b/i },
  { base: 'propose', re: /\bpropos(?:e|es|ed|ing)\b/i },
  { base: 'confirm', re: /\bconfirm(?:s|ed|ing)?\b/i },
  { base: 'discuss', re: /\bdiscuss(?:es|ed|ing)?\b/i },
  { base: 'evaluate', re: /\bevaluat(?:e|es|ed|ing)\b/i },
  { base: 'compare', re: /\bcompar(?:e|es|ed|ing)\b/i },
  { base: 'assess', re: /\bassess(?:es|ed|ing)?\b/i },
  { base: 'state', re: /\bstat(?:e|es|ed|ing)\b/i },
  { base: 'caution', re: /\bcaution(?:s|ed|ing)?\b/i },
  { base: 'speculate', re: /\bspeculat(?:e|es|ed|ing)\b/i },
];

const SUBJECTIVE_PHRASE_RE =
  /\b(?:as\s+far\s+as\s+i\s+am\s+concerned|in\s+my\s+(?:opinion|view|mind)|from\s+my\s+(?:perspective|point\s+of\s+view)|i\s+(?:personally\s+)?(?:think|believe|feel|suppose|guess|agree|disagree)|we\s+(?:should|must|need\s+to|ought\s+to)|personally)\b/gi;

const SUBJECTIVE_PRONOUN_RE = /\b(I|we|my|our|me|us|myself|ourselves)\b/gi;
const ROMAN_PREFIX_RE = /\b(?:part|appendix|unit|type|section|phase|stage|group|level|chapter|table|figure|class|model)\s+$/i;

function escapeHtml(raw) {
  return String(raw ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function escapeRegex(str) {
  return String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function normalizeSourceText(input) {
  if (Array.isArray(input)) {
    return input.map((p) => String(p ?? '').replace(/^\[\d+\]\s*/, '')).join(' ');
  }
  return String(input ?? '').replace(/(?:^|\n)\[\d+\]\s*/g, ' ');
}

function countWords(text) {
  const cleaned = String(text ?? '').trim();
  if (!cleaned) return 0;
  const parts = cleaned.split(/\s+/).filter((t) => /[A-Za-z0-9]/.test(t));
  return parts.length;
}

function hashString(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function deterministicShuffle(arr, seedStr) {
  const out = arr.slice();
  let s = hashString(String(seedStr || 'seed')) || 1;
  for (let i = out.length - 1; i > 0; i--) {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    const j = s % (i + 1);
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

function lightStem(word) {
  const w = String(word || '').toLowerCase().replace(/[^a-z]/g, '');
  if (w.length <= 4) return w;
  return w
    .replace(/(ations|itions|ation|ition|ments|ment|ness|ances|ences|ance|ence|able|ible|ally|ical|ious|eous|izing|ising|ized|ised|ize|ise|ify|ated|ating|ate|ings|ing|ies|ied|ers|est|ous|ive|ful|al|ly|ed|es|er|s)$/i, '');
}

/**
 * Determine whether a token at character index `start` in `text` is sentence-initial.
 */
function isSentenceStart(text, start) {
  const before = text.slice(0, start);
  if (/^\s*(?:["“(\[]\s*)*$/.test(before)) return true;
  if (/(?:[.!?\n]|\[\d+\])\s*(?:["“(\[]\s*)*$/.test(before)) return true;
  return false;
}

/**
 * Collect lowercase forms of words that appear capitalized mid-sentence in a text
 * (e.g., proper nouns like "Europe", "Pacific", "Newton", "Earth").
 */
function collectProperNouns(text) {
  const set = new Set();
  const re = /[A-Za-z0-9]+(?:['’-][A-Za-z0-9]+)*%?/g;
  let m;
  while ((m = re.exec(text)) !== null) {
    const raw = m[0];
    if (/^[A-Z][a-z]{1,}/.test(raw) && !isSentenceStart(text, m.index)) {
      set.add(raw.toLowerCase());
    }
  }
  return set;
}

/**
 * Tokenize text with exact start/end character offsets and whitelist flags.
 * Whitelisted tokens: digits/percentages, all-caps acronyms (>=2 letters),
 * capitalized mid-sentence proper nouns, and hyphenated technical compounds.
 */
function tokenizeWithWhitelist(text, sharedProperNouns = new Set()) {
  const str = String(text ?? '');
  const tokens = [];
  const re = /[A-Za-z0-9]+(?:['’-][A-Za-z0-9]+)*%?/g;
  let m;
  while ((m = re.exec(str)) !== null) {
    const raw = m[0];
    const start = m.index;
    const end = start + raw.length;
    const norm = raw.toLowerCase().replace(/’/g, "'").replace(/%$/, '');
    const hasDigit = /\d/.test(raw);
    const isAcronym = /^[A-Z]{2,}s?$/.test(raw);
    const isMidCapProper =
      (/^[A-Z][a-z]{1,}/.test(raw) && !isSentenceStart(str, start)) ||
      (/^[A-Z][a-z]{1,}/.test(raw) && sharedProperNouns.has(norm));
    const isHyphenCompound =
      raw.includes('-') &&
      raw.split('-').filter((seg) => /^[A-Za-z0-9]{2,}$/.test(seg)).length >= 2;

    const whitelisted = hasDigit || isAcronym || isMidCapProper || isHyphenCompound;
    tokens.push({ raw, norm, start, end, whitelisted });
  }
  return tokens;
}

/**
 * Find maximal consecutive verbatim runs of >= `minLen` non-whitelisted tokens
 * shared between `sourceText` and `userText`.
 */
function findVerbatimRuns(sourceText, userText, minLen) {
  const cleanSrc = normalizeSourceText(sourceText);
  const rawUser = String(userText ?? '');
  const properNouns = new Set([
    ...collectProperNouns(cleanSrc),
    ...collectProperNouns(rawUser),
  ]);

  const srcTokens = tokenizeWithWhitelist(cleanSrc, properNouns);
  const usrTokens = tokenizeWithWhitelist(rawUser, properNouns);

  if (srcTokens.length < minLen || usrTokens.length < minLen) {
    return { runs: [], srcTokens, usrTokens };
  }

  // Index source token positions by normalized non-whitelisted word for fast lookup
  const srcIndex = new Map();
  for (let j = 0; j < srcTokens.length; j++) {
    const st = srcTokens[j];
    if (st.whitelisted) continue;
    let bucket = srcIndex.get(st.norm);
    if (!bucket) {
      bucket = [];
      srcIndex.set(st.norm, bucket);
    }
    bucket.push(j);
  }

  // Match maximal contiguous non-whitelisted runs
  const rawSpans = [];
  for (let i = 0; i <= usrTokens.length - minLen; i++) {
    if (usrTokens[i].whitelisted) continue;
    const positions = srcIndex.get(usrTokens[i].norm);
    if (!positions) continue;

    let bestLen = 0;
    for (const j of positions) {
      // Skip non-maximal interior starts if previous token also matched & was non-whitelisted
      if (
        i > 0 &&
        j > 0 &&
        !usrTokens[i - 1].whitelisted &&
        !srcTokens[j - 1].whitelisted &&
        usrTokens[i - 1].norm === srcTokens[j - 1].norm
      ) {
        continue;
      }
      let k = 0;
      while (
        i + k < usrTokens.length &&
        j + k < srcTokens.length &&
        !usrTokens[i + k].whitelisted &&
        !srcTokens[j + k].whitelisted &&
        usrTokens[i + k].norm === srcTokens[j + k].norm
      ) {
        k += 1;
      }
      if (k > bestLen) bestLen = k;
    }

    if (bestLen >= minLen) {
      rawSpans.push({
        tokStart: i,
        tokEnd: i + bestLen - 1,
        start: usrTokens[i].start,
        end: usrTokens[i + bestLen - 1].end,
      });
    }
  }

  // Merge overlapping or contained character spans so highlights never nest
  rawSpans.sort((a, b) => a.start - b.start || b.end - a.end);
  const merged = [];
  for (const sp of rawSpans) {
    const prev = merged[merged.length - 1];
    if (prev && sp.start <= prev.end) {
      if (sp.end > prev.end) prev.end = sp.end;
    } else {
      merged.push({ start: sp.start, end: sp.end });
    }
  }

  const runs = merged.map((sp) => ({
    text: rawUser.slice(sp.start, sp.end),
    start: sp.start,
    end: sp.end,
  }));

  return { runs, srcTokens, usrTokens };
}

/**
 * Safely render HTML-escaped text with non-overlapping `<mark>` highlights.
 * Preserves newlines as `<br>`.
 */
function renderHighlightedHtml(rawText, spans) {
  const str = String(rawText ?? '');
  if (!spans || !spans.length) {
    return escapeHtml(str).replace(/\r?\n/g, '<br>');
  }

  // Priority: copy-hl over subj-hl on exact tie; resolve any overlap cleanly without nesting
  const ordered = spans
    .filter((s) => Number.isFinite(s.start) && Number.isFinite(s.end) && s.end > s.start)
    .slice()
    .sort((a, b) => a.start - b.start || (a.cls === 'copy-hl' ? -1 : 1) || b.end - a.end);

  const nonOverlapping = [];
  let cursor = 0;
  for (const sp of ordered) {
    const s = Math.max(sp.start, cursor);
    if (s >= sp.end) continue;
    nonOverlapping.push({ start: s, end: sp.end, cls: sp.cls });
    cursor = sp.end;
  }

  let html = '';
  let pos = 0;
  for (const sp of nonOverlapping) {
    if (sp.start > pos) {
      html += escapeHtml(str.slice(pos, sp.start));
    }
    html += `<mark class="${sp.cls}">${escapeHtml(str.slice(sp.start, sp.end))}</mark>`;
    pos = sp.end;
  }
  if (pos < str.length) {
    html += escapeHtml(str.slice(pos));
  }
  return html.replace(/\r?\n/g, '<br>');
}

/**
 * Find character intervals enclosed in double quotes `"..."` or `“...”`
 * so quoted source snippets aren't flagged as student subjective pronouns.
 */
function findDoubleQuotedRanges(text) {
  const ranges = [];
  const re = /"[^"\n]*"|“[^”\n]*”/g;
  let m;
  while ((m = re.exec(text)) !== null) {
    ranges.push([m.index, m.index + m[0].length]);
  }
  return ranges;
}

function isInsideRanges(pos, ranges) {
  for (const [a, b] of ranges) {
    if (pos >= a && pos < b) return true;
  }
  return false;
}

// ===================== 1. PART V ACTIVE PARAPHRASE TRAINER =====================

/**
 * Split a `;`-delimited swap segment on commas ONLY at boundaries between distinct `X→Y` pairs.
 * Preserves internal commas inside phrases such as:
 *   "Still, we've got a long way to go→Nevertheless, considerable progress is still required"
 *   "Our data allow us to...→Based on our findings, two potential mechanisms may account for..."
 */
function splitSwapClauseByCommas(chunk) {
  const arrowRe = /→|->/g;
  const arrowPos = [];
  let m;
  while ((m = arrowRe.exec(chunk)) !== null) {
    arrowPos.push(m.index);
  }
  if (arrowPos.length <= 1) return [chunk];

  const pieces = [];
  let segStart = 0;
  for (let a = 0; a < arrowPos.length - 1; a++) {
    const curArrow = arrowPos[a];
    const nextArrow = arrowPos[a + 1];
    const between = chunk.slice(curArrow + 1, nextArrow);
    // The separator comma between pair `a` and pair `a+1` is the LAST comma before `nextArrow`
    const lastCommaRel = Math.max(between.lastIndexOf(','), between.lastIndexOf('，'));
    if (lastCommaRel >= 0) {
      const splitAt = curArrow + 1 + lastCommaRel;
      pieces.push(chunk.slice(segStart, splitAt));
      segStart = splitAt + 1;
    }
  }
  pieces.push(chunk.slice(segStart));
  return pieces;
}

function cleanSwapSide(raw) {
  return String(raw ?? '')
    .trim()
    // Strip leading/trailing Chinese meta-labels like "名词性从句" or "引导从句"
    .replace(/^[\u4e00-\u9fff\s：:]+/, '')
    .replace(/[\u4e00-\u9fff\s]+$/, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Extract all `X→Y` English substitution pairs from a Part V item's `note`.
 * Handles parentheses, `;` / `,` delimiters, `/` alternatives, and Chinese annotations cleanly.
 *
 * @param {string} note
 * @returns {Array<{ from: string, to: string, raw: string }>}
 */
export function parsePart5Swaps(note) {
  const text = String(note ?? '').trim();
  if (!text || (!text.includes('→') && !text.includes('->'))) return [];

  // Extract parenthesized blocks first; if none contain arrows, inspect full string
  const blocks = [];
  const parenRe = /[（(]([^()（）]+)[)）]/g;
  let m;
  while ((m = parenRe.exec(text)) !== null) {
    if (m[1].includes('→') || m[1].includes('->')) {
      blocks.push(m[1]);
    }
  }
  if (!blocks.length) {
    blocks.push(text);
  }

  const results = [];
  const seen = new Set();

  for (const block of blocks) {
    const semiChunks = block.split(/[;；]/);
    for (const sc of semiChunks) {
      if (!sc.includes('→') && !sc.includes('->')) continue;
      const parts = splitSwapClauseByCommas(sc);
      for (const rawPart of parts) {
        const raw = rawPart.trim();
        const arrowIdx = raw.includes('→') ? raw.indexOf('→') : raw.indexOf('->');
        if (arrowIdx < 0) continue;
        const arrowLen = raw.includes('→') ? 1 : 2;
        const leftRaw = raw.slice(0, arrowIdx).trim();
        const rightRaw = raw.slice(arrowIdx + arrowLen).trim();

        const from = cleanSwapSide(leftRaw);
        const to = cleanSwapSide(rightRaw);

        // Require meaningful English letters on both sides (filters out pure CN grammar notes like 名词性从句→how引导从句)
        if (!/[A-Za-z]{2,}/.test(from) || !/[A-Za-z]{2,}/.test(to)) continue;

        const dedupeKey = `${from.toLowerCase()}=>${to.toLowerCase()}`;
        if (seen.has(dedupeKey)) continue;
        seen.add(dedupeKey);

        results.push({ from, to, raw });
      }
    }
  }

  return results;
}

/**
 * Find a non-overlapping substring match for a swap target `toStr` inside `targetSentence`.
 * Tries exact phrase match across `/` alternatives first, then `...`-split anchors,
 * then case-insensitive stem/inflection match for single words or multi-word phrases.
 */
function findTargetMatchInSentence(targetSentence, toStr, occupiedRanges) {
  const isFree = (start, end) =>
    occupiedRanges.every(([os, oe]) => end <= os || start >= oe);

  const tryExact = (candidate) => {
    const clean = String(candidate || '')
      .replace(/\.{2,}|…/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (!clean || !/[A-Za-z]{2,}/.test(clean)) return null;
    const re = new RegExp(`(?<![A-Za-z0-9])${escapeRegex(clean)}(?![A-Za-z0-9])`, 'gi');
    let m;
    while ((m = re.exec(targetSentence)) !== null) {
      if (isFree(m.index, m.index + m[0].length)) {
        return { start: m.index, end: m.index + m[0].length, matched: m[0] };
      }
    }
    return null;
  };

  // 1) Try `/` alternatives verbatim (e.g. "preexisting/before", "less than/beneath")
  const alternatives = String(toStr || '')
    .split('/')
    .map((s) => s.trim())
    .filter(Boolean);

  for (const alt of alternatives) {
    // Skip very long clause templates (>5 words) unless split into shorter lead anchor
    const words = alt.replace(/\.{2,}|…/g, ' ').trim().split(/\s+/).filter(Boolean);
    if (words.length <= 5) {
      const exact = tryExact(alt);
      if (exact) return exact;
    }
  }

  // 2) Handle `...` discontinuous patterns and long comma-separated clause swaps (>5 words)
  for (const alt of alternatives) {
    if (/\.{2,}|…/.test(alt)) {
      const segs = alt
        .split(/\.{2,}|…/)
        .map((s) => s.replace(/^[,;\s]+|[,;\s]+$/g, '').trim())
        .filter((s) => /[A-Za-z]{2,}/.test(s) && s.split(/\s+/).length <= 5);
      for (const seg of segs) {
        const hit = tryExact(seg);
        if (hit) return hit;
      }
    }
    const cleanAlt = alt.replace(/\.{2,}|…/g, ' ').replace(/\s+/g, ' ').trim();
    if (cleanAlt.split(/\s+/).length > 5) {
      const clauseSegs = cleanAlt
        .split(/[,;]/)
        .map((s) => s.trim())
        .filter((s) => /[A-Za-z]{2,}/.test(s));
      for (const seg of clauseSegs) {
        const wc = seg.split(/\s+/).length;
        if (wc >= 1 && wc <= 4) {
          const hit = tryExact(seg);
          if (hit) return hit;
        }
      }
    }
  }

  // 3) Case-insensitive stem / inflection match for single-word targets or loose 2-word gap matches
  const tokMatches = [];
  const tokRe = /[A-Za-z]+(?:['’-][A-Za-z]+)*/g;
  let tm;
  while ((tm = tokRe.exec(targetSentence)) !== null) {
    tokMatches.push({
      raw: tm[0],
      norm: tm[0].toLowerCase(),
      stem: lightStem(tm[0]),
      start: tm.index,
      end: tm.index + tm[0].length,
    });
  }

  for (const alt of alternatives) {
    const cleanWords = (alt.toLowerCase().match(/[a-z]+(?:['’-][a-z]+)*/g) || []);
    if (cleanWords.length === 1) {
      const targetStem = lightStem(cleanWords[0]);
      if (targetStem.length >= 4) {
        for (const t of tokMatches) {
          if (
            (t.stem === targetStem || t.norm.startsWith(targetStem) || cleanWords[0].startsWith(t.stem)) &&
            t.stem.length >= 4 &&
            isFree(t.start, t.end)
          ) {
            return { start: t.start, end: t.end, matched: t.raw };
          }
        }
      }
    } else if (cleanWords.length === 2) {
      // Allow up to 1 intervening word (e.g. "gradual progress" -> "Gradual conceptual progress")
      const s0 = lightStem(cleanWords[0]);
      const s1 = lightStem(cleanWords[1]);
      for (let i = 0; i < tokMatches.length - 1; i++) {
        if (tokMatches[i].stem !== s0 && tokMatches[i].norm !== cleanWords[0]) continue;
        for (let gap = 1; gap <= 2 && i + gap < tokMatches.length; gap++) {
          if (tokMatches[i + gap].stem === s1 || tokMatches[i + gap].norm === cleanWords[1]) {
            const st = tokMatches[i].start;
            const en = tokMatches[i + gap].end;
            if (isFree(st, en)) {
              return { start: st, end: en, matched: targetSentence.slice(st, en) };
            }
          }
        }
      }
    }
  }

  return null;
}

function matchCasing(choice, templateWord) {
  const c = String(choice || '').trim();
  const t = String(templateWord || '').trim();
  if (!c || !t) return c;
  if (/^[A-Z][a-z]/.test(t) && /^[a-z]/.test(c)) {
    return c[0].toUpperCase() + c.slice(1);
  }
  if (/^[a-z]/.test(t) && /^[A-Z][a-z]/.test(c)) {
    return c[0].toLowerCase() + c.slice(1);
  }
  return c;
}

/**
 * Build an interactive mobile-friendly 20-sec Pivot-Cloze card for a Part V memo item.
 *
 * @param {object} item - Part V memo item `{ id, tag, front, back, note }`
 * @param {Array<object>} [allPart5Items=[]] - All Part V items to source plausible distractor choices
 * @returns {{
 *   id: string,
 *   title: string,
 *   original: string,
 *   target: string,
 *   note: string,
 *   swaps: Array<{ from: string, to: string, raw: string }>,
 *   blanks: Array<{ idx: number, from: string, targetWord: string, choices: string[] }>,
 *   maskedTargetHtml: string
 * }}
 */
export function buildPart5PivotCloze(item, allPart5Items = []) {
  const safeItem = item || {};
  const id = String(safeItem.id || '');
  const title = String(safeItem.tag || safeItem.id || 'Part V Paraphrase');
  const original = String(safeItem.front || '');
  const target = String(safeItem.back || '');
  const note = String(safeItem.note || '');
  const swaps = parsePart5Swaps(note);

  // Build candidate distractor pool from all Part V swaps + fallback academic swaps
  const poolSet = new Map(); // lowercase -> canonical text
  const addCandidate = (raw) => {
    const cleaned = String(raw || '')
      .replace(/\.{2,}|…/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (!cleaned || !/[A-Za-z]{2,}/.test(cleaned)) return;
    const wc = cleaned.split(/\s+/).length;
    if (wc > 4) return;
    const key = cleaned.toLowerCase();
    if (!poolSet.has(key)) poolSet.set(key, cleaned);
  };

  for (const other of allPart5Items || []) {
    if (!other || !other.note) continue;
    for (const sw of parsePart5Swaps(other.note)) {
      for (const alt of sw.to.split('/')) addCandidate(alt);
    }
  }
  for (const fb of FALLBACK_SWAP_POOL) addCandidate(fb);
  const allCandidates = [...poolSet.values()];

  // Match up to 4 non-overlapping swaps inside `target`
  const occupied = [];
  const rawBlanks = [];
  for (const sw of swaps) {
    if (rawBlanks.length >= 4) break;
    const hit = findTargetMatchInSentence(target, sw.to, occupied);
    if (!hit) continue;
    occupied.push([hit.start, hit.end]);
    rawBlanks.push({
      start: hit.start,
      end: hit.end,
      from: sw.from,
      targetWord: hit.matched,
    });
  }

  // Order blanks left-to-right in `target`
  rawBlanks.sort((a, b) => a.start - b.start);

  const targetLower = target.toLowerCase();
  const blanks = rawBlanks.map((b, idx) => {
    const twLower = b.targetWord.toLowerCase();
    const fromLower = b.from.toLowerCase();
    const twWc = b.targetWord.trim().split(/\s+/).length;

    const validPool = allCandidates.filter((cand) => {
      const cl = cand.toLowerCase();
      if (cl === twLower || cl === fromLower) return false;
      if (targetLower.includes(cl) && cl.length >= 4) return false;
      return true;
    });

    const sameLen = deterministicShuffle(
      validPool.filter((c) => c.split(/\s+/).length === twWc),
      `${id}:${idx}:same`
    );
    const nearLen = deterministicShuffle(
      validPool.filter((c) => Math.abs(c.split(/\s+/).length - twWc) === 1),
      `${id}:${idx}:near`
    );
    const rest = deterministicShuffle(
      validPool.filter((c) => Math.abs(c.split(/\s+/).length - twWc) > 1),
      `${id}:${idx}:rest`
    );

    const distractors = [];
    const used = new Set([twLower]);
    for (const c of [...sameLen, ...nearLen, ...rest]) {
      const cased = matchCasing(c, b.targetWord);
      const ck = cased.toLowerCase();
      if (used.has(ck)) continue;
      used.add(ck);
      distractors.push(cased);
      if (distractors.length === 3) break;
    }

    const choices = deterministicShuffle([b.targetWord, ...distractors], `${id}:${idx}:${b.targetWord}`);
    return {
      idx,
      from: b.from,
      targetWord: b.targetWord,
      choices,
    };
  });

  // Render maskedTargetHtml safely with `.cloze-slot` spans matching styles.css
  let maskedTargetHtml = '';
  if (!rawBlanks.length) {
    maskedTargetHtml = escapeHtml(target);
  } else {
    let pos = 0;
    for (let i = 0; i < rawBlanks.length; i++) {
      const b = rawBlanks[i];
      if (b.start > pos) {
        maskedTargetHtml += escapeHtml(target.slice(pos, b.start));
      }
      maskedTargetHtml += `<span class="cloze-slot" data-blank-idx="${i}" data-from="${escapeHtml(b.from)}">(${i + 1}) ______</span>`;
      pos = b.end;
    }
    if (pos < target.length) {
      maskedTargetHtml += escapeHtml(target.slice(pos));
    }
  }

  return {
    id,
    title,
    original,
    target,
    note,
    swaps,
    blanks,
    maskedTargetHtml,
  };
}

/**
 * Real-time offline Part V paraphrase linter.
 * Flags any >=3 consecutive non-whitelisted verbatim word runs copied from `originalText`,
 * calculates lexical shift %, and renders safe highlighted HTML.
 *
 * @param {string} originalText
 * @param {string} userText
 * @returns {{
 *   wordCount: number,
 *   verbatimRuns: Array<{ text: string, start: number, end: number }>,
 *   lexicalShiftPct: number,
 *   highlightedHtml: string,
 *   pass: boolean,
 *   feedback: string[]
 * }}
 */
export function lintParaphrase(originalText, userText) {
  const rawUser = String(userText ?? '');
  const wordCount = countWords(rawUser);
  const { runs: verbatimRuns, srcTokens, usrTokens } = findVerbatimRuns(originalText, rawUser, 3);

  // Compute % of non-stopword tokens changed vs original
  const origContent = new Set(
    srcTokens.filter((t) => !STOPWORDS.has(t.norm) && !t.whitelisted).map((t) => t.norm)
  );
  const origContentAll = new Set(
    srcTokens.filter((t) => !STOPWORDS.has(t.norm)).map((t) => t.norm)
  );

  const userContentNonWl = usrTokens.filter((t) => !STOPWORDS.has(t.norm) && !t.whitelisted);
  const userContentAll = usrTokens.filter((t) => !STOPWORDS.has(t.norm));

  let lexicalShiftPct = 0;
  if (userContentNonWl.length > 0) {
    const changed = userContentNonWl.filter((t) => !origContent.has(t.norm)).length;
    lexicalShiftPct = Math.round((changed / userContentNonWl.length) * 100);
  } else if (userContentAll.length > 0) {
    const changed = userContentAll.filter((t) => !origContentAll.has(t.norm)).length;
    lexicalShiftPct = Math.round((changed / userContentAll.length) * 100);
  }

  const spans = verbatimRuns.map((r) => ({ start: r.start, end: r.end, cls: 'copy-hl' }));
  const highlightedHtml = renderHighlightedHtml(rawUser, spans);
  const pass = wordCount >= 5 && verbatimRuns.length === 0 && lexicalShiftPct >= 30;

  const feedback = [];
  if (wordCount === 0) {
    feedback.push('请输入或语音听写你的英文改写句，系统将实时检测连抄与词汇替换率。');
  } else {
    if (wordCount < 5) {
      feedback.push(`字数过短（当前 ${wordCount} 词，至少需 5 词构成完整改写）。`);
    }
    if (verbatimRuns.length > 0) {
      feedback.push(
        `检测到 ${verbatimRuns.length} 处连续 ≥3 词照抄原文（已标红）：${verbatimRuns
          .slice(0, 3)
          .map((r) => `「${r.text}」`)
          .join('、')}，请换词或调整语序。`
      );
    }
    if (wordCount >= 5 && lexicalShiftPct < 30) {
      feedback.push(`实词替换率偏低（当前 ${lexicalShiftPct}%，建议 ≥30%），可结合同义替换、词性转换或主被动转换。`);
    }
    if (pass) {
      feedback.push(
        `✓ 改写红线达标（${wordCount} 词 · 实词替换 ${lexicalShiftPct}% · 无 ≥3 词连抄），请对照范句核对要点是否完整。`
      );
    }
  }

  return {
    wordCount,
    verbatimRuns,
    lexicalShiftPct,
    highlightedHtml,
    pass,
    feedback,
  };
}

// ===================== 2. PART VI TIMED SUMMARY WORKBENCH =====================

function extractUnitNum(str) {
  const m = String(str || '').match(/Unit\s*(\d+)/i);
  return m ? Number(m[1]) : null;
}

/**
 * Pair Part VI templates, rules, reporting verbs, and model essays with Part IV source passages.
 * Adapts cleanly when fewer passages exist (e.g., open-source demo bank).
 *
 * @param {Array<object>} memoSections
 * @param {Array<object>} bankPart4
 * @returns {{
 *   templates: Array<object>,
 *   essays: Array<{ essay: object | null, passage: object | null, passageIdx: number }>,
 *   rulesItem: object | null,
 *   verbsItem: object | null
 * }}
 */
export function pairPart6WithPassages(memoSections, bankPart4) {
  const sections = Array.isArray(memoSections) ? memoSections : [];
  const passages = Array.isArray(bankPart4) ? bankPart4 : [];
  const p6Sec = sections.find((s) => s && s.id === 'part6');

  const allItems = [];
  if (p6Sec && Array.isArray(p6Sec.groups)) {
    for (const grp of p6Sec.groups) {
      for (const it of grp.items || []) {
        allItems.push({ ...it, _grpId: grp.id });
      }
    }
  }

  const rulesItem =
    allItems.find((it) => it.id === 'm_p6_rules' || /rule/i.test(it.id) || /红线|底线/.test(`${it.tag || ''}${it.front || ''}`)) ||
    null;

  const verbsItem =
    allItems.find((it) => it.id === 'm_p6_verbs' || /verb/i.test(it.id) || /引述动词|高频.*动词/.test(`${it.tag || ''}${it.front || ''}`)) ||
    null;

  const templates = allItems.filter(
    (it) =>
      it !== rulesItem &&
      it !== verbsItem &&
      (/tpl|template/i.test(it.id) || it._grpId === 'g_p6_tpl' || !!it.mono)
  );

  const essayItems = allItems.filter(
    (it) =>
      it !== rulesItem &&
      it !== verbsItem &&
      !templates.includes(it) &&
      (/essay/i.test(it.id) || it._grpId === 'g_p6_essay')
  );

  const usedPassageIndices = new Set();
  const essays = [];

  for (let i = 0; i < essayItems.length; i++) {
    const essay = essayItems[i];
    const essayUnit = extractUnitNum(`${essay.tag || ''} ${essay.front || ''}`);

    let matchedIdx = -1;
    if (essayUnit !== null) {
      matchedIdx = passages.findIndex(
        (p, pi) => !usedPassageIndices.has(pi) && extractUnitNum(p?.title) === essayUnit
      );
    }
    if (matchedIdx < 0 && i < passages.length && !usedPassageIndices.has(i)) {
      matchedIdx = i;
    }
    if (matchedIdx >= 0) {
      usedPassageIndices.add(matchedIdx);
    }

    essays.push({
      essay,
      passage: matchedIdx >= 0 ? passages[matchedIdx] : null,
      passageIdx: matchedIdx,
    });
  }

  // If OSS/custom bank has passages without prewritten essays, expose them too
  if (!essays.length && passages.length) {
    passages.forEach((p, pi) => {
      essays.push({ essay: null, passage: p, passageIdx: pi });
    });
  }

  return {
    templates,
    essays,
    rulesItem,
    verbsItem,
  };
}

/**
 * Progressive Part VI template skeleton cloze.
 * Level 1 = ~30%, Level 2 = ~60%, Level 3 = 100% of academic discourse frames blanked.
 * Keeps `[中文槽位]` hints and punctuation visible as structural anchors.
 *
 * @param {string} tplText
 * @param {number} [level=1] - 1 (30%), 2 (60%), or 3 (100%)
 * @returns {{
 *   level: number,
 *   pct: number,
 *   tokens: Array<{ type: 'text' | 'blank', text: string, idx: number | null }>,
 *   blanks: Array<{ idx: number, text: string }>,
 *   blankCount: number,
 *   totalFrames: number
 * }}
 */
export function buildPart6TemplateCloze(tplText, level = 1) {
  const raw = String(tplText ?? '');
  const clampedLevel = level >= 3 ? 3 : level === 2 ? 2 : 1;
  const pct = clampedLevel === 3 ? 100 : clampedLevel === 2 ? 60 : 30;

  if (!raw.trim()) {
    return { level: clampedLevel, pct, tokens: [], blanks: [], blankCount: 0, totalFrames: 0 };
  }

  // Segment into `[content slot]` placeholders vs English discourse spans split on sentence boundaries
  const rawParts = [];
  const segRe = /(\[[^\]]+\]|[^\[\].!?;]+|[.!?;]+)/g;
  let m;
  while ((m = segRe.exec(raw)) !== null) {
    const piece = m[0];
    if (piece.startsWith('[') || /^[.!?;]+$/.test(piece)) {
      rawParts.push({ kind: 'fixed', text: piece });
    } else {
      // Preserve leading/trailing whitespace & punctuation (like ", " or ". ") outside the frame
      const mTrim = piece.match(/^([\s,;:—–-]*)([\s\S]*?)([\s,;:—–-]*)$/);
      const lead = mTrim ? mTrim[1] : '';
      const core = mTrim ? mTrim[2] : piece;
      const trail = mTrim ? mTrim[3] : '';
      if (lead) rawParts.push({ kind: 'fixed', text: lead });
      const engWords = (core.match(/[A-Za-z]+/g) || []);
      // Treat meaningful English discourse frames (>=2 words or >=5-char discourse verb/adverb) as blankable
      const isFrame = engWords.length >= 2 || (engWords.length === 1 && engWords[0].length >= 5);
      if (core) {
        rawParts.push({ kind: isFrame ? 'frame' : 'fixed', text: core });
      }
      if (trail) rawParts.push({ kind: 'fixed', text: trail });
    }
  }

  const frameIndices = [];
  rawParts.forEach((p, i) => {
    if (p.kind === 'frame') frameIndices.push(i);
  });

  const totalFrames = frameIndices.length;
  const targetBlanks = !totalFrames
    ? 0
    : clampedLevel === 3
    ? totalFrames
    : clampedLevel === 2
    ? Math.max(1, Math.min(totalFrames - 1, Math.round(totalFrames * 0.6)))
    : Math.max(1, Math.min(totalFrames - 1, Math.ceil(totalFrames * 0.3)));

  // Deterministic spread selection so Level 1 ⊂ Level 2 ⊂ Level 3 evenly across the template
  const rankedFrames = frameIndices.map((partIdx, orderIdx) => {
    const txt = rawParts[partIdx].text;
    const hasReportingVerb = REPORTING_VERB_SPECS.some((spec) => spec.re.test(txt));
    const hasTransition = /^(?:however|nevertheless|furthermore|in conclusion|overall|to address|first|next|moreover|ultimately)/i.test(txt);
    // Prioritize transitions & reporting-verb clauses in Level 1/2, evenly spaced
    const priority = (hasReportingVerb ? 2 : 0) + (hasTransition ? 1 : 0);
    return { partIdx, orderIdx, priority };
  });

  // Sort by priority desc, then deterministic stride so blanks cover start/middle/end evenly
  rankedFrames.sort((a, b) => {
    if (b.priority !== a.priority) return b.priority - a.priority;
    const ha = (a.orderIdx * 7 + 3) % Math.max(1, totalFrames);
    const hb = (b.orderIdx * 7 + 3) % Math.max(1, totalFrames);
    return ha - hb;
  });

  const blankPartSet = new Set(rankedFrames.slice(0, targetBlanks).map((x) => x.partIdx));

  const tokens = [];
  const blanks = [];
  let blankIdx = 0;

  for (let i = 0; i < rawParts.length; i++) {
    const part = rawParts[i];
    if (blankPartSet.has(i)) {
      const tok = { type: 'blank', text: part.text, idx: blankIdx };
      tokens.push(tok);
      blanks.push({ idx: blankIdx, text: part.text });
      blankIdx += 1;
    } else {
      const prev = tokens[tokens.length - 1];
      if (prev && prev.type === 'text') {
        prev.text += part.text;
      } else {
        tokens.push({ type: 'text', text: part.text, idx: null });
      }
    }
  }

  return {
    level: clampedLevel,
    pct,
    tokens,
    blanks,
    blankCount: blanks.length,
    totalFrames,
  };
}

/**
 * Real-time offline Part VI 4-Redline Summary Linter.
 *
 * @param {string | string[]} sourcePassageText - Source passage text or paragraphs array
 * @param {string} userText - Student's draft summary
 * @returns {{
 *   wordCount: number,
 *   wcStatus: 'ok' | 'edge' | 'bad',
 *   hasMultiParagraph: boolean,
 *   subjectiveHits: string[],
 *   verbatimRuns: Array<{ text: string, start: number, end: number }>,
 *   reportingVerbsFound: string[],
 *   highlightedHtml: string,
 *   pass: boolean
 * }}
 */
export function lintSummary(sourcePassageText, userText) {
  const rawUser = String(userText ?? '');
  const wordCount = countWords(rawUser);

  // Redline 1: Word count (ideal 115–135 'ok', acceptable 100–114 / 136–150 'edge', else 'bad')
  let wcStatus = 'bad';
  if (wordCount >= 115 && wordCount <= 135) wcStatus = 'ok';
  else if (wordCount >= 100 && wordCount <= 150) wcStatus = 'edge';

  // Redline 2: Single paragraph (true if >1 non-empty line separated by \n)
  const nonEmptyLines = rawUser.split(/\r?\n/).filter((line) => line.trim().length > 0);
  const hasMultiParagraph = nonEmptyLines.length > 1;

  // Redline 3: Subjective language detection (excluding double-quoted text & Roman numerals like "Part I")
  const quotedRanges = findDoubleQuotedRanges(rawUser);
  const subjSpans = [];
  const subjSeen = new Set();

  SUBJECTIVE_PHRASE_RE.lastIndex = 0;
  let m;
  while ((m = SUBJECTIVE_PHRASE_RE.exec(rawUser)) !== null) {
    if (isInsideRanges(m.index, quotedRanges)) continue;
    subjSpans.push({ start: m.index, end: m.index + m[0].length, text: m[0] });
  }

  SUBJECTIVE_PRONOUN_RE.lastIndex = 0;
  while ((m = SUBJECTIVE_PRONOUN_RE.exec(rawUser)) !== null) {
    const start = m.index;
    const end = start + m[0].length;
    if (isInsideRanges(start, quotedRanges)) continue;
    // Skip Roman numeral "I" after Part / Appendix / Unit / Type etc.
    if (m[0] === 'I' && ROMAN_PREFIX_RE.test(rawUser.slice(Math.max(0, start - 20), start))) {
      continue;
    }
    // Skip if already covered by a multi-word subjective phrase span
    if (subjSpans.some((sp) => start >= sp.start && end <= sp.end)) continue;
    subjSpans.push({ start, end, text: m[0] });
  }

  subjSpans.sort((a, b) => a.start - b.start);
  const subjectiveHits = [];
  for (const sp of subjSpans) {
    const key = sp.text.toLowerCase();
    if (!subjSeen.has(key)) {
      subjSeen.add(key);
      subjectiveHits.push(sp.text);
    }
  }

  // Redline 4: No copying >=4 consecutive non-whitelisted words from sourcePassageText
  const { runs: verbatimRuns } = findVerbatimRuns(sourcePassageText, rawUser, 4);

  // Bonus: Academic reporting verbs found
  const reportingVerbsFound = [];
  for (const spec of REPORTING_VERB_SPECS) {
    if (spec.re.test(rawUser)) {
      reportingVerbsFound.push(spec.base);
    }
  }

  // Combine highlight spans cleanly
  const allHighlightSpans = [
    ...verbatimRuns.map((r) => ({ start: r.start, end: r.end, cls: 'copy-hl' })),
    ...subjSpans.map((s) => ({ start: s.start, end: s.end, cls: 'subj-hl' })),
  ];
  const highlightedHtml = renderHighlightedHtml(rawUser, allHighlightSpans);

  const pass =
    wordCount >= 100 &&
    wordCount <= 150 &&
    !hasMultiParagraph &&
    subjectiveHits.length === 0 &&
    verbatimRuns.length === 0;

  return {
    wordCount,
    wcStatus,
    hasMultiParagraph,
    subjectiveHits,
    verbatimRuns,
    reportingVerbsFound,
    highlightedHtml,
    pass,
  };
}
