import {abilities} from './abilities.js';
import {reserve,settle,cancel} from './wallet.js';
import {abilityArtwork} from './power-icons.js';
import {formatSol,parseSol} from './wager.js';
import {walletBalance} from './wager-client.js';
import {collectionWalletProvider,connectedDuelWallet,connectVrfWallet} from './blitz-client.js';

import {initRoomLobby} from './room-lobby.js';

const $=id=>document.getElementById(id);
let chosen='eye', startCallback, starting=false, connecting=false;
function readWallet() {
  try {
    const saved=JSON.parse(localStorage.getItem('overdraw-wallet'));
    if (saved && Number.isSafeInteger(saved.balance) && saved.balance>=0 && Number.isSafeInteger(saved.held) && saved.held>=0) return saved;
  } catch {}
  return {balance:1000,held:0};
}
function save(wallet) { localStorage.setItem('overdraw-wallet',JSON.stringify(wallet)); refreshWallet(); }
let cachedWallet=null,cachedBalance=null,lastRead=0,reading=false,displayState=null,watched;
const stakeControls=[...document.querySelectorAll('#bet-minus,#bet-plus,#bet-input,[data-bet]')];
const roomLobby=initRoomLobby(updateControls);
function selectedAmount() {
  return roomLobby.mode==='join'?roomLobby.selected?.amount:parseSol($('bet-input').value);
}
function updateControls() {
  const wallet=connectedDuelWallet(), amount=selectedAmount();
  const known=wallet && wallet===cachedWallet && cachedBalance!==null;
  for (const control of stakeControls) control.disabled=!wallet || starting;
  $('start-match').disabled=starting || roomLobby.mode==='home' || !known || !amount || amount>cachedBalance;
  $('connect-balance').disabled=connecting || starting;
  $('choose-avatar').disabled=starting;
  roomLobby.lock(starting);
  for (const button of $('ability-choices').children) button.disabled=starting;
  $('setup-wallet').textContent=wallet?'Devnet wallet · '+wallet.slice(0,4)+'…'+wallet.slice(-4):'Devnet wallet';
  $('setup-wallet').title=wallet || '';
  const joining=roomLobby.mode==='join';
  $('start-match').textContent=starting?'Confirm in your wallet…':joining && amount?'Join · '+formatSol(amount)+' SOL':joining?'Join a room':'Create a room';
  let note='Connect your wallet to take a seat.';
  if (wallet) {
    if (!known) note=reading?'Checking your Devnet SOL balance…':'Could not load your Devnet SOL balance. Select Refresh to try again.';
    else if (cachedBalance===0) note='Add test SOL to your Devnet wallet to play.';
    else if (joining && !amount) note='Choose an open room to see its stake.';
    else if (!amount) note='Enter a stake greater than zero in SOL, using up to nine decimal places.';
    else if (amount>cachedBalance) note='The stake exceeds your Devnet wallet balance.';
    else note='Both players confirm their stakes before the deal.';
  }
  $('setup-stake-note').textContent=note;
  for (const button of document.querySelectorAll('[data-bet]')) {
    button.setAttribute('aria-pressed', String(parseSol(button.dataset.bet) === amount));
  }
}
export function refreshWallet(force=false) {
  const provider=collectionWalletProvider(),address=connectedDuelWallet();
  if (provider?.on && watched!==provider) {
    watched=provider;
    for (const event of ['connect','accountChanged','disconnect']) provider.on(event,()=>queueMicrotask(()=>{
      refreshWallet(true);
      window.dispatchEvent(new CustomEvent('overdraw:duel-wallet',{detail:event}));
    }));
  }
  if (cachedWallet!==address) {cachedWallet=address;cachedBalance=null;lastRead=0;}
  const label=cachedBalance===null?'—':formatSol(cachedBalance);
  $('balance').textContent=label+' SOL';$('setup-balance').textContent=label;
  $('connect-balance').textContent=connecting?'Connecting…':address?'Refresh':'Connect';
  const w=displayState?.wager,funded=w && ['locked','settling'].includes(w.stage);
  $('bet-display').textContent=formatSol(funded?w.terms.amount:0)+' SOL';
  $('pot').textContent=formatSol(funded?2*w.terms.amount:0)+' SOL';
  if (address && !reading && (force || Date.now()-lastRead>20000)) {
    lastRead=Date.now();reading=true;
    walletBalance(address).then(balance=>{if(cachedWallet===address)cachedBalance=balance;})
      .catch(()=>{if(cachedWallet===address)cachedBalance=null;})
      .finally(()=>{reading=false;refreshWallet();});
  }
  updateControls();
}
export function displayWager(state) {const change=displayState?.wager?.stage!==state?.wager?.stage;displayState=state;refreshWallet(change);}
$('connect-balance').onclick=async()=>{
  if (connecting || starting) return;
  connecting=true; $('setup-error').textContent=''; refreshWallet();
  try {
    if (!connectedDuelWallet()) await connectVrfWallet();
    if (!connectedDuelWallet()) throw Error('Connect a Solana wallet that can sign messages and transactions.');
  } catch(error) { $('setup-error').textContent=error.message; }
  finally { connecting=false; refreshWallet(true); }
};
window.addEventListener('focus',()=>refreshWallet());
export function refund(ticket) {
  const wallet=readWallet();
  if (wallet.held && wallet.ticket===ticket) { cancel(wallet); delete wallet.ticket; save(wallet); }
}
export function refundInterrupted() {
  const wallet=readWallet();
  if (wallet.held && (!wallet.ticket?.startsWith('pvp:') || !localStorage.getItem('overdraw-pvp-search'))) refund(wallet.ticket);
}
export function payout(result, ticket) {
  const wallet=readWallet();
  if (wallet.settledTicket===ticket) return wallet.lastPayout;
  if (wallet.ticket!==ticket) throw new Error('The game points for this match are unavailable.');
  const paid=settle(wallet,result);
  delete wallet.ticket;
  wallet.settledTicket=ticket; wallet.lastPayout=paid; save(wallet);
  return paid;
}
export function reserveVerified(amount, ticket) {
  const wallet=readWallet();
  if (wallet.settledTicket===ticket || (wallet.ticket===ticket && wallet.held===amount)) return;
  if (!reserve(wallet,amount)) throw new Error('Could not reserve the game points for this match.');
  wallet.ticket=ticket; save(wallet);
}
function choices() {
  const buttons=Object.entries(abilities).map(([id,ability])=>{
    const button=document.createElement('button'), selected=id===chosen;
    button.className='ability-choice'+(selected?' chosen':'');
    button.setAttribute('aria-pressed',String(selected));
    button.title=ability.description;
    if (selected) button.setAttribute('aria-describedby','ability-description');
    button.style.setProperty('--ability-color',ability.color);
    button.innerHTML='<span aria-hidden="true">'+abilityArtwork(id,true)+'</span><b>'+ability.name+'</b>';
    button.onclick=()=>{ chosen=id; choices(); $('ability-choices').querySelector('[aria-pressed="true"]').focus({preventScroll:true}); };
    return button;
  });
  $('ability-choices').replaceChildren(...buttons);
  $('ability-description').textContent=abilities[chosen].description;
}
function updateSetup() {
  $('setup-error').textContent='';displayWager(null);
}
export function setupMatch(callback) {
  startCallback=callback; refreshWallet(); updateSetup(); choices();
  if (!parseSol($('bet-input').value)) $('bet-input').value='0.01';
  if (!$('setup-dialog').open) $('setup-dialog').showModal();
  roomLobby.open();updateControls();
}
function setBet(lamports) {
  if (!connectedDuelWallet() || starting) return;
  $('bet-input').value=formatSol(Math.max(1,lamports)); $('setup-error').textContent=''; updateControls();
}
$('bet-input').addEventListener('input',()=>{ $('setup-error').textContent=''; updateControls(); });
$('bet-minus').onclick=()=>setBet((parseSol($('bet-input').value) || 0)-1000000);
$('bet-plus').onclick=()=>setBet((parseSol($('bet-input').value) || 0)+1000000);
document.querySelectorAll('[data-bet]').forEach(button=>button.onclick=()=>setBet(parseSol(button.dataset.bet)));
$('start-match').onclick=async()=>{
  if (starting) return;
  const wallet=connectedDuelWallet(), amount=selectedAmount();
  if (!wallet || wallet!==cachedWallet || cachedBalance===null || !amount || amount>cachedBalance) {
    refreshWallet(); return;
  }
  const mode=roomLobby.mode, code=mode==='join'?roomLobby.selected?.code:undefined;
  starting=true; $('setup-error').textContent=''; updateControls();
  try { await startCallback(chosen,amount,wallet,mode,code); }
  catch (error) { $('setup-error').textContent=error.message; }
  finally { starting=false; refreshWallet(); }
};
