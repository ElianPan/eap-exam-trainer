import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildBankIndex } from './proficiency.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..');

const bankPath = path.join(rootDir, 'src', 'data', 'objective_bank.json');
const memoPath = path.join(rootDir, 'src', 'data', 'memorization_list.json');
const outPath = path.join(__dirname, 'bank_index.json');

const bank = JSON.parse(fs.readFileSync(bankPath, 'utf-8'));
const memo = JSON.parse(fs.readFileSync(memoPath, 'utf-8'));
const index = buildBankIndex(bank, memo);

fs.writeFileSync(outPath, `${JSON.stringify(index)}\n`, 'utf-8');
const p4Count = index.p4.reduce((a, p) => a + p.questionIds.length, 0);
const memoCount = Object.values(index.memoSections).reduce((a, s) => a + s.ids.length, 0);
const cross2Plus = Object.values(index.crossPart).filter((x) => x.score >= 2).length;
console.log(
  `Generated lib/bank_index.json (p1=${index.p1.length}, p2=${index.p2.length}, p3=${index.p3.length}, p4=${p4Count} [${index.p4.length} passages], memo=${memoCount}, p1Meta=${Object.keys(index.p1Meta).length}, crossPart2+=${cross2Plus}, drillToMemo=${Object.keys(index.drillToMemo).length}, p4Imrd=${Object.keys(index.p4Imrd).length})`
);
