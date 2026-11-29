import fs from 'node:fs';
import {randomBytes} from 'node:crypto';
import {CHAIN_ID,ENDPOINT,RECIPIENT,USDC,selectRequirement} from './client.mjs';

// Consume one already-approved protected authorization. No key, wallet creation,
// signing fallback, treasury proposal, financial retry or payment happens here.
export function authorizationFileProvider({filename,intentId,intentHash}) {
  if(!filename||!intentId||!intentHash)throw new Error('Exact original authorization file, intent ID and intent hash are required.');
  return async({requirement,chainId,asset,payer})=>{
    selectRequirement({x402Version:1,accepts:[requirement]});
    let saved;
    try{saved=JSON.parse(fs.readFileSync(filename,'utf8'));}
    catch{throw new Error('Protected authorization file is unreadable or is not valid JSON.');}
    if(saved.intentId!==intentId||saved.intentHash!==intentHash)throw new Error('Original protected intent reference mismatch.');
    if(saved.chainId!==CHAIN_ID||chainId!==CHAIN_ID||saved.asset?.toLowerCase()!==USDC||asset!==USDC||saved.resource!==ENDPOINT)throw new Error('Protected authorization chain, asset or resource mismatch.');
    if(saved.authorization?.from?.toLowerCase()!==payer.toLowerCase()
      ||saved.authorization?.to?.toLowerCase()!==RECIPIENT
      ||saved.authorization?.value!==requirement.maxAmountRequired)throw new Error('Protected authorization payer, recipient or exact amount mismatch.');
    return {authorization:saved.authorization,signature:saved.signature};
  };
}

// Optional host-framework adapter. The caller injects its ALREADY configured
// typed-signing account. This module never reads private keys or selects/funds a
// wallet. The contest worker uses only authorizationFileProvider and its original
// protected treasury; this adapter is not an alternative when approval is denied.
export function typedDataAuthorizationProvider(account,{now=Date.now,nonce=()=>`0x${randomBytes(32).toString('hex')}`}={}) {
  if(!account?.address||typeof account.signTypedData!=='function')throw new Error('Explicit host-framework typed-signing account required.');
  return async({requirement,chainId,asset,payer})=>{
    selectRequirement({x402Version:1,accepts:[requirement]});
    if(chainId!==CHAIN_ID||asset!==USDC||account.address.toLowerCase()!==payer.toLowerCase())throw new Error('Host account/domain mismatch.');
    const seconds=Math.floor(now()/1000);
    const authorization={from:account.address,to:RECIPIENT,value:requirement.maxAmountRequired,validAfter:String(seconds-5),validBefore:String(seconds+120),nonce:nonce()};
    const signature=await account.signTypedData({
      domain:{name:'USD Coin',version:'2',chainId:CHAIN_ID,verifyingContract:USDC},
      types:{TransferWithAuthorization:[{name:'from',type:'address'},{name:'to',type:'address'},{name:'value',type:'uint256'},{name:'validAfter',type:'uint256'},{name:'validBefore',type:'uint256'},{name:'nonce',type:'bytes32'}]},
      primaryType:'TransferWithAuthorization',
      message:{...authorization,value:BigInt(authorization.value),validAfter:BigInt(authorization.validAfter),validBefore:BigInt(authorization.validBefore)}
    });
    return {authorization,signature};
  };
}
