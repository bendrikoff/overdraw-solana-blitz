// Original low-resolution procedural flow and playing-card sprites.
const shapes={'♥':['0110110','1111111','1111111','0111110','0011100','0001000'],'♦':['0001000','0011100','0111110','1111111','0111110','0011100','0001000'],'♠':['0001000','0011100','0111110','1111111','1111111','0101010','0001000','0011100'],'♣':['0011100','0011100','0001000','1111111','1111111','0101010','0001000','0011100']};
function suit(ctx,s,x,y,scale,color){ctx.fillStyle=color;shapes[s].forEach((row,j)=>[...row].forEach((v,i)=>{if(v==='1')ctx.fillRect(x+i*scale,y+j*scale,scale,scale);}));}
export function drawCard(card){const canvas=document.createElement('canvas');canvas.width=70;canvas.height=98;canvas.setAttribute('aria-hidden','true');const c=canvas.getContext('2d'),color=['♥','♦'].includes(card.suit)?'#e44e46':'#273c50';c.imageSmoothingEnabled=false;
if(['J','Q','K'].includes(card.rank)){c.fillStyle='#2d4b79';c.fillRect(15,20,40,58);c.fillStyle='#e9b84c';c.fillRect(18,23,34,52);c.fillStyle='#d6564d';c.fillRect(20,43,30,14);c.fillStyle='#385c9b';for(let i=0;i<4;i++){c.fillRect(20+i*8,28,4,9);c.fillRect(20+i*8,61,4,9);}for(const y of [34,56]){c.fillStyle='#f6e9ba';c.fillRect(27,y,16,10);c.fillStyle='#293f51';c.fillRect(29,y+3,3,3);c.fillRect(38,y+3,3,3);}c.fillStyle='#f9df77';c.fillRect(27,24,16,7);c.fillRect(25,23,3,4);c.fillRect(34,21,3,5);c.fillRect(42,23,3,4);suit(c,card.suit,28,43,2,color);
}else{const n=card.rank==='A'?1:Number(card.rank);if(n===1)suit(c,card.suit,21,31,4,color);else{const layouts={2:[[31,23],[31,64]],3:[[31,20],[31,44],[31,68]],4:[[20,24],[43,24],[20,64],[43,64]],5:[[20,24],[43,24],[31,44],[20,64],[43,64]],6:[[20,22],[43,22],[20,44],[43,44],[20,66],[43,66]],7:[[20,20],[43,20],[31,32],[20,44],[43,44],[20,68],[43,68]],8:[[20,20],[43,20],[31,32],[20,44],[43,44],[31,56],[20,68],[43,68]],9:[[20,19],[43,19],[20,35],[43,35],[31,44],[20,53],[43,53],[20,69],[43,69]],10:[[20,19],[43,19],[31,27],[20,35],[43,35],[20,53],[43,53],[31,61],[20,69],[43,69]]};for(const [x,y] of layouts[n])suit(c,card.suit,x-3,y,1,color);}}return canvas;}
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
export function backgroundKick(type) {
  if (reducedMotion.matches) return;
  const arena = document.querySelector('.arena');
  if (!arena) return;
  const color = type === 'win' ? '#ebbf7759' : type === 'lose' ? '#e3846f48' : '#b4d0a947';
  arena.animate([{boxShadow: 'inset 0 0 28px ' + color}, {boxShadow: 'inset 0 0 0 transparent'}], {duration: 450, easing: 'ease-out'});
}
