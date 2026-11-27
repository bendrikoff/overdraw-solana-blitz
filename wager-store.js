import * as sdk from '@solana/web3.js';
import {encode58} from './blitz-client.js';
import {validSignature} from './wallet-signature.js';
import {COIN,WAGER_PROGRAM,REFUND_SECONDS,STAKE_FORMAT,escrowAddress,fundingTransaction} from './wager.js';

const terminal=new Set(['paid','refunded','void']);
function fail(status,message) { throw Object.assign(new Error(message),{status}); }
export function createWagerStore(db,atomic,rpc,now,recordPaidWin) {
  db.exec(`CREATE TABLE IF NOT EXISTS coin_escrows(id TEXT PRIMARY KEY, stage TEXT NOT NULL, data TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS active_escrows ON coin_escrows(stage)`);
  const get=db.prepare('SELECT data FROM coin_escrows WHERE id=?');
  const put=db.prepare('INSERT INTO coin_escrows VALUES (?,?,?) ON CONFLICT(id) DO UPDATE SET stage=excluded.stage,data=excluded.data');
  function read(id) { const row=get.get(id); return row?JSON.parse(row.data):null; }
  function save(w) { w.revision=(w.revision || 0)+1;put.run(w.terms.id,w.stage,JSON.stringify(w)); }
  function create(room) {
    const [first,second]=room.players.map(p=>p.wallet);
    const terms={id:room.id,first,second,amount:room.amount,currency:COIN,program:WAGER_PROGRAM,referee:rpc.referee,
      vault:escrowAddress(sdk,first,room.id).toBase58(),fundBy:Math.floor(now()/1000)+600};
    save({terms,stage:'collecting',signatures:[null,null]});
  }
  function view(w) {
    if (!w) return null;
    return {terms:w.terms,revision:w.revision || 0,stage:w.stage,signed:w.signatures.map(Boolean),offerId:w.offer?.blockhash || null,
      fundingSignature:w.funding?.signature || null,settlementSignature:w.receipt || null,
      outcome:w.outcome || w.decision || null,refundAfter:w.terms.fundBy+REFUND_SECONDS};
  }
  function decide(id,decision) {
    const w=read(id);
    if (!w || w.decision || terminal.has(w.stage)) return;
    w.decision=decision;
    if (w.stage==='collecting') w.stage='void';
    save(w);
  }
  const inTime=w=>Math.floor(now()/1000)<w.terms.fundBy;
  function collecting(w) {
    if (!w || w.stage!=='collecting' || !inTime(w)) fail(409,'This funding window has closed. Reopen the duel.');
  }
  async function prepare(id,format=1) {
    if (format!==1 && format!==STAKE_FORMAT) fail(400,'Unsupported stake format. Reload the game.');
    const old=read(id);collecting(old);
    const height=old.offer?await rpc.height('confirmed'):0;
    function reusable(w) {
      if (!w.offer) return false;
      if ((w.offer.format || 1)>format) fail(409,'Reload the game to sign the updated stake for this room.');
      // Keep an accepted signature through the entire valid lifetime of its transaction.
      return (w.offer.format || 1)===format && height<=w.offer.lastValidBlockHeight-(w.signatures.some(Boolean)?0:32);
    }
    if (reusable(old)) return {terms:old.terms,offer:old.offer};
    const offer=await rpc.offer();
    return atomic(()=>{
      const w=read(id);collecting(w);
      if (!reusable(w) && (w.offer?.blockhash!==offer.blockhash || (w.offer?.format || 1)!==format)) {
        w.offer={...offer,format};w.signatures=[null,null];save(w);
      }
      return {terms:w.terms,offer:w.offer};
    });
  }
  function sign(id,seat,blockhash,signature,height) {
    const w=read(id);
    if (w && w.stage!=='collecting' && w.offer?.blockhash===blockhash && w.signatures[seat]===signature) return;
    collecting(w);
    if (!w.offer || w.offer.blockhash!==blockhash || height>w.offer.lastValidBlockHeight)
      fail(409,'This stake request expired. Retry to sign the current transaction.');
    const tx=fundingTransaction(sdk,w.terms,w.offer);
    const players=[w.terms.first,w.terms.second];
    if (!validSignature(players[seat],signature,tx.serializeMessage())) fail(403,'Invalid stake signature.');
    if (w.signatures[seat]===signature) return;
    w.signatures[seat]=signature;
    if (w.signatures.every(Boolean)) {
      players.forEach((p,i)=>tx.addSignature(new sdk.PublicKey(p),Buffer.from(w.signatures[i],'hex')));
      w.funding={wire:tx.serialize().toString('base64'),signature:encode58(tx.signature),lastValidBlockHeight:w.offer.lastValidBlockHeight};
      w.stage='submitted';
    }
    save(w);
  }
  function finish(w,outcome,signature) {
    w.stage=outcome==='refund'?'refunded':'paid'; w.receipt=signature; w.outcome=outcome; delete w.pending;
    if (w.stage==='paid') recordPaidWin(w.terms.id,w.terms[outcome],w.terms.amount);
    save(w);
  }
  async function advance(id) {
    const old=read(id); if (!old || terminal.has(old.stage)) return;
    const t=old.terms;
    if (old.stage==='submitted') {
      const result=await rpc.transaction(old.funding);
      if (result==='pending') return;
      const locked=await rpc.vault(t);
      const closed=!locked && result==='confirmed'?await rpc.closedReceipt(t):null;
      atomic(()=>{
        const w=read(id); if (w.stage!=='submitted' || w.funding.signature!==old.funding.signature) return;
        if (locked) w.stage='locked';
        else if (closed) { finish(w,closed.outcome,closed.signature); return; }
        else if (result==='confirmed') return;
        else {
          w.stage=!w.decision && inTime(w)?'collecting':'void';
          w.signatures=[null,null];delete w.funding;delete w.offer;
        }
        save(w);
      });
      return;
    }
    if (old.stage==='settling') {
      const result=await rpc.transaction(old.pending);
      if (result==='pending') return;
      atomic(()=>{
        const w=read(id); if (w.pending?.signature!==old.pending.signature) return;
        if (result==='confirmed') finish(w,w.pending.decision,w.pending.signature);
        else {delete w.pending;w.stage='locked';save(w);}
      });
      return;
    }
    const expired=Math.floor(now()/1000)>=t.fundBy+REFUND_SECONDS;
    if (old.stage!=='locked' || (!old.decision && !expired)) return;
    if (!await rpc.vault(t)) {
      const receipt=await rpc.closedReceipt(t);
      if (receipt) atomic(()=>{const w=read(id);if(w.stage==='locked') finish(w,receipt.outcome,receipt.signature);});
      return;
    }
    const decision=expired?'refund':old.decision;
    const signed=await rpc.settlement(t,decision);
    atomic(()=>{const w=read(id);if(w.stage==='locked'){w.stage='settling';w.pending=signed;save(w);}});
  }
  const jobs=new Map();
  let stopped=false;
  async function expirePartialOffers(rows) {
    const height=await rpc.height('confirmed');
    atomic(()=>{
      for (const {id} of rows) {
        const w=read(id);
        if (w?.stage==='collecting' && w.offer && height>w.offer.lastValidBlockHeight && w.signatures.some(Boolean)) {
          delete w.offer;w.signatures=[null,null];save(w);
        }
      }
    });
  }
  function pump() {
    if (stopped) return;
    if (!jobs.has('partials')) {
      const partials=db.prepare("SELECT id FROM coin_escrows WHERE stage='collecting' AND (json_extract(data,'$.signatures[0]') IS NOT NULL OR json_extract(data,'$.signatures[1]') IS NOT NULL)").all();
      if (partials.length) jobs.set('partials',expirePartialOffers(partials).catch(error=>console.warn('Devnet block height',error.message)).finally(()=>jobs.delete('partials')));
    }
    const rows=db.prepare("SELECT id FROM coin_escrows WHERE stage IN ('submitted','locked','settling')").all();
    for (const {id} of rows) if (!jobs.has(id)) {
      const task=advance(id).catch(error=>{console.warn('Devnet escrow retry',id,error.message);}).finally(()=>jobs.delete(id));
      jobs.set(id,task);
    }
    return Promise.allSettled([...jobs.values()]);
  }
  return {create,read,view,decide,prepare,sign,pump,advance,config:{cluster:'devnet',program:WAGER_PROGRAM,referee:rpc.referee},
    stop(){stopped=true;return jobs.size?Promise.allSettled([...jobs.values()]):null;}};
}
