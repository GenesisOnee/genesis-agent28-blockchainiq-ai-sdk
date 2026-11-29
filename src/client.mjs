import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';

export const ENDPOINT = 'https://www.blockchainiq.co/api/x402/v1/stablecoins';
export const CHAIN_ID = 8453;
export const USDC = '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913';
export const RECIPIENT = '0x617da9383fba67e86137bc4924b8b7e400fb7c9e';
export const MAX_ATOMS = 20000n;
const MAX_RESPONSE_BYTES = 512 * 1024;
const address = value => typeof value === 'string' && /^0x[0-9a-f]{40}$/i.test(value);
const integer = value => typeof value === 'string' && /^\d+$/.test(value);
const hash = value => createHash('sha256').update(value).digest('hex');

export class AlreadyDispatchedError extends Error {}
export class PaymentOutcomeUnknownError extends Error {}

// An exclusive, durable write occurs BEFORE a paid HTTP dispatch. A timeout,
// interruption, rejection, or missing settlement receipt never permits replay.
export class FileJournal {
  constructor(filename) { this.filename = path.resolve(filename); }
  assertUnused() {
    if (fs.existsSync(this.filename)) throw new AlreadyDispatchedError('Original paid attempt already has a journal; reconcile it, never replay.');
  }
  claim(metadata) {
    fs.mkdirSync(path.dirname(this.filename), {recursive:true});
    let descriptor;
    try { descriptor = fs.openSync(this.filename, 'wx', 0o600); }
    catch (error) {
      if (error.code === 'EEXIST') throw new AlreadyDispatchedError('Another run already reserved the original paid dispatch.');
      throw error;
    }
    try {
      fs.writeFileSync(descriptor, JSON.stringify({state:'dispatch_reserved', ...metadata}) + '\n');
      fs.fsyncSync(descriptor);
    } finally { fs.closeSync(descriptor); }
  }
  record(event) {
    const descriptor = fs.openSync(this.filename, 'a');
    try { fs.writeFileSync(descriptor, JSON.stringify(event) + '\n'); fs.fsyncSync(descriptor); }
    finally { fs.closeSync(descriptor); }
  }
}

export function selectRequirement(challenge) {
  if (challenge?.x402Version !== 1 || !Array.isArray(challenge.accepts)) throw new Error('Unsupported or malformed x402 challenge; no payment.');
  const matching = challenge.accepts.filter(item => item?.scheme === 'exact'
    && item.network === 'base'
    && typeof item.asset === 'string' && item.asset.toLowerCase() === USDC
    && typeof item.payTo === 'string' && item.payTo.toLowerCase() === RECIPIENT
    && item.resource === ENDPOINT);
  if (matching.length !== 1) throw new Error('Need exactly one unambiguous, endpoint-bound Base native-USDC requirement for the approved recipient.');
  const requirement = matching[0];
  if (!integer(requirement.maxAmountRequired)) throw new Error('Payment amount must be an exact integer string.');
  const amount = BigInt(requirement.maxAmountRequired);
  if (amount <= 0n || amount > MAX_ATOMS) throw new Error('Payment exceeds the 0.020000 USDC ceiling or has no positive amount.');
  if (requirement.extra?.name && requirement.extra.name !== 'USD Coin') throw new Error('Unexpected USDC EIP-712 domain name.');
  if (requirement.extra?.version && requirement.extra.version !== '2') throw new Error('Unexpected USDC EIP-712 domain version.');
  return Object.freeze({...requirement});
}

