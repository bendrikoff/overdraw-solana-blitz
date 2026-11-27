import {total} from './engine.js';
import {SWAPS_PER_DUEL} from './blitz-round-engine.js';
import {renderOutcomeArt} from './outcome-art.js';
import './visuals.js';
import {drawCard} from './face-art.js';
import {abilityArtwork} from './power-icons.js';
import {beginCards,placeCards,finishCards,scorePulse} from './motion.js';
import {updateFeel,actionFeel,abilityFeel,resultFeel} from './gamefeel.js';
import {abilities,canUse} from './abilities.js';
import {setupMatch,refreshWallet,displayWager,payout,reserveVerified,refund,refundInterrupted} from './setup.js';
import {createStakePanel} from './stake-panel.js';
import {searchTicket,enterRoom,clearSearch,rememberMatch,linkWallet,createDealPanel,api,observe,verifyDeal,showReceipt,initRoundDisplay} from './blitz-round-ui.js';
import {initCollection} from './collection-ui.js';
import {initLeaderboard} from './leaderboard-ui.js';
import {connectedDuelWallet,connectVrfWallet} from './blitz-client.js';
import {COIN,formatSol} from './wager.js';
import {initEscrowReceipts,escrowStatus} from './wager-client.js';
import {cardKey,cardName} from './collection.js';
import {applyPattern, clearPattern, renderPatternSvg} from './pattern-art.js';
import {initAvatarPicker} from './avatar-picker.js';
import {paintAvatar} from './avatars.js';

