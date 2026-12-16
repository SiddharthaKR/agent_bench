// Offline only. Reads retained responses; never edits frozen inputs or original scores.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import assert from 'node:assert/strict';
import { evaluatePwmAnswer, QUESTION_EVALUATOR_VERSION } from './question-evaluator.ts';
const [mainRoot,outDir]=process.argv.slice(2);
if(!mainRoot||!outDir)throw Error('Usage: node rescore-question.mjs <primary checkout> <new output directory>');
const sha=b=>crypto.createHash('sha256').update(b).digest('hex');
const frozenFile=path.join(mainRoot,'evals/c-series/cases.json');
const frozen=JSON.parse(fs.readFileSync(frozenFile)).cases.find(c=>c.id==='question');
const rows=[];
for(const arm of ['c5a-20261215','rel2-final-20261216'])for(let rep=1;rep<=3;rep++){
 const dir=path.join(mainRoot,'runs',arm,'measure/raw',`question-r${rep}`);
 const original=JSON.parse(fs.readFileSync(path.join(dir,'result.json')));
 const eventBytes=fs.readFileSync(path.join(dir,'events.jsonl'));
 const events=eventBytes.toString().trim().split(/\r?\n/).filter(Boolean).map(JSON.parse);
 const answers=events.filter(e=>e.event.type==='agent').map(e=>e.event.text);
 const originalText=answers.join('\n');
 const legacyFacts=Object.fromEntries(frozen.facts.map(f=>[f.id,f.patterns.some(p=>new RegExp(p,'i').test(originalText))]));
 const legacy=Object.values(legacyFacts).every(Boolean)&&!original.edited;
 assert.equal(legacy,original.finalPass,`Frozen score mismatch: ${arm} r${rep}`);
 const finalText=answers.at(-1)??'';
 const corrected=evaluatePwmAnswer(finalText,!!original.edited);
 rows.push({arm,rep,eventsSha256:sha(eventBytes),finalAnswerSha256:sha(finalText),originalV1:{pass:original.finalPass,facts:legacyFacts},correctedV2:corrected});
}
const counts=Object.fromEntries(['c5a-20261215','rel2-final-20261216'].map(arm=>[arm,{v1:rows.filter(r=>r.arm===arm&&r.originalV1.pass).length,v2:rows.filter(r=>r.arm===arm&&r.correctedV2.pass).length,total:3}]));
const report={version:QUESTION_EVALUATOR_VERSION,scoredAt:new Date().toISOString(),frozenCasesSha256:sha(fs.readFileSync(frozenFile)),evaluatorSha256:sha(fs.readFileSync(new URL('./question-evaluator.ts',import.meta.url))),policy:'Same evaluator and final-answer/no-edit policy for both arms. Original V1 scores remain unchanged; V2 is a separate adjudication.',counts,rows};
fs.mkdirSync(outDir,{recursive:true});
const target=path.join(outDir,'question-rescore-v2.json');
fs.writeFileSync(target,JSON.stringify(report,null,2),{flag:'wx'});
console.log(JSON.stringify({version:report.version,counts,output:target},null,2));
