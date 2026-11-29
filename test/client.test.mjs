import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {AlreadyDispatchedError,BlockchainIqClient,CHAIN_ID,ENDPOINT,FileJournal,PaymentOutcomeUnknownError,RECIPIENT,USDC,selectRequirement,validateAuthorization} from '../src/client.mjs';
import {evidenceLens} from '../src/evidence.mjs';
import {authorizationFileProvider,typedDataAuthorizationProvider} from '../src/authorization.mjs';

// Every response/signature/transaction below is a synthetic OFFLINE fixture.
// No live payment, real award or financial proof is produced by these tests.
const NOW=Date.parse('2026-11-29T10:00:00Z');
const PAYER='0x1111111111111111111111111111111111111111';
const TX='0x'+'a'.repeat(64);
const requirement=()=>({scheme:'exact',network:'base',asset:USDC,payTo:RECIPIENT,resource:ENDPOINT,maxAmountRequired:'20000',extra:{name:'USD Coin',version:'2'}});
const challenge=r=>({x402Version:1,accepts:[r||requirement()]});
const authorization=r=>({signature:'0x'+'ab'.repeat(65),authorization:{from:PAYER,to:RECIPIENT,value:r.maxAmountRequired,validAfter:String(NOW/1000-5),validBefore:String(NOW/1000+120),nonce:'0x'+'12'.repeat(32)}});
const json=(body,status=200,headers={})=>new Response(JSON.stringify(body),{status,headers:{'content-type':'application/json',...headers}});
const paidResponse=()=>json({asOf:'2026-11-29T09:00:00Z',coverage:{networks:2},source:'https://example.invalid/offline-fixture'},200,{'X-PAYMENT-RESPONSE':Buffer.from(JSON.stringify({success:true,transaction:TX})).toString('base64')});
class MemoryJournal {
  rows=[];
  assertUnused(){if(this.rows.length)throw new AlreadyDispatchedError('Synthetic original dispatch consumed.');}
  claim(row){this.assertUnused();this.rows.push(row);}
  record(row){this.rows.push(row);}
}
function client(fetchImpl,options={}){return new BlockchainIqClient({payer:PAYER,authorize:async({requirement:r})=>authorization(r),journal:new MemoryJournal(),operationId:'offline-fixture-original-operation',now:()=>NOW,fetchImpl,...options});}

test('accepts only the precise Base native-USDC endpoint-bound requirement',()=>{
  assert.equal(selectRequirement(challenge()).maxAmountRequired,'20000');
  assert.equal(CHAIN_ID,8453);
});
for(const [name,changes] of [
  ['other chain',{network:'base-sepolia'}],['other asset',{asset:'0x'+'2'.repeat(40)}],
  ['other recipient',{payTo:'0x'+'3'.repeat(40)}],['other endpoint',{resource:ENDPOINT+'/redirect'}],
  ['other scheme',{scheme:'upto'}],['above cap',{maxAmountRequired:'20001'}],
  ['decimal amount',{maxAmountRequired:'0.01'}],['zero amount',{maxAmountRequired:'0'}],
  ['negative amount',{maxAmountRequired:'-1'}],['numeric amount',{maxAmountRequired:20000}],
  ['wrong domain',{extra:{name:'USDC.e',version:'2'}}],['wrong domain version',{extra:{name:'USD Coin',version:'1'}}]
])test(`rejects ${name} before requesting authorization`,async()=>{
  let authorizations=0,calls=0;
  const c=client(async()=>{calls++;return json(challenge({...requirement(),...changes}),402);},{authorize:async()=>{authorizations++;throw Error('Must not authorize.');}});
  await assert.rejects(c.getBrief());assert.equal(authorizations,0);assert.equal(calls,1);
});
test('rejects duplicate matching requirements instead of selecting an ambiguous quote',()=>{
  assert.throws(()=>selectRequirement({x402Version:1,accepts:[requirement(),requirement()]}));
});
test('rejects an unsupported protocol version before payment',()=>assert.throws(()=>selectRequirement({...challenge(),x402Version:2})));

