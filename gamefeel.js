import { backgroundKick } from './visuals.js';
const reduced=matchMedia('(prefers-reduced-motion: reduce)');
let previousTurn,previousRound;
function burst(target,color,count=12){
  if(reduced.matches||!target)return;
  const box=target.getBoundingClientRect();
  for(let i=0;i<count;i++){
    const p=document.createElement('i');p.className='spark';
    const angle=Math.PI*2*i/count,range=35+Math.random()*60;
    Object.assign(p.style,{left:`${box.left+box.width/2}px`,top:`${box.top+box.height/2}px`,background:color});
    document.body.append(p);
    p.animate([{translate:'0px 0px',opacity:1,rotate:'0deg'},{translate:`${Math.cos(angle)*range}px ${Math.sin(angle)*range}px`,opacity:0,rotate:'130deg',scale:'.2'}],{duration:600+Math.random()*250,easing:'cubic-bezier(.1,.7,.3,1)'}).finished.then(()=>p.remove(),()=>p.remove());
  }
}
export function updateFeel(game){
  document.body.dataset.turn=game.turn||'finished';
  document.body.dataset.phase=game.done?'finished':'playing';
  const round=document.querySelector('#round');
  if(previousRound!==game.round){
    previousRound=game.round;
    if(!reduced.matches) round.animate([{scale:'.75',rotate:'-5deg',opacity:0},{scale:'1.12',rotate:'2deg',opacity:1,offset:.7},{scale:'1',rotate:'0deg'}],{duration:650});
    backgroundKick('deal');
  }
  if(previousTurn!==game.turn){
    previousTurn=game.turn;
    const seat=document.querySelector(game.turn==='bot'?'.bot-seat .seat-title':'.player-seat .seat-title');
    if(!reduced.matches&&game.turn)seat.animate([{translate:'0px 5px',opacity:.55},{translate:'0px 0px',opacity:1}],{duration:300});
  }
}
export function actionFeel(who,action){
  backgroundKick(action==='play'?'play':'swap');
  if(reduced.matches)return;
  const deck=document.querySelector('.deck');
  if(action!=='stand')deck.animate([{rotate:'4deg',scale:'1'},{rotate:'-10deg',scale:'.9',offset:.4},{rotate:'4deg',scale:'1'}],{duration:380});
  if(action==='play')burst(document.querySelector(`#${who}-total`),who==='player'?'#7bd6ff':'#ff9a80',8);
  if(action==='stand')document.querySelector(`#${who}-total`).animate([{rotate:'0deg'},{rotate:'-4deg'},{rotate:'3deg'},{rotate:'0deg'}],{duration:350});
}
export function resultFeel(winner,bust){
  if (winner!=='draw') backgroundKick(winner==='player'?'win':'lose');
  if(reduced.matches)return;
  if (bust) {
    const score = document.querySelector('#player-total');
    score.animate([{translate:'0px'}, {translate:'-7px'}, {translate:'6px'}, {translate:'-4px'}, {translate:'0px'}], {duration:350});
  }
}
export function abilityFeel(who,id){
  backgroundKick(id==='stake'?'win':id==='seal'?'lose':'swap');
  if(reduced.matches)return;
  const color={eye:'#c69eff',stake:'#ffd173',rewind:'#83e9ce',seal:'#fb8fab'}[id];
  burst(document.querySelector(who==='player'?'#player-abilities':'#bot-abilities'),color,20);
  const field=document.querySelector('.table');
  const flash=document.createElement('div');flash.className='ability-flash';flash.style.setProperty('--flash',color);field.append(flash);
  flash.animate([{opacity:0,scale:'.6'},{opacity:.45,scale:'1',offset:.3},{opacity:0,scale:'1.15'}],{duration:750}).finished.then(()=>flash.remove(),()=>flash.remove());
  document.querySelector('#ability-toast').animate([
    {opacity:0, scale:'.95'}, {opacity:1, scale:'1'}
  ], {duration:220, easing:'cubic-bezier(.2,.75,.25,1)'});
}
