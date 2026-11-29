import test from 'node:test';
import assert from 'node:assert/strict';
import {MockLanguageModelV2} from 'ai/test';
import {generateEvidenceBrief} from '../src/ai-sdk.mjs';

// This test requires the ACTUAL ai package. It must fail, not skip or substitute
// a local SDK facsimile, when that dependency has not been installed.
test('actual Vercel AI SDK executes the brief tool once through generateText',async()=>{
  let modelCalls=0,briefCalls=0;
  const model=new MockLanguageModelV2({doGenerate:async()=>{
    modelCalls++;
    return {content:modelCalls===1
      ?[{type:'tool-call',toolCallId:'synthetic-call-1',toolName:'blockchainIqBrief',input:'{}'}]
      :[{type:'text',text:'Synthetic offline model: source data and evidence gaps retained.'}],
      finishReason:modelCalls===1?'tool-calls':'stop',usage:{inputTokens:1,outputTokens:1,totalTokens:2},warnings:[]};
  }});
  const client={getBrief:async()=>{briefCalls++;return {brief:{source:'https://example.invalid/sdk-fixture',count:3},source:'https://www.blockchainiq.co/api/x402/v1/stablecoins',retrievedAt:'2026-11-29T10:00:00Z',payment:null};}};
  const result=await generateEvidenceBrief({model,client});
  assert.equal(briefCalls,1);assert.equal(modelCalls,2);assert.match(result.text,/Synthetic offline model/);
  assert.equal(result.steps.length,2);assert.equal(result.steps[0].toolResults.length,1);
});