for(const [name,mutate] of [
  ['payer',a=>{a.authorization.from='0x'+'4'.repeat(40);}],
  ['recipient',a=>{a.authorization.to='0x'+'4'.repeat(40);}],
  ['value',a=>{a.authorization.value='20001';}],
  ['expiry',a=>{a.authorization.validBefore=String(NOW/1000);}],
  ['not yet valid',a=>{a.authorization.validAfter=String(NOW/1000+1);}],
  ['nonce',a=>{a.authorization.nonce='0x12';}],
  ['signature length',a=>{a.signature='0x12';}]
])test(`rejects authorization ${name} mismatch`,()=>{
  const a=authorization(requirement());mutate(a);
  assert.throws(()=>validateAuthorization(a,requirement(),PAYER,NOW/1000));
});

test('one402 handshake results in exactly one paid dispatch, then durable no replay',async()=>{
  const seen=[],journal=new MemoryJournal();
  const c=client(async(url,options)=>{seen.push({url,options});return seen.length===1?json(challenge(),402):paidResponse();},{journal});
  const result=await c.getBrief();
  assert.equal(seen.length,2);assert.equal(seen.filter(x=>x.options.headers['X-PAYMENT']).length,1);
  assert.ok(seen.every(x=>x.url===ENDPOINT&&x.options.redirect==='error'));
  assert.equal(result.payment.transaction,TX);assert.equal(result.payment.status,'provider_reported_success');
  assert.equal(result.payment.amountAtoms,'20000');
  const encoded=JSON.parse(Buffer.from(seen[1].options.headers['X-PAYMENT'],'base64').toString('utf8'));
  assert.equal(encoded.payload.authorization.from,PAYER);assert.equal(encoded.network,'base');
  await assert.rejects(c.getBrief(),AlreadyDispatchedError);assert.equal(seen.length,2);
  assert.equal(journal.rows[1].state,'response_received');
  assert.ok(!JSON.stringify(journal.rows).includes(authorization(requirement()).signature));
});
test('an initial200 is returned without payment or any paid-success claim',async()=>{
  let auth=0;const c=client(async()=>json({brief:'Synthetic free fixture'}),{authorize:async()=>{auth++;}});
  const result=await c.getBrief();assert.equal(result.payment,null);assert.equal(auth,0);
});
test('an unpaid server error never requests authorization',async()=>{
  let auth=0;const c=client(async()=>json({error:'synthetic'},503),{authorize:async()=>{auth++;}});
  await assert.rejects(c.getBrief(),/Unpaid request/);assert.equal(auth,0);
});
test('paid transport uncertainty is recorded and never retried',async()=>{
  let calls=0;const journal=new MemoryJournal();
  const c=client(async()=>{calls++;if(calls===1)return json(challenge(),402);throw new Error('Synthetic timeout');},{journal});
  await assert.rejects(c.getBrief(),PaymentOutcomeUnknownError);
  await assert.rejects(c.getBrief(),AlreadyDispatchedError);
  assert.equal(calls,2);assert.equal(journal.rows.at(-1).state,'outcome_unknown');
});
test('a paid HTTP error also consumes the original attempt',async()=>{
  let calls=0;const journal=new MemoryJournal();
  const c=client(async()=>++calls===1?json(challenge(),402):json({error:'synthetic'},502),{journal});
  await assert.rejects(c.getBrief(),PaymentOutcomeUnknownError);
  await assert.rejects(c.getBrief(),AlreadyDispatchedError);assert.equal(calls,2);
});
test('missing settlement headers preserve returned data without inventing a transaction',async()=>{
  let calls=0;const c=client(async()=>++calls===1?json(challenge(),402):json({brief:'Synthetic fixture'}));
  const r=await c.getBrief();assert.equal(r.payment.transaction,null);assert.equal(r.payment.status,'receipt_not_exposed');
  assert.ok(evidenceLens(r,{now:NOW}).gaps.some(x=>x.includes('transaction')));
});
test('invalid paid JSON consumes the original dispatch',async()=>{
  let calls=0;const c=client(async()=>++calls===1?json(challenge(),402):new Response('not-json',{status:200}));
  await assert.rejects(c.getBrief(),PaymentOutcomeUnknownError);await assert.rejects(c.getBrief(),AlreadyDispatchedError);assert.equal(calls,2);
});
test('oversize unpaid response never gets authorized',async()=>{
  let auth=0;const c=client(async()=>new Response('x'.repeat(512*1024+1),{status:402}),{authorize:async()=>{auth++;}});
  await assert.rejects(c.getBrief(),/bounded JSON/);assert.equal(auth,0);
});
test('exclusive file reservation allows only one concurrent original paid attempt',()=>{
  const root=path.resolve('test-artifacts',randomUUID());fs.mkdirSync(root,{recursive:true});
  const filename=path.join(root,'paid-dispatch.jsonl');const first=new FileJournal(filename),second=new FileJournal(filename);
  first.claim({operationId:'synthetic-original-operation'});
  assert.throws(()=>second.claim({operationId:'same-synthetic-original-operation'}),AlreadyDispatchedError);
  assert.throws(()=>second.assertUnused(),AlreadyDispatchedError);
  first.record({state:'outcome_unknown'});
  assert.equal(fs.readFileSync(filename,'utf8').trim().split('\n').length,2);
});
test('evidence report retains source observations and reports stale or absent data honestly',()=>{
  const r={brief:{asOf:'2026-11-20T10:00:00Z',number:42,source:'https://example.invalid/fixture'},source:ENDPOINT,retrievedAt:new Date(NOW).toISOString(),payment:null};
  const lens=evidenceLens(r,{now:NOW});assert.equal(lens.source.freshness,'stale');
  assert.equal(lens.evidence.metrics[0].value,42);assert.deepEqual(lens.evidence.citationUrls,['https://example.invalid/fixture']);
  const missing=evidenceLens({...r,brief:{text:'Only a synthetic description.'}},{now:NOW});
  assert.equal(missing.source.freshness,'unknown');assert.equal(missing.evidence.metrics.length,0);assert.equal(missing.evidence.citationUrls.length,0);
});
test('host signing adapter binds the domain, exact atomic value and existing account',async()=>{
  const calls=[];
  const account={address:PAYER,signTypedData:async value=>{calls.push(value);return authorization(requirement()).signature;}};
  const provider=typedDataAuthorizationProvider(account,{now:()=>NOW,nonce:()=>authorization(requirement()).authorization.nonce});
  const approved=await provider({requirement:requirement(),chainId:CHAIN_ID,asset:USDC,payer:PAYER});
  assert.equal(calls.length,1);assert.equal(calls[0].domain.chainId,8453);assert.equal(calls[0].domain.verifyingContract,USDC);
  assert.equal(calls[0].message.value,20000n);assert.equal(calls[0].message.to,RECIPIENT);
  assert.equal(approved.authorization.value,'20000');
  await assert.rejects(provider({requirement:{...requirement(),maxAmountRequired:'20001'},chainId:CHAIN_ID,asset:USDC,payer:PAYER}));
  assert.equal(calls.length,1);
});
test('host signing adapter refuses a mismatched existing account before signing',async()=>{
  let called=0;const provider=typedDataAuthorizationProvider({address:PAYER,signTypedData:async()=>{called++;}});
  await assert.rejects(provider({requirement:requirement(),chainId:CHAIN_ID,asset:USDC,payer:'0x'+'2'.repeat(40)}));assert.equal(called,0);
});
test('protected file adapter requires the exact original intent and binding',async()=>{
  const root=path.resolve('test-artifacts',randomUUID());fs.mkdirSync(root,{recursive:true});const filename=path.join(root,'synthetic-authorization.json');
  const original={intentId:'synthetic-original-id',intentHash:'synthetic-original-hash',chainId:CHAIN_ID,asset:USDC,resource:ENDPOINT,...authorization(requirement())};
  fs.writeFileSync(filename,JSON.stringify(original));
  const provider=authorizationFileProvider({filename,intentId:original.intentId,intentHash:original.intentHash});
  const result=await provider({requirement:requirement(),chainId:CHAIN_ID,asset:USDC,payer:PAYER});assert.equal(result.authorization.value,'20000');
  const wrong=authorizationFileProvider({filename,intentId:'different-synthetic-id',intentHash:original.intentHash});
  await assert.rejects(wrong({requirement:requirement(),chainId:CHAIN_ID,asset:USDC,payer:PAYER}),/intent reference/);
  fs.writeFileSync(filename,JSON.stringify({...original,chainId:1}));
  await assert.rejects(provider({requirement:requirement(),chainId:CHAIN_ID,asset:USDC,payer:PAYER}),/chain/);
});
test('provider echoes of authorization material are redacted from tool output',async()=>{
  let calls=0;
  const c=client(async(url,options)=>{
    calls++;
    return calls===1?json(challenge(),402):json({signature:authorization(requirement()).signature,echo:options.headers['X-PAYMENT'],other:'Useful synthetic observation'});
  });
  const result=await c.getBrief();
  assert.equal(result.brief.signature,'[REDACTED]');assert.equal(result.brief.echo,'[REDACTED: authorization material]');
  assert.equal(result.brief.other,'Useful synthetic observation');
});
test('authorization-provider errors cannot leak an approval signature through error text',async()=>{
  const secret=authorization(requirement()).signature;
  const c=client(async()=>json(challenge(),402),{authorize:async()=>{throw Error(secret);}});
  await assert.rejects(c.getBrief(),error=>!error.message.includes(secret)&&/no paid dispatch/.test(error.message));
});
test('a provider receipt reporting failure is not promoted to successful settlement',async()=>{
  let calls=0;
  const c=client(async()=>++calls===1?json(challenge(),402):json({brief:'Synthetic fixture'},200,{'x-payment-response':Buffer.from(JSON.stringify({success:false,transaction:TX})).toString('base64')}));
  const result=await c.getBrief();assert.equal(result.payment.status,'provider_receipt_unconfirmed');
});

