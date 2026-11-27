import {walletMessage,roomMessage} from './multiplayer-message.js';
import {toHex} from './procedural-seed.js';
import {verifyRoundTranscript} from './blitz-shuffle.js';
import {renderOutcomeArt} from './outcome-art.js';
import {COIN} from './wager.js';
import {paintAvatar} from './avatars.js';
import {drawCard} from './face-art.js';
import {explorerUrl,prepareSharedDeal,clearDealRequest} from './blitz-client.js';
import {phantomDevnetHint} from './stake-wallet.js';

const activeKey='overdraw-pvp-search', profileKey='overdraw-pvp-profile', evidenceKey='overdraw-pvp-evidence';
const fresh=()=>toHex(crypto.getRandomValues(new Uint8Array(32)));
const hex=value=>typeof value==='string' && /^[0-9a-f]{64}$/.test(value);
export function searchTicket() {
  try { const saved=JSON.parse(localStorage.getItem(activeKey)); if (hex(saved?.token)) return saved; } catch {}
  return null;
}
export async function enterRoom(ability,amount,wallet,mode,code,avatar) {
  const client=await import('./blitz-client.js');
  if (!wallet || wallet!==client.connectedDuelWallet()) throw Error('Connect your wallet before taking a seat.');
  if (searchTicket()) throw Error('A duel is already open in this browser.');
  let profile=localStorage.getItem(profileKey);
  if (!hex(profile)) { profile=fresh(); localStorage.setItem(profileKey,profile); }
  const ticket={token:fresh(),profile,ability,amount,currency:COIN,wallet,mode,code,avatar};
  const {nonce}=await api('challenge',ticket,{wallet});
  if (!hex(nonce) || client.connectedDuelWallet()!==wallet) throw Error('The signing wallet changed. Connect again.');
  try {
    ticket.signature=await client.signWalletMessage(wallet,roomMessage(location.host.toLowerCase(),wallet,nonce,amount,ability,mode,code,avatar));
  } catch(error) {
    if (error?.code===4001) throw Error('Room confirmation cancelled. No stake was placed.');
    throw error;
  }
  if (client.connectedDuelWallet()!==wallet || searchTicket()) throw Error('The signing wallet or browser session changed.');
  ticket.nonce=nonce;
  localStorage.setItem(activeKey,JSON.stringify(ticket));
  return ticket;
}
export function rememberMatch(ticket,id,wallet) {
  const current=searchTicket();
  if (current?.token!==ticket.token) return ticket;
  if (current.joined && current.matchId===id && (!wallet || current.wallet===wallet)) return current;
  const saved={...current,joined:true,matchId:id,wallet:wallet || current.wallet};
  delete saved.signature;
  delete saved.nonce;
  localStorage.setItem(activeKey,JSON.stringify(saved));
  return saved;
}
export function clearSearch(ticket) {
  if (searchTicket()?.token===ticket.token) localStorage.removeItem(activeKey);
  sessionStorage.removeItem(evidenceKey);
}
export async function api(method,ticket,fields={}) {
  const response=await fetch('/api/matches/'+method,{method:'POST',headers:{'Content-Type':'application/json'},
    cache:'no-store',body:JSON.stringify({token:ticket.token,...fields}),signal:AbortSignal.timeout(22000)});
  const body=await response.json();
  if (!response.ok) throw Object.assign(new Error(body.error || 'Could not reach the duel.'),{status:response.status});
  return body;
}
export async function linkWallet(ticket,state) {
  const client=await import('./blitz-client.js');
  const wallet=await client.connectVrfWallet();
  const signature=await client.signMatchSeat(wallet,walletMessage(state.matchId,state.challenge,wallet));
  return api('wallet',ticket,{matchId:state.matchId,wallet,signature});
}
export function createDealPanel(display,leaveButton) {
  let active,timer;
  function render(seat) {
    if (active!==seat) return;
    const {duel}=seat;
    let button;
    if (seat.phase==='ready') button=['Sign deal',()=>void sign(seat)];
    if (seat.phase==='error') button=['Retry deal',()=>void prepare(seat)];
    display.show('Deal · Round '+duel.number,seat.message,button,leaveButton(),duel);
  }
  function set(seat,phase,message) {
    seat.phase=phase;seat.message=message;render(seat);
  }
  function schedule(seat,delay) {
    clearTimeout(timer);
    timer=setTimeout(()=>{if(active===seat) void prepare(seat);},delay);
  }
  function sent(seat) {
    set(seat,'submitted','Signature sent to Devnet. Waiting for the shuffle to be confirmed.');
    // A dropped broadcast can be safely repeated with the same saved signature.
    if (!seat.duel.round.opening) schedule(seat,7000);
  }
  function failed(seat,error) {
    if (error.dealSigned) {set(seat,'sending',error.message);schedule(seat,3500);}
    else set(seat,'error',error.message || 'Could not prepare the Devnet deal.');
  }
  async function prepare(seat) {
    clearTimeout(timer);
    if (!['sending','submitted'].includes(seat.phase)) set(seat,'preparing','Both stakes are in escrow. Checking the round on Devnet…');
    try {
      const request=await prepareSharedDeal(seat.duel.round);
      if (active!==seat || seat.duel.round.opening) return;
      seat.request=request;
      if (request.submitted) {sent(seat);return;}
      set(seat,'ready','Both stakes are in escrow. Sign the shuffle request on Solana Devnet.');
      schedule(seat,Math.max(0,request.refreshAt-Date.now()));
    } catch(error) {if (active===seat && !seat.duel.round.opening) failed(seat,error);}
  }
  async function sign(seat) {
    if (active!==seat || seat.phase!=='ready') return;
    if (Date.now()>=seat.request.refreshAt) {void prepare(seat);return;}
    clearTimeout(timer);
    set(seat,'wallet','Confirm the deal in your Devnet wallet.');
    try {
      await seat.request.submit(()=>{if(active===seat && !seat.duel.round.opening) set(seat,'sending','Deal signed. Sending the shuffle request to Solana Devnet…');});
      if (active===seat && !seat.duel.round.opening) sent(seat);
    } catch(error) {if (active===seat && !seat.duel.round.opening) failed(seat,error);}
  }
  function clear(next) {
    if (active && next?.matchId===active.duel.matchId && next.phase!=='deal')
      clearDealRequest(active.request?.programId,active.duel.wallet,active.duel.round);
    clearTimeout(timer);active=null;
  }
  function update(ticket,duel) {
    const same=active?.token===ticket.token && active.duel.round.id===duel.round.id;
    if (!same) {clear();active={token:ticket.token,duel};}
    const seat=active;seat.duel=duel;
    if (duel.round.opening) {
      clearTimeout(timer);
      set(seat,'confirmed','Deal confirmed on Devnet. Your cards will appear once the shuffle is verified.');
    } else if (duel.round.role!=='player') {
      const signer=duel.round.signer;
      set(seat,'opponent','Both stakes are in escrow. Waiting for '+signer.slice(0,4)+'…'+signer.slice(-4)+' to request the shuffle on Devnet.');
    } else if (!same) void prepare(seat);
    else render(seat);
  }
  return {update,clear,awaitingReturn:ticket=>active?.token===ticket.token && ['wallet','sending','submitted'].includes(active.phase)};
}
function evidence(roundId) {
  try {
    const saved=JSON.parse(sessionStorage.getItem(evidenceKey));
    if (saved?.id===roundId) return saved;
  } catch {}
  return {id:roundId,observed:{},commands:{}};
}
export function observe(state, commanded) {
  const {round,view}=state;
  if (!view) return;
  const seen=evidence(round.id);
  const remember=(card,owner)=>{
    if (!Number.isInteger(card?.index) || card.index<0 || card.index>=52 ||
        !/^(A|[2-9]|10|J|Q|K)[♠♥♦♣]$/.test(card.rank+card.suit)) throw new Error('Invalid card in the deal.');
    const existing=seen.observed[card.index];
    if (existing && (existing.rank!==card.rank || existing.suit!==card.suit || (existing.owner && owner && existing.owner!==owner))) throw new Error('A card changed during this deal.');
    seen.observed[card.index]={index:card.index,rank:card.rank,suit:card.suit,owner:owner || existing?.owner};
  };
  if (!view.player.reveal && view.bot.hand.some(Boolean)) throw new Error('Unexpected opponent cards in this deal.');
  for (const card of view.observed) remember(card);
  for (const card of [...view.player.hand,...view.player.table]) remember(card,round.role);
  const peer=round.role==='player'?'bot':'player';
  for (const card of [...view.bot.hand.filter(Boolean),...view.bot.table]) remember(card,peer);
  if (commanded) seen.commands[commanded.revision]=commanded;
  sessionStorage.setItem(evidenceKey,JSON.stringify(seen));
}
export async function verifyDeal(state) {
  const {round,view}=state, mineFirst=round.role==='player';
  const path='/api/matches/proofs/'+round.id;
  const response=await fetch(path,{cache:'no-store',signal:AbortSignal.timeout(20000)});
  if (!response.ok) throw new Error('Could not load the completed round transcript.');
  const proof=await response.json(), rules=proof.duel?.options;
  const client=await import('./blitz-client.js');
  const receipt=await client.readVerifiedOpening(round.opening,{kind:2,nonce:round.id,commitment:round.commitment,wallet:round.signer});
  const seen=evidence(round.id);
  const movesMatch=Object.values(seen.commands).every(command=>{
    const move=proof.duel?.actions?.[command.revision];
    return move && move.who===round.role && move.action===command.action && move.index===command.index && move.id===command.ability;
  });
  const expectedWinner=view.winner==='draw'?'draw':view.winner==='player'?round.role:mineFirst?'bot':'player';
  if (!rules || rules.mode!=='pvp' || rules.matchId!==state.matchId || rules.number!==state.number || rules.amount!==state.amount ||
      rules.currency!==state.currency || (round.swapScope && round.swapScope!==(rules.swapsAtStart?'duel':'round')) ||
      rules.firstWallet!==(mineFirst?state.wallet:state.opponentWallet) || rules.secondWallet!==(mineFirst?state.opponentWallet:state.wallet) ||
      rules.playerAbility!==(mineFirst?state.ability:state.opponentAbility) || rules.botAbility!==(mineFirst?state.opponentAbility:state.ability) ||
      !Object.keys(receipt).every(key=>proof[key]===receipt[key]) || proof.duel.winner!==expectedWinner ||
      proof.duel.roundValue!==view.roundValue || !movesMatch || !verifyRoundTranscript(proof,Object.values(seen.observed))) {
    throw new Error('The published deal does not match your cards and Devnet receipt.');
  }
  return {path,explorer:client.explorerUrl(round.opening),count:proof.draws.length};
}
export function showReceipt(proof) {
  const text=document.createElement('p'); text.textContent='Deal verified · Cards drawn: '+proof.count;
  const links=[[proof.explorer,'Solana Explorer'],[proof.path,'Deal history']].map(([href,label])=>{
    const link=document.createElement('a'); link.href=href; link.textContent=label; link.target='_blank'; link.rel='noopener noreferrer'; return link;
  });
  document.getElementById('blitz-receipt').replaceChildren(text,...links);
}
function createSearchFan() {
  const fan = document.createElement('div');
  fan.className = 'search-fan';
  fan.setAttribute('aria-hidden', 'true');
  for (let i = 0; i < 5; i++) {
    const card = document.createElement('div');
    card.className = 'search-card';
    const back = document.createElement('div');
    back.className = 'search-back';
    if (i === 2) {
      const turn = document.createElement('div');
      turn.className = 'search-turn';
      const face = document.createElement('div');
      face.className = 'search-face';
      face.append(drawCard({rank: 'A', suit: '♠'}));
      turn.append(back, face);
      card.append(turn);
    } else {
      card.append(back);
    }
    fan.append(card);
  }
  return fan;
}

