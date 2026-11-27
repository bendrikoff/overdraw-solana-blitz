import { CARD_ART_HEIGHT, CARD_ART_WIDTH, paintCardFace } from './face-art.js';
import { FACE_FOIL_VERSION, renderFaceFoilSvg } from './pattern-art.js';

export const COLLECTIBLE_FACE_VERSION = 1;
export { FACE_FOIL_VERSION };

const ranks = {
  A: ['01110','10001','10001','11111','10001','10001','10001'],
  2: ['01110','10001','00001','00010','00100','01000','11111'],
  3: ['11110','00001','00001','01110','00001','00001','11110'],
  4: ['00010','00110','01010','10010','11111','00010','00010'],
  5: ['11111','10000','10000','11110','00001','00001','11110'],
  6: ['01110','10000','10000','11110','10001','10001','01110'],
  7: ['11111','00001','00010','00010','00100','00100','01000'],
  8: ['01110','10001','10001','01110','10001','10001','01110'],
  9: ['01110','10001','10001','01111','00001','00001','01110'],
  10: ['010001110','110010001','010010001','010010001','010010001','010010001','111001110'],
  J: ['00111','00010','00010','00010','00010','10010','01100'],
  Q: ['01110','10001','10001','10001','10101','10010','01101'],
  K: ['10001','10010','10100','11000','10100','10010','10001']
};
const suits = {
  '♠': ['00100','01110','11111','11111','00100','01110'],
  '♥': ['01010','11111','11111','01110','00100'],
  '♦': ['00100','01110','11111','01110','00100'],
  '♣': ['01110','01110','10101','11111','00100','01110']
};

function pixels(rows) {
  let path = '';
  rows.forEach((row, y) => {
    for (let x = 0; x < row.length; x++) {
      if (row[x] === '1') path += `M${x} ${y}h1v1h-1z`;
    }
  });
  return path;
}

function artLayer(card, prefix) {
  // The game's artwork uses filled rectangles, affine transforms and rectangular clips.
  // Adjacent rectangles with the same paint state fit in one SVG path.
  const groups = [], defs = [], stack = [];
  let state = { fill: '#000', transform: '', clips: [] }, clipRects = [];
  function rectPath(x, y, w, h) {
    return `M${Math.min(x, x+w)} ${Math.min(y, y+h)}h${Math.abs(w)}v${Math.abs(h)}h-${Math.abs(w)}z`;
  }
  const context = {
    set fillStyle(value) { state.fill = value; },
    get fillStyle() { return state.fill; },
    save() { stack.push({ ...state, clips: state.clips.slice() }); },
    restore() { if (stack.length) state = stack.pop(); },
    translate(x, y) { state.transform += ` translate(${x} ${y})`; },
    rotate(radians) { state.transform += ` rotate(${Number((radians * 180 / Math.PI).toFixed(6))})`; },
    beginPath() { clipRects = []; },
    rect(x, y, w, h) {
      clipRects.push(`<path transform="${state.transform.trim()}" d="${rectPath(x, y, w, h)}"/>`);
    },
    clip() {
      const id = prefix + '-clip-' + defs.length;
      defs.push(`<clipPath id="${id}" clipPathUnits="userSpaceOnUse">${clipRects.join('')}</clipPath>`);
      state.clips = [...state.clips, id];
    },
    fillRect(x, y, w, h) {
      if (!w || !h) return;
      let group = groups[groups.length - 1];
      if (!group || group.fill !== state.fill || group.transform !== state.transform ||
          group.clips.join() !== state.clips.join()) {
        group = { ...state, clips: state.clips.slice(), paths: [] };
        groups.push(group);
      }
      group.paths.push(rectPath(x, y, w, h));
    }
  };
  paintCardFace(context, card);
  const paths = groups.map(({ fill, transform, clips, paths }) => {
    let shape = `<path fill="${fill}" transform="${transform.trim()}" d="${paths.join('')}"/>`;
    for (const clip of clips) shape = `<g clip-path="url(#${clip})">${shape}</g>`;
    return shape;
  });
  return `<svg width="144" height="200" viewBox="0 0 ${CARD_ART_WIDTH} ${CARD_ART_HEIGHT}" preserveAspectRatio="none" shape-rendering="crispEdges"><defs>${defs.join('')}</defs>${paths.join('')}</svg>`;
}

export function renderCollectibleFaceSvg(instance) {
  const { rank, suit, seed } = instance;
  if (!Object.hasOwn(ranks, rank) || !Object.hasOwn(suits, suit) || !/^[0-9a-f]{64}$/.test(seed)) {
    throw new Error('Invalid collectible card identity.');
  }
  const key = 'od-face-' + seed.slice(0, 16);
  const ink = suit === '♥' || suit === '♦' ? '#a92f39' : '#172835';
  const index = `<g fill="${ink}" shape-rendering="crispEdges"><path d="${pixels(ranks[rank])}" transform="translate(7 7) scale(2)"/><path d="${pixels(suits[suit])}" transform="translate(7 23) scale(1.8)"/></g>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="144" height="200" viewBox="0 0 144 200" role="img" aria-label="${rank}${suit}"><title>${rank}${suit}</title>${artLayer(instance, key)}<g style="mix-blend-mode:multiply">${renderFaceFoilSvg(instance)}</g>${index}<g transform="rotate(180 72 100)">${index}</g></svg>`;
}