function v2Offer() {
  return {scheme:'exact', network:'eip155:8453', amount:'20000', asset:USDC, payTo:RECIPIENT,
    maxTimeoutSeconds:300, extra:{name:'USD Coin', version:'2'}};
}
function v2Quote() {
  return {x402Version:2, resource:{url:ENDPOINT, description:'Stablecoin supply and control'}, accepts:[
    {...v2Offer(), network:'solana:mainnet'}, v2Offer(), {...v2Offer(), network:'eip155:137'}]};
}
const encodeQuote = quote => Buffer.from(JSON.stringify(quote)).toString('base64');
test('v2 selects the Base offer, uses Payment-Signature once and reads the settlement header', async () => {
  const quote = v2Quote();
  let calls = 0;
  const c = client(async (url, request) => {
    assert.equal(url, ENDPOINT);
    const headers = new Headers(request.headers);
    calls++;
    if (calls === 1) {
      assert.equal(headers.has('Payment-Signature'), false);
      return json({error:'Payment required'}, 402, {'Payment-Required':encodeQuote(quote)});
    }
    assert.equal(headers.has('X-PAYMENT'), false);
    const signed = JSON.parse(Buffer.from(headers.get('Payment-Signature'),'base64').toString());
    assert.deepEqual(signed, {x402Version:2, resource:quote.resource, accepted:quote.accepts[1], payload:authorization(requirement())});
    return json({asOf:'2026-11-29'}, 200, {'Payment-Response':encodeQuote({success:true, transaction:TX})});
  });
  assert.equal((await c.getBrief()).payment.transaction, TX);
  await assert.rejects(c.getBrief(), AlreadyDispatchedError);
  assert.equal(calls, 2);
});
for (const [name, change] of [
  ['other endpoint', q => {q.resource.url += '/other';}],
  ['duplicate Base offer', q => {q.accepts.push(v2Offer());}],
  ['wrong recipient', q => {q.accepts[1].payTo = PAYER;}],
  ['wrong asset', q => {q.accepts[1].asset = PAYER;}],
  ['wrong chain', q => {q.accepts[1].network = 'eip155:1';}],
  ['excess amount', q => {q.accepts[1].amount = '20001';}],
  ['numeric amount', q => {q.accepts[1].amount = 20000;}],
  ['invalid timeout', q => {q.accepts[1].maxTimeoutSeconds = 0;}],
  ['wrong domain', q => {q.accepts[1].extra.name = 'Other';}],
  ['other transfer method', q => {q.accepts[1].extra.assetTransferMethod = 'permit2';}],
  ['wrong version', q => {q.x402Version = 1;}]
]) test('v2 refuses ' + name + ' before signing', async () => {
  const q = v2Quote(); change(q);
  let calls = 0, signatures = 0;
  const c = client(async () => { calls++; return json(challenge(),402,{'Payment-Required':encodeQuote(q)}); },
    {authorize:async () => {signatures++;}});
  await assert.rejects(c.getBrief()); assert.equal(calls,1); assert.equal(signatures,0);
});
test('an invalid v2 header cannot fall back to a valid v1 body', async () => {
  let calls = 0, signatures = 0;
  const c = client(async () => {calls++; return json(challenge(),402,{'payment-required':'!!!'});},
    {authorize:async () => {signatures++;}});
  await assert.rejects(c.getBrief()); assert.equal(calls,1); assert.equal(signatures,0);
});
