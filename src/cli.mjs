import {BlockchainIqClient,FileJournal} from './client.mjs';
import {authorizationFileProvider} from './authorization.mjs';
import {createBlockchainIqTools} from './ai-sdk.mjs';

const args=process.argv.slice(2),options={};
for(let i=0;i<args.length;i+=2){if(!args[i]?.startsWith('--')||args[i+1]===undefined)throw new Error('Use explicit option/value pairs.');options[args[i].slice(2)]=args[i+1];}
for(const name of ['authorization-file','intent-id','intent-hash','payer','journal','operation-id'])if(!options[name])throw new Error(`Missing --${name}. This command never creates or substitutes a signing wallet.`);
const client=new BlockchainIqClient({payer:options.payer,
  authorize:authorizationFileProvider({filename:options['authorization-file'],intentId:options['intent-id'],intentHash:options['intent-hash']}),
  journal:new FileJournal(options.journal),operationId:options['operation-id']});
try {
  const tools=createBlockchainIqTools(client);
  const report=await tools.blockchainIqBrief.execute({}, {toolCallId:'explicit-single-brief',messages:[],abortSignal:undefined});
  console.log(JSON.stringify(report,null,2));
  if(report.payment?.status!=='provider_reported_success'||!report.payment?.transaction){console.error('No successful provider receipt with a usable transaction hash is exposed. Do not claim a paid call; reconcile the original authorization without another paid attempt.');process.exitCode=2;}
} catch(error) {console.error(`${error.name}: ${error.message}`);process.exitCode=1;}
