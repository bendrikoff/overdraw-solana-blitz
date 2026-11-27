import {loadSdk,walletProvider,collectionWalletProvider,connectVrfWallet,explorerUrl} from './blitz-client.js';
import {DEVNET_GENESIS,getBlitzConfig} from './blitz-config.js';
import {toHex} from './procedural-seed.js';
import {COIN,WAGER_PROGRAM,SPACE,REFUND_SECONDS,STAKE_FORMAT,formatSol,fundingTransaction,settlementInstruction,verifyVault} from './wager.js';
import {api} from './blitz-round-ui.js';
import {checkDevnetStake,prepareStakeSigner,usesPhantom} from './stake-wallet.js';

let connection;
const lastKey='overdraw-last-sol-escrow';
async function network() {
  if (!connection) connection=(async()=>{
    const sdk=await loadSdk(),config=await getBlitzConfig();
    const rpc=new sdk.Connection(config.rpcUrl,{commitment:'finalized',disableRetryOnRateLimit:true,
      fetch:(url,options)=>fetch(url,{...options,signal:AbortSignal.timeout(14000)})});
    if (await rpc.getGenesisHash()!==DEVNET_GENESIS) throw Error('Select Solana Devnet.');
    return {sdk,rpc};
  })().catch(error=>{connection=null;throw error;});
  return connection;
}
export async function walletBalance(wallet) {
  const {sdk,rpc}=await network();
  return rpc.getBalance(new sdk.PublicKey(wallet),'confirmed');
}
export async function prepareStake(ticket,state) {
  const provider=walletProvider(),owner=provider.publicKey?.toBase58();
  if (owner!==state.wallet) throw Error('Select the wallet linked to this duel.');
  const [{terms,offer},{sdk,rpc},config]=await Promise.all([api('offer',ticket,{matchId:state.matchId,format:STAKE_FORMAT}),network(),
    fetch('/api/matches/wager-config',{cache:'no-store',signal:AbortSignal.timeout(12000)}).then(r=>{if(!r.ok)throw Error('Referee unavailable.');return r.json();})]);
  const [deployment,rent]=await Promise.all([rpc.getAccountInfo(new sdk.PublicKey(WAGER_PROGRAM)),rpc.getMinimumBalanceForRentExemption(SPACE)]);
  if (!deployment?.executable || config.cluster!=='devnet' || config.program!==WAGER_PROGRAM || terms.referee!==config.referee ||
      terms.currency!==COIN || terms.id!==state.matchId || terms.amount!==ticket.amount || terms.amount!==state.amount ||
      terms.first!==state.wager?.terms.first || terms.second!==state.wager?.terms.second ||
      ![terms.first,terms.second].includes(owner) || ![terms.first,terms.second].includes(state.opponentWallet) ||
      terms.vault!==state.wager.terms.vault || terms.fundBy!==state.wager.terms.fundBy || offer.rent!==rent) throw Error('The escrow does not match this duel.');
  if (offer.format!==STAKE_FORMAT) throw Error('The room must refresh its stake format. Reload the game and retry.');
  const tx=fundingTransaction(sdk,terms,offer),message=tx.serializeMessage();
  const [quote,sign,height]=await Promise.all([
    checkDevnetStake(sdk,rpc,tx,terms,owner,rent),prepareStakeSigner(sdk,provider,owner),rpc.getBlockHeight('confirmed')
  ]);
  const remaining=offer.lastValidBlockHeight-height;
  if (!Number.isSafeInteger(remaining) || remaining<10) throw Error('The Devnet stake request is expiring. Retry to get a fresh one.');
  const costs=owner===terms.first?' This includes '+formatSol(rent)+' SOL for the refundable escrow deposit and '+formatSol(quote.fee)+' SOL for the network fee.':' The host covers the escrow deposit and network fee.';
  return {
    blockhash:offer.blockhash, refreshAt:Date.now()+Math.min((remaining-8)*300,45000),
    walletName:usesPhantom(provider)?'Phantom':'your wallet',
    summary:'Your Devnet balance is '+formatSol(quote.balance)+' SOL. You need '+formatSol(quote.required)+' SOL.'+costs,
    async sign() {
      // Called directly from the click, before any RPC or storage operation.
      if (walletProvider()!==provider || provider.publicKey?.toBase58()!==owner) throw Error('Reconnect your original duel wallet.');
      const signed=await sign(tx);
      const signature=signed.signatures.find(s=>s.publicKey.toBase58()===owner)?.signature;
      const returned=signed.serializeMessage();
      if (returned.length!==message.length || !message.every((v,i)=>v===returned[i]))
        throw Error('Your wallet changed the stake transaction. Keep the quoted network fee and sign again.');
      // A mobile provider can temporarily lose its public key when the approval window closes.
      // The signature itself proves which account approved these exact bytes.
      if (!signature || !signed.verifySignatures(false)) throw Error('Your wallet did not return a valid signature for your seat.');
      return {matchId:terms.id,blockhash:offer.blockhash,signature:toHex(signature)};
    },
    saveReceipt() {
      try {
        localStorage.setItem(lastKey,terms.id);localStorage.setItem('overdraw-sol-escrow-'+terms.id,JSON.stringify(terms));
        document.dispatchEvent(new Event('overdraw:escrow'));
      } catch {}
    }
  };
}
export function escrowStatus(w) {
  if (w.stage==='paid') return 'The pot has been paid to the winner.';
  if (w.stage==='refunded') return 'Both stakes have been refunded.';
  if (w.stage==='void') return 'The transaction was cancelled before the stakes were deposited.';
  if (w.stage==='settling' || w.outcome) return w.outcome==='refund'?'Refunding both stakes on Devnet…':'Sending the pot to the winner on Devnet…';
  if (w.stage==='submitted') return 'Waiting for stake confirmation on Devnet…';
  if (w.stage==='locked') return 'Both stakes are held in escrow.';
  return 'Waiting for both players to sign.';
}
export function initEscrowReceipts() {
  const dialog=document.getElementById('escrow-dialog'),summary=document.getElementById('escrow-summary'),
    links=document.getElementById('escrow-links'),recover=document.getElementById('escrow-recover');
  const entries=[...document.querySelectorAll('[data-last-escrow]')];
  let active,terms,job=0;
  const last=()=>{try{return localStorage.getItem(lastKey);}catch{return null;}};
  const sync=()=>entries.forEach(button=>button.hidden=!last());
  sync();window.addEventListener('storage',sync);
  document.addEventListener('overdraw:escrow',sync);
  function addLink(address,text,type='tx') {
    if (!address) return;
    const a=document.createElement('a');a.href=explorerUrl(address,type);a.textContent=text;a.target='_blank';a.rel='noopener noreferrer';links.append(a);
  }
  async function open(id) {
    if (!/^[a-f0-9]{64}$/.test(id || '')) return;
    const version=++job;active=id;terms=null;recover.hidden=true;links.replaceChildren();summary.textContent='Loading escrow…';
    if(!dialog.open)dialog.showModal();
    let w;
    try {
      const r=await fetch('/api/matches/escrows/'+id,{cache:'no-store',signal:AbortSignal.timeout(10000)});
      if (r.ok) w=await r.json();
    } catch {}
    if (version!==job) return;
    terms=w?.terms;
    if (!terms) {
      try {terms=JSON.parse(localStorage.getItem('overdraw-sol-escrow-'+id));} catch {}
    }
    if (!terms || terms.id!==id) {summary.textContent='Escrow details are unavailable.';return;}
    summary.textContent=formatSol(terms.amount)+' Devnet SOL per player. '+(w?escrowStatus(w):'Check the account on Devnet.');
    addLink(terms.vault,'Escrow account','address');addLink(w?.fundingSignature,'Stake transaction');addLink(w?.settlementSignature,'Settlement transaction');
    const deadline=(terms.fundBy+REFUND_SECONDS)*1000,closed=['paid','refunded','void'].includes(w?.stage);
    if (!closed) summary.textContent+=' If unresolved, refunds open '+new Date(deadline).toLocaleString('en-US')+'.';
    recover.hidden=closed || Date.now()<deadline;
  }
  recover.onclick=async()=>{
    recover.disabled=true;
    try {
      const t=terms,owner=await connectVrfWallet(),{sdk,rpc}=await network();
      if (!t || ![t.first,t.second].includes(owner)) throw Error('Connect a wallet from this duel.');
      if (!verifyVault(sdk,t,await rpc.getAccountInfo(new sdk.PublicKey(t.vault)))) throw Error('This escrow is already closed or unfunded.');
      const block=await rpc.getLatestBlockhash(),tx=new sdk.Transaction({feePayer:new sdk.PublicKey(owner),...block}).add(settlementInstruction(sdk,t,'refund',owner));
      const message=tx.serializeMessage(),signed=await walletProvider().signTransaction(tx),returned=signed.serializeMessage();
      if (collectionWalletProvider()?.publicKey?.toBase58()!==owner || message.length!==returned.length ||
          !message.every((v,i)=>v===returned[i]) || !signed.verifySignatures()) throw Error('The refund signature does not match.');
      const sig=await rpc.sendRawTransaction(signed.serialize(),{preflightCommitment:'confirmed'});
      summary.textContent='Refund submitted to Devnet.';addLink(sig,'Refund transaction');
    } catch(error){summary.textContent=error.message;}
    finally {recover.disabled=false;}
  };
  for(const button of entries)button.onclick=()=>open(last());
  document.addEventListener('overdraw:open-escrow',e=>void open(e.detail));
  document.addEventListener('click',event=>{const link=event.target.closest('[data-escrow-id]');if(link){event.preventDefault();void open(link.dataset.escrowId);}});
  dialog.addEventListener('close',()=>{job++;if(location.hash==='#escrow-'+active)history.replaceState(history.state,'',location.pathname+location.search);});
  const linked=()=>{if(location.hash.startsWith('#escrow-'))void open(location.hash.slice(8));};
  window.addEventListener('hashchange',linked);linked();
}
