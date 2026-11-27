import {paintAvatar} from './avatars.js';
import {roomCode} from './multiplayer-message.js';
import {formatSol} from './wager.js';

export function initRoomLobby(onChange) {
  const $=id=>document.getElementById(id);
  const input=$('room-code-input'), list=$('room-list'), status=$('room-list-status');
  const invite=new URL(location.href).searchParams.get('room');
  let mode='home', selected=null, locked=false, request=0;
  let rows=[], displayed='', timer, firstOpen=true, pending=0;
  function select(code) {
    selected=rows.find(row=>row.code===code) ?? null;
    for (const button of list.children) button.setAttribute('aria-pressed',String(button.dataset.code===selected?.code));
    onChange();
  }
  function draw(next, preferred) {
    const signature=JSON.stringify(next);
    if (signature!==displayed) {
      const focused=list.contains(document.activeElement)?document.activeElement.dataset.code:null;
      const buttons=next.map(room=>{
        const button=document.createElement('button'), avatar=document.createElement('img');
        const code=document.createElement('strong'), stake=document.createElement('span');
        button.type='button'; button.className='room-entry'; button.dataset.code=room.code;
        avatar.width=32;avatar.height=32;avatar.alt='';paintAvatar(avatar,room.avatar);
        code.textContent=room.code;stake.textContent=formatSol(room.amount)+' SOL';
        button.append(avatar,code,stake);button.onclick=()=>{if(!locked) select(room.code);};
        return button;
      });
      list.replaceChildren(...buttons);
      if (focused) buttons.find(b=>b.dataset.code===focused)?.focus({preventScroll:true});
      displayed=signature;
    }
    rows=next;
    select(preferred);
  }
  async function refresh() {
    if (locked || mode!=='join' || !$('setup-dialog').open) return;
    const generation=++request, value=input.value.trim(), code=roomCode(value);
    if (value && !code) {
      draw([],null);status.textContent='Enter all six characters of the room code.';return;
    }
    pending=generation;
    try {
      const response=await fetch('/api/matches/rooms'+(code?'?code='+code:''),{cache:'no-store',signal:AbortSignal.timeout(8000)});
      if (!response.ok) throw Error();
      const {rooms}=await response.json();
      if (generation!==request || locked || mode!=='join') return;
      const prior=selected?.code;
      draw(rooms,code || prior);
      status.textContent=rooms.length?(prior && !selected?'That room has closed. Choose another one.':''):
        code?'That room is full or has closed.':'No open rooms yet. Create one and invite another player.';
    } catch {
      if (generation!==request || locked || mode!=='join') return;
      draw([],null);status.textContent='Could not load rooms. Select Refresh to try again.';
    } finally {if(pending===generation) pending=0;}
  }
  function showPage(next) {
    const previous = mode;
    mode = next;
    request++;
    pending = 0;
    clearInterval(timer);
    const home = mode === 'home';
    const joining = mode === 'join';
    const dialog = $('setup-dialog');
    dialog.dataset.page = mode;
    dialog.setAttribute('aria-labelledby', home ? 'home-title' : 'setup-title');
    $('home-panel').hidden = !home;
    $('room-panel').hidden = home;
    $('create-panel').hidden = mode !== 'create';
    $('join-panel').hidden = !joining;
    $('setup-error').textContent = '';
    $('setup-title').textContent = joining ? 'Join a room' : 'Create a room';
    dialog.scrollTop = 0;
    if (joining) {
      draw([], null);
      status.textContent = 'Loading rooms…';
      void refresh();
      timer = setInterval(() => { if (!document.hidden && !pending) void refresh(); }, 5000);
    }
    onChange();
    const target = home ? $(previous === 'join' ? 'mode-join' : 'mode-create') : $('setup-title');
    target.focus({preventScroll: true});
  }
  function home() {
    if (locked) return;
    const url = new URL(location.href);
    if (url.searchParams.has('room')) {
      url.searchParams.delete('room');
      history.replaceState(history.state, '', url);
    }
    showPage('home');
  }
  $('mode-create').onclick = () => showPage('create');
  $('mode-join').onclick = () => showPage('join');
  $('room-back').onclick = home;
  $('setup-dialog').addEventListener('cancel', event => {
    event.preventDefault();
    if (mode !== 'home') home();
  });
  $('refresh-rooms').onclick=()=>void refresh();
  input.oninput=()=>{
    request++;draw([],null);status.textContent='Loading rooms…';void refresh();
  };
  input.addEventListener('keydown',event=>{if(event.key==='Enter') {event.preventDefault();void refresh();}});
  window.addEventListener('focus',refresh);
  $('setup-dialog').addEventListener('close',()=>{clearInterval(timer);request++;});
  return {
    get mode(){return mode;}, get selected(){return selected;},
    open(){
      const followInvite = firstOpen && invite !== null;
      if (followInvite) input.value = invite;
      firstOpen = false;
      showPage(followInvite ? 'join' : 'home');
    },
    lock(value){
      if (value===locked) return;
      locked=value;request++;
      for (const el of [$('mode-create'),$('mode-join'),$('room-back'),input,$('refresh-rooms'),...list.children]) el.disabled=value;
      if (!value) void refresh();
    }
  };
}
