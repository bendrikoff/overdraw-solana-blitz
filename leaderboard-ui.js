import {explorerUrl} from './blitz-client.js';
import {COIN,formatSol} from './wager.js';

const format=new Intl.NumberFormat('en-US');
const descriptions={
  byWins:'The 10 players who have won the most duels.',
  byWinnings:'The 10 players who have won the most Devnet SOL from opponents’ stakes.'
};

export function initLeaderboard() {
  const dialog=document.getElementById('leaderboard-dialog');
  const table=document.getElementById('leaderboard-table');
  const status=document.getElementById('leaderboard-status');
  const retry=document.getElementById('leaderboard-retry');
  const description=document.getElementById('leaderboard-description');
  const buttons=[...dialog.querySelectorAll('[data-ranking]')];
  let metric='byWins', data, controller, refreshTimer;

  function render() {
    for (const button of buttons) button.setAttribute('aria-pressed',String(button.dataset.ranking===metric));
    for (const heading of table.querySelectorAll('[data-metric]')) {
      if (heading.dataset.metric===metric) heading.setAttribute('aria-sort','descending');
      else heading.removeAttribute('aria-sort');
    }
    description.textContent=descriptions[metric];
    if (!data) return;
    const rows=data[metric];
    const body=table.tBodies[0];
    const fragment=document.createDocumentFragment();
    for (const player of rows) {
      const row=document.createElement('tr');
      row.insertCell().textContent=player.rank;
      const link=document.createElement('a');
      link.textContent=player.wallet.slice(0,5)+'…'+player.wallet.slice(-5);
      link.href=explorerUrl(player.wallet);
      link.title=player.wallet;
      link.setAttribute('aria-label','View wallet '+player.wallet+' on Solana Explorer');
      link.target='_blank'; link.rel='noopener noreferrer';
      row.insertCell().append(link);
      row.insertCell().textContent=format.format(player.wins);
      row.insertCell().textContent=formatSol(player.winnings);
      fragment.append(row);
    }
    body.replaceChildren(fragment);
    table.hidden=rows.length===0;
    status.textContent=rows.length?'':'The first duel winner will appear here.';
  }
  async function load() {
    controller?.abort();
    const current=new AbortController();
    controller=current;
    const timeout=setTimeout(()=>current.abort(),12000);
    retry.hidden=true;
    status.textContent=data?'':'Loading results…';
    try {
      const response=await fetch('/api/matches/leaderboard?currency='+COIN,{cache:'no-store',signal:current.signal});
      if (!response.ok) throw new Error('Leaderboard unavailable');
      const next=await response.json();
      if (controller!==current) return;
      data=next; render();
    } catch {
      if (controller!==current) return;
      status.textContent=data?'Could not refresh the leaderboard.':'Could not load the leaderboard.';
      retry.hidden=false;
    } finally {
      clearTimeout(timeout);
    }
  }
  function open() {
    if (!dialog.open) {
      dialog.showModal();
      refreshTimer=setInterval(()=>{if (!document.hidden) void load();},30000);
    }
    void load();
  }
  for (const button of document.querySelectorAll('[data-open-leaderboard]')) button.addEventListener('click',open);
  for (const button of buttons) button.addEventListener('click',()=>{metric=button.dataset.ranking; render();});
  retry.addEventListener('click',load);
  dialog.addEventListener('close',()=>{
    clearInterval(refreshTimer);
    controller?.abort(); controller=null;
    if (location.hash==='#leaderboard') history.replaceState(history.state,'',location.pathname+location.search);
  });
  window.addEventListener('focus',()=>{if (dialog.open) void load();});
  window.addEventListener('hashchange',()=>{if (location.hash==='#leaderboard') open();});
  if (location.hash==='#leaderboard') open();
}
