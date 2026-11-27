import {total} from './engine.js';
export const abilities={
 eye:{name:'Third Eye',label:'Third Eye',description:'See your opponent’s hand for the rest of the round.',symbol:'◉',color:'#bd9aee'},
 stake:{name:'Double Points',label:'Double Points',description:'The winner of this round earns 2 points. Both players keep the same SOL stake.',symbol:'×2',color:'#efac63'},
 rewind:{name:'Rewind',label:'Rewind',description:'Remove your last played card before you stand.',symbol:'↶',color:'#7bd4c9'},
 seal:{name:'Seal',label:'Seal',description:'Block your opponent’s swaps for the rest of the round. They can still play a card or stand.',symbol:'⊗',color:'#ee8da5'}
};
export function canUse(game,who,id){const side=game[who];return !game.done&&game.turn===who&&!side.stopped&&!side.usedAbility&&side.abilities.includes(id)&&(id!=='rewind'||side.table.length>0)&&(id!=='stake'||game.roundValue===1);}
export function useAbility(game,who,id){if(!canUse(game,who,id))return false;const side=game[who],other=game[who==='player'?'bot':'player'];side.abilities.splice(side.abilities.indexOf(id),1);side.usedAbility=true;if(id==='eye')side.reveal=true;if(id==='stake')game.roundValue=2;if(id==='rewind')side.table.pop();if(id==='seal')other.sealed=true;return true;}
export function chooseAbility(game,who){const side=game[who],other=game[who==='player'?'bot':'player'];const sum=total(side.table);if(canUse(game,who,'rewind')&&sum>=17&&other.stopped&&sum<total(other.table)&&!side.hand.some(c=>total([...side.table,c])<=21))return 'rewind';if(canUse(game,who,'stake')&&sum>=19&&(!other.stopped||sum>total(other.table)))return 'stake';if(canUse(game,who,'seal')&&total(other.table)>=10)return 'seal';if(canUse(game,who,'eye')&&!side.reveal)return 'eye';return null;}
