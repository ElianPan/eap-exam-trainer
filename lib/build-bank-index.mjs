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
console.log(
  `Generated lib/bank_index.json (p1=${index.p1.length}, p2=${index.p2.length}, p3=${index.p3.length}, p4=${index.p4.reduce((a, p) => a + p.questionIds.length, 0)})`
);
