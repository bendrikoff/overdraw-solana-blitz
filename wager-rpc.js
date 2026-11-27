import * as sdk from '@solana/web3.js';
import {randomUUID} from 'node:crypto';
import {readFileSync,writeFileSync,linkSync,unlinkSync} from 'node:fs';
import path from 'node:path';
import {DEVNET_RPC,DEVNET_GENESIS} from './blitz-config.js';
import {encode58} from './blitz-client.js';
import {SPACE,WAGER_PROGRAM,settlementInstruction,verifyVault} from './wager.js';

function refereeKey(directory) {
  const file=path.join(directory,'coin-referee.json');
  try { return sdk.Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(file,'utf8')))); }
  catch(error) { if (error.code!=='ENOENT') throw error; }
  const key=sdk.Keypair.generate(),tmp=file+'.'+randomUUID();
  writeFileSync(tmp,JSON.stringify(Array.from(key.secretKey)),{mode:0o600,flag:'wx'});
  try { linkSync(tmp,file); }
  catch(error) { if (error.code!=='EEXIST') throw error; }
  finally { unlinkSync(tmp); }
  return sdk.Keypair.fromSecretKey(Uint8Array.from(JSON.parse(readFileSync(file,'utf8'))));
}
export function createWagerRpc(directory) {
  const key=refereeKey(directory),referee=key.publicKey.toBase58();
  const rpc=new sdk.Connection(process.env.OVERDRAW_RPC_URL || DEVNET_RPC,{commitment:'finalized',disableRetryOnRateLimit:true,
    fetch:(url,options)=>fetch(url,{...options,signal:AbortSignal.timeout(10000)})});
  let checkedUntil=0;
  async function network() {
    if (Date.now()<checkedUntil) return;
    if (await rpc.getGenesisHash()!==DEVNET_GENESIS || !(await rpc.getAccountInfo(new sdk.PublicKey(WAGER_PROGRAM)))?.executable)
      throw Error('The escrow program is unavailable on Solana Devnet.');
    checkedUntil=Date.now()+60000;
  }
  async function balance(wallet) {
    await network();
    return rpc.getBalance(new sdk.PublicKey(wallet),'confirmed');
  }
  async function offer() {
    await network();
    const [block,rent,gas,feeReserve]=await Promise.all([rpc.getLatestBlockhash('confirmed'),rpc.getMinimumBalanceForRentExemption(SPACE),
      rpc.getBalance(key.publicKey),rpc.getMinimumBalanceForRentExemption(0)]);
    if (gas<feeReserve+20000) throw Error('The referee is waiting for Devnet transaction fees. No stakes have moved.');
    return {...block,rent};
  }
  async function height(commitment='finalized') { await network(); return rpc.getBlockHeight(commitment); }
  async function transaction(record) {
    await network();
    const status=(await rpc.getSignatureStatuses([record.signature],{searchTransactionHistory:true})).value[0];
    if (status?.confirmationStatus==='finalized') return status.err?'failed':'confirmed';
    if (status) return 'pending';
    if (await height()>record.lastValidBlockHeight) return 'expired';
    // Only the durably stored, identical wire transaction is retried.
    await rpc.sendRawTransaction(Buffer.from(record.wire,'base64'),{skipPreflight:true,maxRetries:2});
    return 'pending';
  }
  async function vault(t) {
    await network();
    const account=await rpc.getAccountInfo(new sdk.PublicKey(t.vault),'finalized');
    if (!account) return false;
    if (!verifyVault(sdk,t,account)) throw Error('The escrow account does not match the signed match.');
    return true;
  }
  async function settlement(t,decision) {
    await network();
    const block=await rpc.getLatestBlockhash();
    const tx=new sdk.Transaction({feePayer:key.publicKey,...block}).add(settlementInstruction(sdk,t,decision));
    tx.sign(key);
    return {signature:encode58(tx.signature),wire:tx.serialize().toString('base64'),lastValidBlockHeight:block.lastValidBlockHeight,decision};
  }
  async function closedReceipt(t) {
    await network();
    const history=await rpc.getSignaturesForAddress(new sdk.PublicKey(t.vault),{limit:32},'finalized');
    const codes=new Map(['first','second','refund'].map(outcome=>[encode58(settlementInstruction(sdk,t,outcome).data),outcome]));
    for (const entry of history.filter(row=>!row.err)) {
      const tx=await rpc.getParsedTransaction(entry.signature,{commitment:'finalized',maxSupportedTransactionVersion:0});
      if (!tx?.meta || tx.meta.err) continue;
      for (const ix of tx.transaction.message.instructions) {
        const outcome=codes.get(ix.data);
        if (outcome && ix.programId.toBase58()===WAGER_PROGRAM &&
            [t.vault,t.first,t.second].every((value,index)=>ix.accounts?.[index]?.toBase58()===value)) return {outcome,signature:entry.signature};
      }
    }
    return null;
  }
  return {referee,balance,offer,height,transaction,vault,settlement,closedReceipt};
}
