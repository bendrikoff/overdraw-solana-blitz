import {sha256,toHex} from './procedural-seed.js';

export const COIN='devnet-sol';
export const WAGER_PROGRAM='m9WUEWeBWMevsVy9v5NCB1bx9vGLaNB6BrVzR8iMD82';
export const SPACE=152, REFUND_SECONDS=7200;
export const STAKE_FORMAT=2;
const unit=1000000000n;
const safeMaximum=Math.floor((Number.MAX_SAFE_INTEGER-10000000)/2);
export const validStake=amount=>Number.isSafeInteger(amount) && amount>0 && amount<=safeMaximum;
export function parseSol(value) {
  const match=/^(\d+)(?:\.(\d{0,9}))?$/.exec(String(value).trim());
  if (!match || match[1].length>10) return null;
  const amount=Number(BigInt(match[1])*unit+BigInt((match[2] || '').padEnd(9,'0')));
  return validStake(amount)?amount:null;
}
export function formatSol(value) {
  const n=BigInt(value),fraction=(n%unit).toString().padStart(9,'0').replace(/0+$/,'');
  return (n/unit).toString()+(fraction?'.'+fraction:'');
}
function matchBytes(id) {
  if (typeof id!=='string' || !/^[0-9a-f]{64}$/.test(id)) throw Error('Invalid wager identifier.');
  return Uint8Array.from(id.match(/../g),pair=>parseInt(pair,16));
}
export function escrowAddress(sdk,first,id) {
  matchBytes(id);
  const seed=new TextEncoder().encode(id.slice(0,32));
  return new sdk.PublicKey(sha256(Uint8Array.from([...new sdk.PublicKey(first).toBytes(),...seed,...new sdk.PublicKey(WAGER_PROGRAM).toBytes()])));
}
function validate(sdk,t) {
  if (t.program!==WAGER_PROGRAM || t.currency!==COIN || !validStake(t.amount) ||
      !Number.isSafeInteger(t.fundBy) || t.fundBy<=0 || new Set([t.first,t.second,t.referee]).size!==3 ||
      escrowAddress(sdk,t.first,t.id).toBase58()!==t.vault) throw Error('Invalid Devnet escrow terms.');
}
const meta=(sdk,address,isSigner,isWritable)=>({pubkey:new sdk.PublicKey(address),isSigner,isWritable});
export function fundingTransaction(sdk,t,offer) {
  validate(sdk,t);
  if (!Number.isSafeInteger(offer.rent) || offer.rent<=0 || !Number.isSafeInteger(t.amount*2+offer.rent)) throw Error('Invalid escrow reserve.');
  const first=new sdk.PublicKey(t.first),second=new sdk.PublicKey(t.second),vault=new sdk.PublicKey(t.vault),programId=new sdk.PublicKey(t.program);
  const data=new Uint8Array(49),view=new DataView(data.buffer);
  data.set(matchBytes(t.id),1);view.setBigUint64(33,BigInt(t.amount),true);view.setBigInt64(41,BigInt(t.fundBy),true);
  const tx=new sdk.Transaction({feePayer:first,blockhash:offer.blockhash,lastValidBlockHeight:offer.lastValidBlockHeight});
  if (offer.format===STAKE_FORMAT) {
    // Phantom otherwise adds its own priority fee while signing, changing the message shared by both seats.
    tx.add(sdk.ComputeBudgetProgram.setComputeUnitLimit({units:50000}),
      sdk.ComputeBudgetProgram.setComputeUnitPrice({microLamports:0}));
  } else if (offer.format!==undefined && offer.format!==1) throw Error('Unsupported stake transaction format.');
  // Both signatures authorize this exact, atomic message. The first seat fronts the refundable rent.
  return tx.add(
    sdk.SystemProgram.createAccountWithSeed({fromPubkey:first,basePubkey:first,seed:t.id.slice(0,32),
      newAccountPubkey:vault,lamports:offer.rent+t.amount,space:SPACE,programId}),
    sdk.SystemProgram.transfer({fromPubkey:second,toPubkey:vault,lamports:t.amount}),
    new sdk.TransactionInstruction({programId,keys:[meta(sdk,t.vault,false,true),meta(sdk,t.first,true,true),
      meta(sdk,t.second,true,true),meta(sdk,t.referee,false,false)],data})
  );
}
export function settlementInstruction(sdk,t,decision,signer=t.referee) {
  validate(sdk,t);
  const kind={first:1,second:2,refund:3}[decision];
  if (!kind || (decision!=='refund' && signer!==t.referee)) throw Error('Invalid escrow settlement.');
  return new sdk.TransactionInstruction({programId:new sdk.PublicKey(t.program),
    keys:[meta(sdk,t.vault,false,true),meta(sdk,t.first,false,true),meta(sdk,t.second,false,true),meta(sdk,signer,true,false)],
    data:Uint8Array.from([kind,...matchBytes(t.id)])});
}
export function verifyVault(sdk,t,account) {
  validate(sdk,t);
  const data=account?.data;
  if (!data || data.length!==SPACE || account.executable || account.owner.toBase58()!==WAGER_PROGRAM ||
      new TextDecoder().decode(data.subarray(0,8))!=='ODWAGER1' || toHex(data.subarray(8,40))!==t.id) return false;
  const view=new DataView(data.buffer,data.byteOffset,data.byteLength);
  return [t.first,t.second,t.referee].every((k,i)=>new sdk.PublicKey(data.subarray(40+i*32,72+i*32)).toBase58()===k) &&
    view.getBigUint64(136,true)===BigInt(t.amount) && view.getBigInt64(144,true)===BigInt(t.fundBy) && account.lamports>=2*t.amount;
}
