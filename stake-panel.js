import {api} from './blitz-round-ui.js';
import {prepareStake} from './wager-client.js';
import {formatSol} from './wager.js';

const deliveryKey=duel=>'overdraw-pending-stake:'+duel.matchId+':'+duel.wallet;
function pendingSignature(duel) {
  try {
    const body=JSON.parse(localStorage.getItem(deliveryKey(duel)));
    if (body?.matchId===duel.matchId && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(body.blockhash) &&
        /^[0-9a-f]{128}$/.test(body.signature)) return body;
  } catch {}
  return null;
}
function forgetSignature(duel,body) {
  try {
    if (!body || pendingSignature(duel)?.signature===body.signature) localStorage.removeItem(deliveryKey(duel));
  } catch {}
}
export function createStakePanel(display,onState,onLeave) {
  let active,timer;
  function clear(closed) {
    clearTimeout(timer);
    if (closed?.matchId && closed.wallet) forgetSignature(closed);
    active=null;
  }
  function render() {
    const {duel,phase,request,error}=active;
    const stake=formatSol(duel.amount)+' Devnet SOL';
    let text,button,secondary=['Leave duel',onLeave];
    switch (phase) {
      case 'loading': text='Checking balances and simulating the stake on Solana Devnet…';break;
      case 'ready':
        text=(active.renewedAfterClick?'The request expired. Select Sign stake to open '+request.walletName+'. ':'')+request.summary;
        button=['Sign stake',sign];break;
      case 'wallet':
        text=active.slowWallet?'Waiting for '+request.walletName+'. Return to the game after confirming your stake.':
          'Open '+request.walletName+' and confirm your stake on Solana Devnet.';
        secondary=['Cancel request',()=>failed('Request cancelled. Close the previous wallet prompt before trying again.')];
        break;
      case 'saving': text='Stake signed. Sending your signature to the room…';break;
      case 'delivery': text='You have already signed the stake. Reconnecting to deliver your signature.';
        button=['Resend signature',()=>deliver(active)];break;
      case 'accepted': text='Your signature was saved. Waiting for your opponent to sign.';break;
      case 'confirming': text='Both players have signed. Waiting for confirmation on Solana Devnet…';break;
      case 'error': text=error;button=['Check Devnet again',prepare];break;
    }
    const showPhantomGuide=(phase==='ready' || phase==='wallet') && request.walletName==='Phantom';
    const ownStatus={wallet:'… In wallet',saving:'↑ Sending',delivery:'↻ Reconnecting',error:'! Retry'}[phase];
    display.show(phase==='wallet'?'Confirm in '+request.walletName:'Stake · '+stake,text,button,secondary,duel,showPhantomGuide,ownStatus);
  }
  async function deliver(seat) {
    if (active!==seat || !seat.payload || seat.phase==='saving') return;
    clearTimeout(timer);
    const body=seat.payload;
    seat.phase='saving';render();
    try {
      const result=await api('stake',seat.ticket,body);
      forgetSignature(seat.duel,body);
      if (active===seat && seat.payload===body) {seat.payload=null;onState(result);}
    } catch(error) {
      if (active!==seat || seat.payload!==body) return;
      if (!error.status || error.status>=500 || [408,429].includes(error.status)) {
        seat.phase='delivery';render();
        timer=setTimeout(()=>{if (active===seat && seat.phase==='delivery') void deliver(seat);},3500);
      } else {
        forgetSignature(seat.duel,body);seat.payload=null;
        failed(error.message || 'The signature was rejected. Retry the Devnet check.');
      }
    }
  }
  function failed(message) {
    clearTimeout(timer);
    active.attempt=null;active.phase='error';active.error=message;render();
  }
  async function prepare() {
    const seat=active,attempt=Symbol();
    clearTimeout(timer);
    seat.attempt=attempt;seat.phase='loading';render();
    timer=setTimeout(()=>{if (active===seat && seat.attempt===attempt) failed('The Devnet check timed out. Check your connection and retry.');},30000);
    try {
      const request=await prepareStake(seat.ticket,seat.duel);
      if (active!==seat || seat.attempt!==attempt) return;
      clearTimeout(timer);seat.request=request;seat.phase='ready';render();
      timer=setTimeout(()=>{if (active===seat && seat.phase==='ready') void prepare();},Math.max(0,request.refreshAt-Date.now()));
    } catch(error) {
      if (active===seat && seat.attempt===attempt) failed(error.message || 'Could not prepare the Devnet stake.');
    }
  }
  async function sign() {
    const seat=active;
    if (seat?.phase!=='ready') return;
    const {request}=seat;
    if (Date.now()>=request.refreshAt) {seat.renewedAfterClick=true;void prepare();return;}
    seat.renewedAfterClick=false;
    const attempt=Symbol();seat.attempt=attempt;
    clearTimeout(timer);seat.phase='wallet';seat.slowWallet=false;render();
    timer=setTimeout(()=>{if(active===seat && seat.attempt===attempt) {seat.slowWallet=true;render();}},75000);
    try {
      const signed=await request.sign();
      if (active!==seat || seat.attempt!==attempt) return;
      clearTimeout(timer);seat.payload=signed;
      try {localStorage.setItem(deliveryKey(seat.duel),JSON.stringify(signed));} catch {}
      request.saveReceipt();
      await deliver(seat);
    } catch(error) {
      if (active===seat && seat.attempt===attempt) failed(error.message || 'Could not confirm your stake. Retry the Devnet check.');
    }
  }
  function update(ticket,duel) {
    if (active?.ticket.token!==ticket.token || active.duel.matchId!==duel.matchId) {
      clear();active={ticket,duel,payload:pendingSignature(duel)};
    }
    const seat=active,previous=seat.duel.wager, w=duel.wager;
    seat.duel=duel;
    const mine=w.terms.first===duel.wallet?0:1;
    if (w.stage!=='collecting' || w.signed[mine]) {
      clearTimeout(timer);seat.attempt=null;
      forgetSignature(duel,seat.payload);seat.payload=null;
      seat.phase=w.stage==='collecting'?'accepted':'confirming';render();return;
    }
    if (seat.payload) {
      if (!['saving','delivery'].includes(seat.phase)) void deliver(seat);
      else render();
      return;
    }
    const replaced=previous.offerId && previous.offerId!==w.offerId && seat.request?.blockhash!==w.offerId;
    if (replaced && seat.phase==='wallet') {failed('The previous stake request expired. Dismiss its wallet prompt and retry.');return;}
    if (!seat.phase || seat.phase==='accepted' || seat.phase==='confirming' || (replaced && seat.phase==='ready')) {
      void prepare();return;
    }
    render();
  }
  function refreshWhenVisible() {
    if (document.hidden) return;
    if (active?.phase==='delivery') void deliver(active);
    else if (active?.phase==='ready' && Date.now()>=active.request.refreshAt) void prepare();
  }
  document.addEventListener('visibilitychange',refreshWhenVisible);
  window.addEventListener('focus',refreshWhenVisible);
  window.addEventListener('online',refreshWhenVisible);
  return {update,clear,awaitingReturn:ticket=>active?.ticket.token===ticket.token && ['wallet','saving','delivery'].includes(active.phase)};
}