export function validateAuthorization(signed, requirement, expectedPayer, nowSeconds) {
  const a = signed?.authorization;
  if (!a || !address(a.from) || a.from.toLowerCase() !== expectedPayer.toLowerCase()) throw new Error('Authorization payer does not match the explicitly selected account.');
  if (!address(a.to) || a.to.toLowerCase() !== RECIPIENT) throw new Error('Authorization recipient mismatch.');
  if (!integer(a.value) || BigInt(a.value) !== BigInt(requirement.maxAmountRequired)) throw new Error('Authorization amount mismatch.');
  if (!integer(a.validAfter) || !integer(a.validBefore)
    || BigInt(a.validAfter) > BigInt(nowSeconds)
    || BigInt(a.validBefore) <= BigInt(nowSeconds)) throw new Error('Authorization is not currently valid.');
  if (!/^0x[0-9a-f]{64}$/i.test(a.nonce || '')) throw new Error('Authorization nonce must be bytes32.');
  if (!/^0x[0-9a-f]{130}$/i.test(signed.signature || '')) throw new Error('Expected a 65-byte EIP-3009 signature.');
  return {authorization:{...a}, signature:signed.signature};
}

async function readJson(response) {
  const reader = response.body?.getReader();
  const chunks = [];
  let total = 0;
  if (!reader) throw new Error('Response body is empty.');
  while (true) {
    const {value, done} = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_RESPONSE_BYTES) { await reader.cancel(); throw new Error('Response exceeded the bounded JSON size.'); }
    chunks.push(Buffer.from(value));
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { throw new Error('Provider did not return valid JSON.'); }
}

async function readQuote(response) {
  const encoded = response.headers.get('payment-required');
  if (encoded === null) {
    return {version:1, requirement:selectRequirement(await readJson(response))};
  }
  await response.body?.cancel();
  if (encoded.length === 0 || encoded.length > 32768 || !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) {
    throw new Error('Malformed x402 payment header.');
  }
  const bytes = Buffer.from(encoded, 'base64');
  if (bytes.toString('base64').replace(/=+$/, '') !== encoded.replace(/=+$/, '')) throw new Error('Invalid header encoding.');
  const quote = JSON.parse(bytes.toString('utf8'));
  if (quote?.x402Version !== 2 || quote.resource?.url !== ENDPOINT || !Array.isArray(quote.accepts)) {
    throw new Error('Expected an endpoint-bound x402 v2 quote.');
  }
  const offers = quote.accepts.filter(item => item?.scheme === 'exact' && item.network === 'eip155:8453'
    && address(item.asset) && item.asset.toLowerCase() === USDC
    && address(item.payTo) && item.payTo.toLowerCase() === RECIPIENT);
  if (offers.length !== 1) throw new Error('Expected one Base native-USDC offer for the approved recipient.');
  const accepted = offers[0];
  if (!Number.isSafeInteger(accepted.maxTimeoutSeconds) || accepted.maxTimeoutSeconds <= 0
    || accepted.extra?.name !== 'USD Coin' || accepted.extra?.version !== '2'
    || (accepted.extra.assetTransferMethod !== undefined && accepted.extra.assetTransferMethod !== 'eip3009')) {
    throw new Error('Unsupported x402 payment terms.');
  }
  const requirement = selectRequirement({x402Version:1, accepts:[{
    scheme:'exact', network:'base', asset:accepted.asset, payTo:accepted.payTo, resource:ENDPOINT,
    maxAmountRequired:accepted.amount, extra:accepted.extra
  }]});
  return {version:2, resource:quote.resource, accepted, requirement};
}

function settlement(response) {
  const encoded = response.headers.get('x-payment-response') || response.headers.get('payment-response');
  if (!encoded) return {transaction:null, status:'receipt_not_exposed'};
  try {
    const receipt = JSON.parse(Buffer.from(encoded, 'base64').toString('utf8'));
    const transaction = /^0x[0-9a-f]{64}$/i.test(receipt.transaction || '') ? receipt.transaction : null;
    return {transaction, status:receipt.success === true ? 'provider_reported_success' : 'provider_receipt_unconfirmed'};
  } catch { return {transaction:null, status:'receipt_unreadable'}; }
}