function paintSeatCards(who, styles) {
  const hand = document.getElementById(who + '-hand');
  const back = styles?.back;
  if (hand.dataset.deckBack !== back?.id) {
    if (back) {
      hand.style.setProperty('--hand-back-art', 'url(data:image/svg+xml;base64,' + btoa(renderPatternSvg(back)) + ')');
      hand.dataset.deckBack = back.id;
    } else {
      hand.style.removeProperty('--hand-back-art');
      delete hand.dataset.deckBack;
    }
  }
  for (const zone of [hand, document.getElementById(who + '-table')]) {
    for (const card of zone.children) {
      if (!card.dataset.card) continue;
      const print = styles?.faces[card.dataset.card];
      if (card.dataset.patternInstance === print?.id) continue;
      if (print) applyPattern(card, print);
      else clearPattern(card);
    }
  }
}
initCollection();
let matchLoadout={player:'eye',bot:'seal'};
let toastTimer;
let needsRefresh = false;
const roundDisplay = initRoundDisplay();
const stakePanel = createStakePanel(roundDisplay,next=>accept(next,true),()=>leave());
const dealPanel = createDealPanel(roundDisplay,leaveButton);
const avatarPicker = initAvatarPicker();
const ownPortrait = document.querySelector('.player-avatar');
const rivalPortrait = document.querySelector('.rival-avatar');
function renderAbilities() {
  for (const who of ['player', 'bot']) {
    const id = matchLoadout[who];
    const ability = abilities[id];
    const isPlayer = who === 'player';
    const used = !game[who].abilities.includes(id);
    const control = document.createElement(isPlayer ? 'button' : 'div');
    control.className = 'ability-card ability-' + id + (used ? ' used' : '');
    control.style.setProperty('--ability-color', ability.color);
    control.title = ability.name + '. ' + (used ? 'Already used this round.' : ability.description);
    control.setAttribute('aria-label', control.title);
    control.innerHTML = abilityArtwork(id, !isPlayer);
    if (isPlayer) {
      control.type = 'button';
      control.disabled = !canUse(game, who, id);
      control.onclick = () => activateAbility(who, id);
      if (used) {
        const mark = document.createElement('span');
        mark.className = 'spent-mark';
        mark.setAttribute('aria-hidden', 'true');
        mark.innerHTML = '<svg viewBox="0 0 12 12"><path d="m2 6 3 3 5-6" fill="none" stroke="currentColor" stroke-width="2"/></svg>';
        control.append(mark);
      }
    } else {
      const name = document.createElement('b');
      name.textContent = ability.name;
      control.append(name);
    }
    const rack = document.getElementById(who + '-abilities');
    rack.replaceChildren(control);
    if (isPlayer) {
      const caption = document.createElement('span');
      caption.className = 'hand-ability-caption';
      caption.setAttribute('aria-hidden', 'true');
      caption.textContent = control.title;
      rack.append(caption);
    }
  }
}
function activateAbility(who, id) {
  if (game && who === 'player' && canUse(game, who, id)) {
    verifiedAction({who, action:'ability', ability:id});
  }
}
function showAbilityEffect(who,id){const a=abilities[id];sound(720);clearTimeout(toastTimer);const toast=$('ability-toast');toast.textContent=(who==='player'?'You · ':'Opponent · ')+a.name;toast.hidden=false;toast.dataset.ability=id;abilityFeel(who,id);toastTimer=setTimeout(()=>toast.hidden=true,2200);}
const $=id=>document.getElementById(id);let game,selected=0,muted=true,audio;
function sound(f=440){if(muted)return;try{audio??=new AudioContext();const o=audio.createOscillator(),g=audio.createGain();o.type='triangle';o.frequency.value=f;g.gain.setValueAtTime(.06,audio.currentTime);g.gain.exponentialRampToValueAtTime(.001,audio.currentTime+.13);o.connect(g);g.connect(audio.destination);o.start();o.stop(audio.currentTime+.13);}catch{}}
let ticket=searchTicket(), state=null, busy=false, polling=false, verifiedId=null, verifyingId=null, retryProofAt=0;
function shortWallet(value) { return value ? value.slice(0,4)+'…'+value.slice(-4) : 'Opponent'; }
function gameTicket(id) { return 'pvp:'+id; }
function sameTicket(current) { return Boolean(current && current.token===ticket?.token); }
function isFundedPlay(s) {return s?.currency===COIN && (s.number>1 || Boolean(s.view)) && !['finished','ended'].includes(s.phase);}
function leaveButton() { return [state?.phase==='waiting'?'Close room':isFundedPlay(state)?'Forfeit':'Leave duel',()=>leave()]; }
function stakeLabel(s) {return s.currency===COIN?formatSol(s.amount)+' Devnet SOL':s.amount+' game points';}
function lobby() {
  $('swap-rule-scope').textContent='for the entire duel';
  stakePanel.clear();
  dealPanel.clear();
  game=null; state=null; verifiedId=null; verifyingId=null; retryProofAt=0; selected=0;
  roundDisplay.hide(); roundDisplay.reset(); $('result').hidden=true; $('ability-toast').hidden=true;
  avatarPicker.lobby();
  setupMatch(async(ability,amount,wallet,mode,code)=>{
    ticket=await enterRoom(ability,amount,wallet,mode,code); $('setup-dialog').close();
    roundDisplay.waiting(mode==='create'?'Creating room':'Joining room '+code,'Checking your wallet and Devnet balance…',leave);
    await poll();
  });
}
function abandon(current) {
  pausedWallet=null;walletDisconnected=false;
  const id=state?.matchId || current.matchId || searchTicket()?.matchId;
  if (id && current.currency!==COIN) refund(gameTicket(id));
  clearSearch(current); ticket=null; lobby();
}
async function leave(confirmed=false) {
  const current=ticket;
  if (!current) return lobby();
  const waitingOnly=!current.matchId && !state?.matchId;
  if (!waitingOnly && walletMissing(current)) { void poll(); return; }
  if (isFundedPlay(state) && confirmed!==true) {
    roundDisplay.show('Forfeit this duel?','Your opponent will win the entire pot.',
      ['Forfeit · '+stakeLabel(state),()=>leave(true)],['Keep playing',()=>accept(state,true)]);return;
  }
  try {
    const result=await api('leave',current,{waitingOnly});
    if (!sameTicket(current)) return;
    if (waitingOnly && result.matchId && result.phase!=='ended') {
      if (walletMissing(current)) {ticket=rememberMatch(current,result.matchId,result.wallet);showWalletPause(ticket);}
      else accept(result,true);
      return;
    }
    if (result.phase==='ended' && result.wager) {accept(result,true);return;}
    if (result.phase==='finished' && result.round?.id!==verifiedId) { accept(result,true); return; }
    abandon(current);
  } catch(error) {
    if (!sameTicket(current)) return;
    if (error.status===410) return abandon(current);
    roundDisplay.show('Could not leave the duel',error.message,['Retry',leave]);
  }
}
function accept(next,force=false,command=null) {
  if (next.matchId && state?.matchId===next.matchId && (next.version<state.version ||
      (next.version===state.version && next.wager?.revision<state.wager?.revision))) return;
  if (state?.matchId && next.phase==='waiting') return;
  if (next.phase!=='funding') stakePanel.clear(next);
  if (next.phase!=='deal') dealPanel.clear(next);
  const old=state;
  if (next.view && (command || next.round?.id!==old?.round?.id || next.view.revision!==old?.view?.revision)) observe(next,command);
  const changed=old?.phase!==next.phase || old?.version!==next.version || old?.matchId!==next.matchId ||
    JSON.stringify(old?.wager)!==JSON.stringify(next.wager) ||
    JSON.stringify(old?.cardStyles)!==JSON.stringify(next.cardStyles);
  state=next;
  ticket=rememberMatch(ticket,next.matchId || null,next.wallet);
  if (!changed && !force) return;
  paintAvatar(ownPortrait,next.avatar);
  if (next.matchId) paintAvatar(rivalPortrait,next.opponentAvatar);
  displayWager(next);
  if (next.phase==='waiting') {
    roundDisplay.waiting('Waiting for an opponent','Stake per player · '+stakeLabel(next)+'. Send the invite link to another player and keep this room open.',leave,next.roomCode);
    return;
  }
  if (next.phase==='ended') {
    if (next.currency!==COIN) refund(gameTicket(next.matchId));
    const title=next.outcome==='player'?'You won the duel!':next.outcome==='bot'?'You lost the duel':'Duel complete';
    roundDisplay.show(title,(next.reason || 'The room has closed.')+(next.wager?' '+escrowStatus(next.wager):''),
      ['Back to menu',()=>abandon(ticket)],next.wager?['Stake receipt',()=>document.dispatchEvent(new CustomEvent('overdraw:open-escrow',{detail:next.matchId}))]:null,next);
    return;
  }
  if (next.phase==='wallets') {
    const message=next.wallet?'Your wallet is connected. Waiting for the other player to connect.':'Connect your Devnet wallet and sign the message to take your seat.';
    roundDisplay.show('Both players are seated',message,next.wallet?null:['Connect wallet',()=>interact(()=>linkWallet(ticket,state))],leaveButton(),next);
    return;
  }
  if (next.phase==='funding') {
    stakePanel.update(ticket,next);
    return;
  }
  if (next.phase==='deal') {
    dealPanel.update(ticket,next);
    return;
  }
  if (next.currency!==COIN) reserveVerified(next.amount,gameTicket(next.matchId));
  roundDisplay.hide();
  const dealing=next.round.id!==old?.round?.id || !game || !old?.view;
  if (dealing) { selected=0; clearTimeout(toastTimer); $('ability-toast').hidden=true; roundDisplay.reset(); verifiedId=null; }
  if (next.view.revision!==old?.view?.revision) selected=0;
  matchLoadout={player:next.ability,bot:next.opponentAbility};
  game={...next.view,round:next.number,wins:next.wins};
  $('bot-name').textContent=shortWallet(next.opponentWallet); $('bot-name').title=next.opponentWallet;
  if (!game.done) $('result').hidden=true;
  render(dealing);
  if (old?.view && !dealing && old.view.revision+1===game.revision) {
    const who=old.view.turn;
    const before=old.view[who], after=game[who];
    const ability=before.abilities.find(id=>!after.abilities.includes(id));
    if (ability) showAbilityEffect(who,ability);
    else { const action=after.table.length>before.table.length?'play':after.swaps<before.swaps?'swap':'stand'; actionFeel(who,action); sound(350); }
  }
  if (game.done) {
    renderResult();
    if (!old?.view?.done || dealing) resultFeel(game.winner, total(game.player.table)>21);
    if (verifiedId!==next.round.id) void checkResult();
  }
}
async function checkResult() {
  const current=ticket, roundState=state;
  if (!current || !roundState?.view?.done || verifyingId===roundState.round.id || verifiedId===roundState.round.id) return;
  const id=roundState.round.id;
  verifyingId=id;
  $('next').disabled=true; $('next').textContent='Verifying the deal…';
  try {
    const receipt=await verifyDeal(roundState);
    if (!sameTicket(current) || state?.round?.id!==id || state.phase==='ended') return;
    if (state.phase==='finished' && state.currency!==COIN) payout(state.wins.player>=3?'player':'bot',gameTicket(state.matchId));
    verifiedId=id; showReceipt(receipt); renderResult();
  } catch(error) {
    if (!sameTicket(current) || state?.round?.id!==id || state.phase==='ended') return;
    $('result-detail').textContent=error.message; $('next').textContent='Retry verification'; $('next').disabled=false;
    retryProofAt=Date.now()+12000;
  } finally { if (verifyingId===id) verifyingId=null; }
}
function walletMissing(current) {
  return Boolean(current?.wallet && connectedDuelWallet()!==current.wallet);
}
let pausedWallet=null, walletDisconnected=false;
function showWalletPause(current,message) {
  stakePanel.clear();
  dealPanel.clear();
  pausedWallet=current.wallet;
  roundDisplay.show('Connect your duel wallet',message || 'Select '+shortWallet(current.wallet)+' to resume this duel.', ['Connect wallet',async()=>{
    try {
      if (await connectVrfWallet()!==current.wallet) throw Error('Select the original wallet: '+current.wallet+'.');
      pausedWallet=null; needsRefresh=true; void poll();
    } catch(error) { if (sameTicket(current)) showWalletPause(current,error.message); }
  }],!current.matchId && !state?.matchId?['Back to menu',()=>leave()]:null);
}
async function interact(operation,command=null) {
  if (busy || !ticket) return;
  if (walletMissing(ticket)) { showWalletPause(ticket); return; }
  const current=ticket; busy=true;
  try {
    const next=await operation();
    if (sameTicket(current)) {
      if (walletMissing(current)) showWalletPause(current);
      else accept(next,true,command);
    }
  } catch(error) {
    if (!sameTicket(current)) return;
    if (error.status===410) return abandon(current);
    if (error.status===409 && command) {
      try { accept(await api('state',current),true); } catch {}
      return;
    }
    roundDisplay.show('Duel status',error.message || 'Could not reach the table.',['Return to duel',()=>accept(state,true)],leaveButton());
  } finally { busy=false; }
}
async function poll() {
  const current=ticket;
  if (polling || !current || (state?.phase==='ended' && (!state.wager || ['paid','refunded','void'].includes(state.wager.stage)))) return;
  polling=true;
  try {
    if (walletMissing(current)) {
      if (!connectedDuelWallet() && (stakePanel.awaitingReturn(current) || dealPanel.awaitingReturn(current))) return;
      if (!current.matchId && !state?.matchId && (walletDisconnected || connectedDuelWallet())) {
        const result=await api('leave',current,{waitingOnly:true});
        if (!sameTicket(current)) return;
        if (result.phase==='ended') { abandon(current); return; }
        ticket=rememberMatch(current,result.matchId,result.wallet);
      }
      if (pausedWallet!==current.wallet) showWalletPause(current);
      return;
    }
    walletDisconnected=false;
    if (pausedWallet) { pausedWallet=null;needsRefresh=true; }
    const next=current.joined || !current.signature ? await api('state',current) : await api('join',current,{
      profile:current.profile,ability:current.ability,amount:current.amount,currency:current.currency,
      wallet:current.wallet,nonce:current.nonce,signature:current.signature,avatar:current.avatar,mode:current.mode,code:current.code
    });
    if (!sameTicket(current)) return;
    if (next.wallet && next.wallet!==connectedDuelWallet()) {
      ticket=rememberMatch(current,next.matchId || null,next.wallet); needsRefresh=true; return;
    }
    if (!busy || next.phase==='ended') { accept(next,needsRefresh); needsRefresh=false; }
    if (state?.view?.done && verifiedId!==state.round.id && !verifyingId && Date.now()>=retryProofAt) void checkResult();
  } catch(error) {
    if (!sameTicket(current)) return;
    if (error.status===410 || (!state && [400,403,409].includes(error.status))) {
      const id=current.matchId || searchTicket()?.matchId;
      if (id && current.currency!==COIN) refund(gameTicket(id));
      stakePanel.clear();clearSearch(current); ticket=null;
      roundDisplay.show('Room unavailable',error.message,['Back to menu',lobby]);
    } else if (!busy) {
      if (game && state?.phase==='playing') $('message').textContent='Reconnecting…';
      else roundDisplay.show('Reconnecting',error.message || 'Checking your connection…',['Retry',()=>{ state=null; void poll(); }],['Leave',leave]);
      needsRefresh=true;
    }
  } finally { polling=false; }
}
function verifiedAction(command) {
  if (busy || !game || game.done || game.turn!=='player' || !state?.round) return;
  const {action,index,ability}=command;
  const payload={action,revision:game.revision,matchId:state.matchId,roundId:state.round.id};
  if (index!==undefined) payload.index=index;
  if (ability!==undefined) payload.ability=ability;
  void interact(()=>api('act',ticket,payload),payload);
}
function continueMatch() {
  if (!state?.view?.done) return;
  if (verifiedId!==state.round.id) { void checkResult(); return; }
  if (state.phase==='finished') { abandon(ticket); return; }
  if (!state.ready) void interact(()=>api('ready',ticket,{matchId:state.matchId,roundId:state.round.id}));
}
function card(c, index, interactive = false) {
  const el = document.createElement(interactive ? 'button' : 'div');
  el.className = 'card';
  el.dataset.card = cardKey(c.rank, c.suit);
  el.classList.toggle('red', ['♥', '♦'].includes(c.suit));
  el.classList.toggle('face', ['J', 'Q', 'K'].includes(c.rank));
  el.classList.toggle('selected', interactive && index === selected);
  el.innerHTML = `<span class="corner">${c.rank}<small>${c.suit}</small></span><span class="suit">${c.suit}</span><span class="corner bottom">${c.rank}<small>${c.suit}</small></span>`;
  const finish = document.createElement('i');
  finish.className = 'card-finish';
  finish.setAttribute('aria-hidden', 'true');
  el.append(drawCard(c), finish);
  if (interactive) {
    el.setAttribute('aria-label', cardName(c, true));
    const back = document.createElement('i');
    back.className = 'card-deal-back';
    back.setAttribute('aria-hidden', 'true');
    back.addEventListener('animationend', () => back.remove(), {once: true});
    el.append(back);
  }
  return el;
}
function render(dealing = false) {
  beginCards(dealing);
  for (const who of ['player', 'bot']) {
    placeCards($(who + '-table'), game[who].table, card);
    const score = total(game[who].table), label = $(who + '-total');
    if (label.dataset.score !== String(score)) scorePulse(label);
    label.dataset.score = score;
    label.innerHTML = `<span class="score-owner">${who === 'player' ? 'You' : 'Opponent'}</span> ${score} <small>/ 21</small>`;
    label.classList.toggle('bust', score > 21);
  }
  $('player-table').querySelectorAll('.card-deal-back').forEach(layer => layer.remove());
  const enabled = game.turn === 'player' && !game.done && !game.player.stopped;
  const hand = $('player-hand');
  placeCards(hand, game.player.hand, (c, i) => card(c, i, true));
  [...hand.children].forEach((el, i) => {
    el.classList.toggle('selected', i === selected);
    el.setAttribute('aria-pressed', String(i === selected));
    el.disabled = !enabled;
    el.onclick = () => { selected = i; sound(350); render(); };
  });
  const otherHand = $('bot-hand');
  if ((game.player.reveal || game.done) && game.bot.hand.every(Boolean)) {
    placeCards(otherHand, game.bot.hand, card);
  } else if (dealing || otherHand.childElementCount !== game.bot.hand.length || otherHand.querySelector('.card')) {
    otherHand.replaceChildren(...game.bot.hand.map(() => {
      const back = document.createElement('div');
      back.className = 'back';
      return back;
    }));
  }
  for (const who of ['player', 'bot']) paintSeatCards(who, state?.cardStyles?.[who]);
  $('deck-count').textContent = game.remaining;
  $('round').textContent = `Round ${game.round} · VRF`;
  $('pw').textContent = game.wins.player;
  $('bw').textContent = game.wins.bot;
  const has = Boolean(game.player.hand[selected]);
  $('play').disabled = !enabled || !has;
  $('swap').disabled = !enabled || !has || game.player.swaps === 0 || game.remaining === 0 || game.player.sealed;
  $('stand').disabled = !enabled;
  const perRound = state.round.swapScope === 'round';
  const swapScope = perRound ? 'round' : 'duel';
  $('swap').querySelector('small').textContent = `${game.player.swaps}/${SWAPS_PER_DUEL} per ${swapScope}`;
  $('swap').title = (game.player.sealed ? 'Seal blocks swaps for the rest of this round. ' : '') +
    `${game.player.swaps} of ${SWAPS_PER_DUEL} swaps left this ${swapScope} (2)`;
  $('swap-rule-scope').textContent = perRound ? 'per round' : 'for the entire duel';
  $('bot-status').textContent = game.bot.stopped ? 'Standing' : game.turn === 'bot' ? 'Choosing a move…' : 'Waiting for your turn';
  $('player-status').textContent = game.player.stopped ? 'Standing' : game.turn === 'player' ? 'Your turn' : 'Opponent’s turn';
  $('hint').textContent = enabled ? 'Choose a card' : game.done ? 'Round over' : 'Opponent’s turn';
  $('message').textContent = game.done ? 'Round over' : game.player.stopped ? 'You stood. Waiting for your opponent.' :
    game.turn === 'bot' ? 'Your opponent is choosing a card…' : game.player.sealed ? 'Your turn · swaps blocked' : 'Your turn';
  $('round-value').textContent = game.roundValue;
  $('stake-label').textContent = game.roundValue === 2 ? 'points' : 'point';
  document.body.classList.toggle('high-stakes', game.roundValue === 2);
  document.body.classList.toggle('eye-open', game.player.reveal);
  document.body.classList.toggle('swap-sealed', game.player.sealed);
  renderAbilities(); refreshWallet(); finishCards(); updateFeel(game);
}
function renderResult() {
  const finished=state.phase==='finished', won=game.winner==='player', verified=verifiedId===state.round.id;
  $('result').dataset.outcome=game.winner;
  renderOutcomeArt($('result-art'),game.winner,state.round.id,finished);
  $('result-kicker').textContent=finished?'Duel complete':'Round '+game.round+' complete';
  $('result-title').textContent=game.winner==='draw'?'Draw':won?(finished?'You won the duel!':'You won the round!'):(finished?'You lost the duel':'You lost the round');
  const credited=state.wager?.stage==='paid' || state.currency!==COIN;
  $('result-detail').textContent= 'You '+total(game.player.table)+' · Opponent '+total(game.bot.table)+(finished&&verified&&credited?' · '+(won?'Won ':'Lost ')+stakeLabel(state):'')+
    (finished && state.wager?' · '+escrowStatus(state.wager):'');
  if(finished && state.wager && !$('blitz-receipt').querySelector('[data-escrow-id]')){
    const link=document.createElement('a');link.textContent='Stake receipt';link.href='#escrow-'+state.matchId;link.dataset.escrowId=state.matchId;$('blitz-receipt').append(link);
  }
  $('next').disabled=!verified || (!finished && state.ready);
  $('next').textContent=!verified?'Verifying the deal…':finished?'Back to menu':state.ready?'Waiting for your opponent…':'Next round →';
  $('result').hidden=false;
}
function act(who,action,index=0){
  if(busy||!game||game.done||game.turn!==who||game[who].stopped)return;
  const side=game[who];
  if(action!=='stand'&&!side.hand[index])return;
  if(action==='swap'&&(!side.swaps||!game.remaining||side.sealed))return;
  verifiedAction(action==='stand'?{who,action}:{who,action,index});
}
$('play').onclick=()=>act('player','play',selected);$('swap').onclick=()=>act('player','swap',selected);$('stand').onclick=()=>act('player','stand');$('next').onclick=continueMatch;$('restart').onclick=()=>{ if(ticket) void leave(); else lobby(); };$('rules').onclick=()=>$('rules-dialog').showModal();document.querySelectorAll('.close,.close-rules').forEach(b=>b.onclick=()=>$('rules-dialog').close());$('sound').onclick=()=>{muted=!muted;$('sound').textContent=`Sound ${muted?'off':'on'}`;$('sound').setAttribute('aria-label',muted?'Enable sound':'Mute sound');sound();};document.addEventListener('keydown',e=>{if(!game||document.querySelector('dialog[open]')||e.target.matches('select,button,input')||e.repeat)return;if(['1','2','3'].includes(e.key)){e.preventDefault();$({1:'play',2:'swap',3:'stand'}[e.key]).click();}if(['ArrowLeft','ArrowRight'].includes(e.key)&&game.turn==='player'&&!game.done){selected=(selected+(e.key==='ArrowRight'?1:-1)+game.player.hand.length)%game.player.hand.length;render();}});
refundInterrupted();
if (ticket) {
  if (!ticket.matchId && !walletMissing(ticket)) roundDisplay.waiting('Rejoining room','Checking your session…',leave);
  else roundDisplay.show('Resuming duel','Checking your session…',null,['Leave',leave]);
  void poll();
} else lobby();
initLeaderboard();
initEscrowReceipts();
setInterval(()=>{ if (ticket) void poll(); },1500);
window.addEventListener('overdraw:duel-wallet',event=>{
  walletDisconnected=event.detail==='disconnect' || (event.detail==='accountChanged' && !connectedDuelWallet());
  if(ticket) {needsRefresh=true; void poll();}
});
document.addEventListener('overdraw:card-loadout', () => { if (state?.view) void poll(); });
window.addEventListener('online',()=>{ needsRefresh=true; void poll(); });
window.addEventListener('storage',event=>{
  if (event.key==='overdraw-wallet') refreshWallet();
  if (event.key==='overdraw-pvp-search' && (searchTicket()?.token || null)!==(ticket?.token || null)) location.reload();
});
