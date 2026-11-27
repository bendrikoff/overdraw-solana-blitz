// Each cell is one pixel of the arcade emblem. The heart's two pieces move independently.
const trophy = [
  '    oooooooooooo',
  '    owwlllllllmo',
  ' oooommlwwlllmooooo',
  'olllollllllllmoomlmo',
  'oloomllwlllmmsmooolo',
  ' omomllwllmmsmmo omo',
  '  omomlllllmssmoomo',
  '   oooolllmmsoooo',
  '      ollmmso',
  '       olmso',
  '        omo',
  '        olo',
  '       olmoo',
  '      ollmmso',
  '    oooooooooooo',
  '    olwlllllmmso',
  '   oommsssssmmsoo',
  '   oooooooooooooo',
];
const heart = [
  '', '   oooo     oooo', '  olmmmo   ommmso', ' olwwlmmo ommlmmso',
  ' olwlllmmomlllmmso', 'olwlllmmmmlllmmmmsso', 'ollllmmmmmmmmmmmmsso',
  'olllmmmmmmmmmmmmmsso', ' ollmmmmmmmmmmmmsso', '  ommmmmmmmmmmmso',
  '   ommmmmmmmmmso', '    ommmmmmmmso', '     ommmmmmsso', '      ommmmso',
  '       ommso', '        oso', '         o',
];
const heartSeam = [10,10,10,10,10,11,10,9,10,11,10,9,10,10,9,10,10];
const tie = [
  '', '', '', '', '    oooooooooooo', '    olwlllllmmso', '    ommmmmmmmso',
  '    oooooooooooo', '', '', '    oooooooooooo', '    olwlllllmmso',
  '    ommmmmmmmso', '    oooooooooooo',
];
const symbols = {
  player: {rows:trophy, colors:{o:'#54331e', s:'#a25b29', m:'#e59d38', l:'#ffcf64', w:'#fff2b3'}},
  bot: {rows:heart, colors:{o:'#541f34', s:'#9f3754', m:'#df5269', l:'#fa8992', w:'#ffe0cf'}},
  draw: {rows:tie, colors:{o:'#2e4943', s:'#5e8576', m:'#94b6a2', l:'#c9d6b6', w:'#f6eacd'}},
};

function drawSymbol(winner, part) {
  const canvas = document.createElement('canvas');
  canvas.width = 20;
  canvas.height = 18;
  canvas.className = 'outcome-icon ' + part;
  const ctx = canvas.getContext('2d');
  if (!ctx) return canvas;
  const {rows, colors} = symbols[winner];
  rows.forEach((row, y) => {
    Array.from(row).forEach((pixel, x) => {
      if (!colors[pixel]) return;
      if (winner === 'bot' && (part === 'left') !== (x < heartSeam[y])) return;
      ctx.fillStyle = colors[pixel];
      ctx.fillRect(x, y, 1, 1);
    });
  });
  return canvas;
}

export function renderOutcomeArt(slot, winner, id, final) {
  slot.classList.toggle('duel-final', final);
  if (slot.dataset.resultId === id && slot.dataset.outcome === winner) return;
  slot.dataset.resultId = id;
  slot.dataset.outcome = winner;
  const parts = winner === 'bot' ? ['left', 'right'] : ['whole'];
  const layers = parts.map(part => drawSymbol(winner, part));
  if (winner !== 'draw') {
    for (let i = 0; i < 6; i++) {
      const mote = document.createElement('i');
      mote.className = 'outcome-mote';
      layers.push(mote);
    }
  }
  slot.replaceChildren(...layers);
}