export function initRoundDisplay() {
  const notice=document.createElement('dialog');
  notice.id='blitz-round-notice'; notice.setAttribute('aria-labelledby','blitz-round-title');
  notice.innerHTML='<h2 id="blitz-round-title" tabindex="-1"></h2><p role="status"></p><button type="button" hidden></button><button type="button" hidden></button>';
  const art=document.createElement('div');
  art.className='outcome-art'; art.hidden=true; art.setAttribute('aria-hidden','true');
  notice.prepend(art);
  notice.addEventListener('cancel',event=>event.preventDefault()); document.body.append(notice);
  const receipt=document.createElement('div'); receipt.id='blitz-receipt'; document.getElementById('next').before(receipt);
  const buttons=[...notice.querySelectorAll('button')];
  const steps = document.createElement('ol');
  steps.className = 'room-progress';
  steps.setAttribute('aria-label', 'Duel setup');
  for (const label of ['Room', 'Stakes', 'Deal']) {
    const step = document.createElement('li');
    step.textContent = label;
    steps.append(step);
  }
  notice.prepend(steps);
  function progress(index) {
    steps.hidden = index < 0;
    Array.from(steps.children).forEach((step, i) => {
      step.classList.toggle('complete', i < index);
      if (i === index) step.setAttribute('aria-current', 'step');
      else step.removeAttribute('aria-current');
    });
  }
  const faces=document.createElement('div');
  faces.className='duel-avatars'; faces.hidden=true;
  faces.innerHTML='<figure><img alt="" width="46" height="46"><figcaption>You</figcaption></figure><span aria-hidden="true">VS</span><figure><img alt="" width="46" height="46"><figcaption>Opponent</figcaption></figure>';
  notice.querySelector('h2').after(faces);
  const [own,peer]=faces.querySelectorAll('img');
  const marks=[...faces.querySelectorAll('figure')].map(figure=>{
    const mark=document.createElement('span');mark.className='stake-mark';mark.hidden=true;
    mark.setAttribute('role','status');figure.append(mark);return mark;
  });
  function showSignatures(duel,ownStatus) {
    const w=duel?.wager, visible=w && ['funding','deal'].includes(duel.phase);
    const mine=w?.terms.first===duel?.wallet?0:1;
    marks.forEach((mark,i)=>{
      mark.hidden=!visible;
      if (!visible) return;
      const signed=Boolean(w.signed[i===0?mine:1-mine]);
      const label=signed?(w.stage==='locked'?'✓ Deposited':'✓ Signed'):(i===0 && ownStatus || '○ Pending');
      if (mark.textContent!==label) {
        mark.textContent=label;mark.dataset.signed=String(signed);
        mark.setAttribute('aria-label',(i===0?'Your stake':'Opponent’s stake')+' · '+label.slice(2));
      }
    });
  }
  const balanceLink=document.createElement('a');
  balanceLink.className='stake-balance-link';balanceLink.hidden=true;
  balanceLink.textContent='View wallet balance on Solana Devnet ↗';
  balanceLink.target='_blank';balanceLink.rel='noopener noreferrer';
  notice.querySelector('p').after(balanceLink);
  const phantomGuide=document.createElement('aside');
  phantomGuide.className='stake-phantom-guide';phantomGuide.hidden=true;
  phantomGuide.innerHTML='<strong>Phantom network</strong><span></span><a href="https://help.phantom.com/articles/5997313271699" target="_blank" rel="noopener noreferrer">Using Devnet in Phantom ↗</a>';
  phantomGuide.querySelector('span').textContent=phantomDevnetHint;
  balanceLink.before(phantomGuide);
  const invite=document.createElement('div');
  invite.className='room-invite';invite.hidden=true;
  invite.innerHTML='<span>Room code</span><strong></strong><button type="button">Copy invite link</button><input type="url" aria-label="Room invite link" readonly hidden>';
  notice.querySelector('p').after(invite);
  const copy=invite.querySelector('button'), link=invite.querySelector('input');
  copy.onclick=async()=>{
    try {await navigator.clipboard.writeText(link.value);copy.textContent='Link copied';}
    catch {link.hidden=false;link.focus();link.select();}
  };
  let fan;
  function display(title,text,primary,secondary,duel,showPhantomGuide=false,ownStatus) {
    const outcome = duel?.phase === 'ended' && duel.outcome;
    art.hidden = !outcome;
    if (outcome) renderOutcomeArt(art, outcome, duel.matchId, true);
    notice.querySelector('h2').textContent=title;
    faces.hidden=!duel || duel.phase==='ended';showSignatures(duel,ownStatus);
    phantomGuide.hidden=!showPhantomGuide;
    balanceLink.hidden=duel?.phase!=='funding' || !duel.wallet;
    if (!balanceLink.hidden) balanceLink.href=explorerUrl(duel.wallet);
    if (duel) {paintAvatar(own,duel.avatar);paintAvatar(peer,duel.opponentAvatar);}
    const status=notice.querySelector('p'); if (status.textContent!==text) status.textContent=text;
    [primary,secondary].forEach((item,i)=>{ buttons[i].hidden=!item; buttons[i].textContent=item?.[0] || ''; buttons[i].onclick=item?.[1] || null; });
    if (!notice.open) {
      notice.showModal();
      notice.querySelector('h2').focus({preventScroll:true});
    }
  }
  return {
    show(title,text,primary,secondary,duel,showPhantomGuide,ownStatus) {
      invite.hidden=true;notice.classList.remove('is-searching');
      progress(['wallets', 'funding', 'deal'].indexOf(duel?.phase));
      display(title,text,primary,secondary,duel,showPhantomGuide,ownStatus);
    },
    waiting(title,text,onCancel,code) {
      if (!fan) { fan=createSearchFan(); steps.after(fan); }
      notice.classList.add('is-searching');
      progress(0);
      invite.hidden=!code;
      if (code && (invite.querySelector('strong').textContent!==code || !notice.open)) {
        invite.querySelector('strong').textContent=code;
        const url=new URL('/',location.href);url.searchParams.set('room',code);
        link.value=url.href;link.hidden=true;copy.textContent='Copy invite link';
      }
      display(title,text,null,[code?'Close room':'Cancel',onCancel]);
    },
    hide(){
      notice.classList.remove('is-searching');
      if (notice.open) notice.close();
    },
    reset(){ receipt.replaceChildren(); }
  };
}
