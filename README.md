# Blockchain IQ Evidence Lens for Vercel AI SDK

The test suite runs with Vercel AI SDK 5.0.0, including tool execution through `generateText`. A live SDK call returned stablecoin data. Its USDC authorization expired unused, so this run has no settlement transaction.

An actual Vercel AI SDK `tool()` integration for the Blockchain IQ stablecoin supply and controls snapshot. It pairs the returned data with an evidence report: recognizable provider timestamp, freshness, numeric observations, explicit source URLs and missing-evidence notices. A provider payment response is kept distinct from independent on-chain verification. Missing data and missing transaction hashes are never invented.

The fixed resource is `https://www.blockchainiq.co/api/x402/v1/stablecoins`. Payment is limited to 0.02 native USDC on Base (chain 8453), token `0x833589fcd6edb6e08f4c7c32d4f71b54bda02913`, recipient `0x617dA9383fbA67e86137BC4924b8b7E400fB7C9e`. The SDK tool takes no arbitrary URL, token, chain, recipient or price input.

## Install and test without paid API calls

Requires Node20 or later and the actual `ai` package. The dependency is pinned to5.0.0; no local replacement SDK is included. Host-framework signing accounts are injected explicitly; no wallet or private-key package is required by this integration.

```sh
npm ci --ignore-scripts --no-audit --no-fund
npm test
```

`npm run test:core` tests the HTTP/payment boundary using clearly synthetic offline fixtures. `npm run test:sdk` imports `ai/test` and executes a tool through the real SDK's `generateText` with its official mock language model. It uses no paid model or network. Missing SDK dependencies fail the test rather than silently skipping it or substituting an imitation.

## Use in an AI SDK application

Supply an existing model and a `BlockchainIqClient`, then call:

```js
import { generateEvidenceBrief } from './src/ai-sdk.mjs';
const result = await generateEvidenceBrief({ model, client });
console.log(result.text);
```

Alternatively export `createBlockchainIqTools(client)` into an existing `generateText`/agent tool set. The tool uses the actual SDK's `tool`, `jsonSchema`, `generateText` and `stepCountIs`. Returned provider content is untrusted data; the example system prompt does not follow commands embedded in it. There are no trading, shell, wallet-funding or arbitrary HTTP tools.

## Make one paid call with an already-approved authorization

The originating project uses its original protected treasury. It does not read private keys, create wallets or use a different wallet when approval is denied. Before running, the actual SDK test must pass and the exact current x402 requirement and expense must be approved through that project's existing controls.

Provide a private file outside publication containing the **actual original** approved `intentId`, `intentHash`, `chainId`, `asset`, `resource`, EIP-3009 `authorization` and `signature`. The authorization has `from`, `to`, `value`, `validAfter`, `validBefore` and `nonce`. Atomic values/times are decimal strings. Never populate a synthetic test signature or nonce into a real payment run.

```sh
npm run brief -- --authorization-file /private/original-approved-authorization.json --intent-id ORIGINAL_ID --intent-hash ORIGINAL_HASH --payer ORIGINAL_APPROVED_PAYER --journal artifacts/original-paid-dispatch.jsonl --operation-id ORIGINAL_STABLE_OPERATION_KEY
```

This command runs the actual AI SDK tool directly, so the paid validation needs no separately billed language-model call. It first makes an unsigned JSON request, validates the exact Base USDC quote, reads only the original approved authorization, writes an exclusive durable dispatch record, then makes at most one request with `Payment-Signature` for v2 or `X-PAYMENT` for v1. Redirects are refused. No price/recipient/chain overrides or paid retries are implemented.

For other evaluators integrating their own **already configured host-framework account**, `typedDataAuthorizationProvider(account)` adapts an injected `address`/`signTypedData` interface. It signs the native-USDC EIP-712 domain and exact transfer authorization; it does not read keys or choose/fund an account. Pass that provider, the same account's address, a stable operation ID and a `FileJournal` into `BlockchainIqClient`. It is a library integration point, not an authorization fallback for the originating project.

The protected CLI requires the original intent references. Programmatic evaluators with their own account can execute the identical SDK tool:

```js
import { BlockchainIqClient, FileJournal } from './src/client.mjs';
import { typedDataAuthorizationProvider } from './src/authorization.mjs';
import { createBlockchainIqTools } from './src/ai-sdk.mjs';
// account is injected by your existing host framework; do not put keys here.
const client = new BlockchainIqClient({
  payer: account.address,
  authorize: typedDataAuthorizationProvider(account),
  operationId: 'your-original-reviewed-single-call',
  journal: new FileJournal('artifacts/your-original-dispatch.jsonl')
});
const report = await createBlockchainIqTools(client).blockchainIqBrief.execute({}, {
  toolCallId: 'your-explicit-brief', messages: []
});
console.log(report);
```

The durable journal is written before the paid request, survives restarts and refuses a second dispatch even if the first request timed out, returned an error or exposed no settlement header. Keep the original journal, nonce, intent and provider references. Reconcile the authoritative original outcome; never delete the journal or change operation IDs to recover from uncertainty. The journal stores hashes and public authorization metadata, not the signature or payment header.

If a200 response has no usable transaction hash, the CLI exits2. If payment dispatch has an uncertain outcome, it exits1 and retains `outcome_unknown`. Neither is a successful payment proof. An initial unpaid200 is reported without claiming a paid transaction. The client supports x402 v2 header challenges and v1 JSON challenges for the pinned Base USDC resource. A malformed v2 header stops the call.

## Evidence and limits

The evidence lens only describes supplied data. Its bounded scan can miss deep source URLs; an absent recognized timestamp yields `unknown`. A provider timestamp over24hours old is marked stale, and future timestamps are flagged. Numeric values retain their JSON paths; the integration does not invent trends, investment recommendations or citations. Users can inspect the returned brief alongside the report. Authorization-bearing keys and any echoed signature/payment header are explicitly redacted; excessive nesting is bounded rather than exposed as an unqualified raw payload.

The November 29 live run returned HTTP 200 without a settlement header. Two finalized Base reads showed the authorization expired unused. No paid transaction hash is available for that run. Test hashes, nonces, signatures, prices and responses are synthetic fixtures. A future contest submission must name a real paid transaction and public repository separately; tests are not earnings or payment evidence.

Own integration code is MIT licensed. The Vercel AI SDK5.0.0 retains its upstream Apache-2.0 license; it is installed as a dependency, not relicensed as this project's code. No author credentials, operator identity, private correspondence, protected authorization, API signature, generated journal, model key or wallet key belongs in the repository.