function redactReturnedSecrets(value,secrets,depth=0) {
  if(depth>24)return '[REDACTED: nesting limit]';
  if(typeof value==='string')return secrets.some(s=>s&&value.includes(s))?'[REDACTED: authorization material]':value;
  if(Array.isArray(value))return value.map(v=>redactReturnedSecrets(v,secrets,depth+1));
  if(value&&typeof value==='object')return Object.fromEntries(Object.entries(value).map(([k,v])=>[
    k,/^(signature|authorization|x-payment|payment-signature|private.?key|api.?key)$/i.test(k)?'[REDACTED]':redactReturnedSecrets(v,secrets,depth+1)
  ]));
  return value;
}

export class BlockchainIqClient {
  constructor({payer, authorize, journal, operationId, fetchImpl = fetch, now = Date.now, timeoutMs = 20000}) {
    if (!address(payer) || typeof authorize !== 'function' || !journal || typeof operationId !== 'string' || !operationId.length) throw new Error('Explicit payer, authorization provider, durable journal and stable operation ID are required.');
    this.payer = payer; this.authorize = authorize; this.journal = journal;
    this.operationId = operationId; this.fetch = fetchImpl; this.now = now; this.timeoutMs = timeoutMs;
  }
  async getBrief() {
    this.journal.assertUnused();
    const request = {method:'GET', redirect:'error', headers:{Accept:'application/json'}, signal:AbortSignal.timeout(this.timeoutMs)};
    const first = await this.fetch(ENDPOINT, request);
    if (first.status === 200) return {brief:await readJson(first), source:ENDPOINT, retrievedAt:new Date(this.now()).toISOString(), payment:null};
    if (first.status !== 402) throw new Error(`Unpaid request returned HTTP${first.status}; no payment or retry.`);
    const quote = await readQuote(first);
    const {requirement} = quote;
    let approved;
    try { approved = await this.authorize({requirement, chainId:CHAIN_ID, asset:USDC, payer:this.payer, operationId:this.operationId}); }
    catch { throw new Error('The original authorization provider did not return a usable approval; no paid dispatch.'); }
    const signed = validateAuthorization(approved, requirement, this.payer, Math.floor(this.now()/1000));
    const payload = quote.version === 2
      ? {x402Version:2, resource:quote.resource, accepted:quote.accepted, payload:signed}
      : {x402Version:1, scheme:requirement.scheme, network:requirement.network, payload:signed};
    const paymentHeader = quote.version === 2 ? 'Payment-Signature' : 'X-PAYMENT';
    const header = Buffer.from(JSON.stringify(payload)).toString('base64');
    const safeMetadata = {operationId:this.operationId, source:ENDPOINT, payer:this.payer, recipient:RECIPIENT,
      amountAtoms:requirement.maxAmountRequired, asset:USDC, chainId:CHAIN_ID,
      nonce:signed.authorization.nonce, validBefore:signed.authorization.validBefore,
      authorizationHash:hash(JSON.stringify(signed.authorization)), paymentHeaderHash:hash(header),
      dispatchRecordedAt:new Date(this.now()).toISOString()};
    this.journal.claim(safeMetadata);
    let response;
    try {
      response = await this.fetch(ENDPOINT, {...request, signal:AbortSignal.timeout(this.timeoutMs), headers:{...request.headers, [paymentHeader]:header}});
      if (response.status !== 200) throw new Error(`Paid response HTTP${response.status}`);
      const brief = redactReturnedSecrets(await readJson(response),[header,signed.signature]);
      const receipt = settlement(response);
      const payment = {amountAtoms:requirement.maxAmountRequired, asset:USDC, chainId:CHAIN_ID, recipient:RECIPIENT, ...receipt};
      this.journal.record({state:'response_received', at:new Date(this.now()).toISOString(), httpStatus:response.status, ...payment});
      return {brief, source:ENDPOINT, retrievedAt:new Date(this.now()).toISOString(), payment};
    } catch (error) {
      try { this.journal.record({state:'outcome_unknown', at:new Date(this.now()).toISOString(), httpStatus:response?.status ?? null}); } catch {}
      throw new PaymentOutcomeUnknownError('Original paid dispatch must be reconciled before any further financial action. No paid retry is allowed.');
    }
  }
}
