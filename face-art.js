// The face artwork uses the same 70 × 98 pixel grid as the paper card.
const WIDTH = 70;
const HEIGHT = 98;

const suitPixels = {
  '♥': [
    '.###...###.',
    '#####.#####',
    '###########',
    '###########',
    '.#########.',
    '..#######..',
    '...#####...',
    '....###....',
    '.....#.....',
  ],
  '♦': [
    '.....#.....',
    '....###....',
    '...#####...',
    '..#######..',
    '.#########.',
    '###########',
    '.#########.',
    '..#######..',
    '...#####...',
    '....###....',
    '.....#.....',
  ],
  '♣': [
    '....###....',
    '...#####...',
    '...#####...',
    '.##.###.##.',
    '#####.#####',
    '###########',
    '###########',
    '.###.#.###.',
    '.....#.....',
    '....###....',
    '...#####...',
  ],
  '♠': [
    '.....#.....',
    '....###....',
    '...#####...',
    '..#######..',
    '.#########.',
    '###########',
    '###########',
    '.###.#.###.',
    '.....#.....',
    '....###....',
    '...#####...',
  ],
};

const center = 35;
const left = 22;
const right = 48;
const top = 20;
const middle = 49;
const bottom = HEIGHT - top;
const pair = y => [[left, y], [right, y]];
const four = [...pair(top), ...pair(bottom)];
const six = [...four, ...pair(middle)];
const eight = [...four, ...pair(40), ...pair(58)];
const pips = {
  A: [[center, middle]],
  2: [[center, top], [center, bottom]],
  3: [[center, top], [center, middle], [center, bottom]],
  4: four,
  5: [...four, [center, middle]],
  6: six,
  7: [...six, [center, 35]],
  8: [...six, [center, 35], [center, 63]],
  9: [...eight, [center, middle]],
  10: [...eight, [center, 30], [center, 68]],
};

const colors = {
  paper: '#f6e8c5',
  border: '#c6a873',
  ink: '#22232a',
  vermilion: '#b83237',
};

function stamp(ctx, rows, x, y, palette, scale = 1) {
  rows.forEach((row, v) => {
    for (let u = 0; u < row.length; u++) {
      const color = palette[row[u]];
      if (!color) continue;
      ctx.fillStyle = color;
      ctx.fillRect(x + u * scale, y + v * scale, scale, scale);
    }
  });
}

function drawPips(ctx, rank, suit) {
  const mask = suitPixels[suit];
  const palette = { '#': suit === '♥' || suit === '♦' ? colors.vermilion : colors.ink };
  const scale = rank === 'A' ? 3 : 1;
  const inverted = [...mask].reverse().map(row => [...row].reverse().join(''));
  for (const [x, y] of pips[rank]) {
    const rows = y > middle ? inverted : mask;
    stamp(ctx, rows, x - Math.floor(mask[0].length * scale / 2),
      y - Math.floor(mask.length * scale / 2), palette, scale);
  }
}

// Each court wears a different headdress and carries a traditional attribute.
// K=ink, G=gold, Y=light gold, R=scarlet, B=blue, I=ivory, F=skin, S=shadow.
const courtInk = {
  K: '#29252c', G: '#cc8f37', Y: '#f5cc75', R: '#a43035',
  B: '#305276', I: '#f8e8be', F: '#eab586', S: '#ad704e', W: '#879a9d',
};

const robe = [
  '..............KKKKKK...........',
  '..........KKKKBIIIGGKK.........',
  '.......KKKBBBYKIGGRRYGKK.......',
  '.....KKBBBBBYYKGRRRYBBBYKK.....',
  '...KKBBYBBBYKKIRRRYBBYBBYYKK...',
  '.KKBBBYGYBYKKIRRRYBBYGYBBYYKK..',
  'KBBBBBYIYYKKIRRRYBBBYIYBBBYRYKK',
  'KBBBYYGYYKKIRRRYBBBYYGYYBYRRIYK',
  'KBBYBBBBKKIRRRYBBBYBBBBBYRRIYBK',
  'KBYYBBYKKIRRRYBBBYYBBYBYRRIYBBK',
  'KYYBBYKKIRRRYBBBYYBBYGYRRIYBBBK',
  'KYBBYKKIRRRYBBBYYBBBYIRRIYBBBBK',
];

const hair = [
  '.....KKKKKKKK.....',
  '...KKGGGGGGGGKK...',
  '..KGGYYGGGGFFFK...',
  '.KGGYGGGKFFFFFK...',
  '.KGYGGGKFFFKKKK...',
  'KGGYGGKFFFFFKIFK..',
  'KGGGGGKFFFFFKFFK..',
  'KGYGGKFFFFSFFFSFK.',
  'KGYGGKFFFFSFFSSSK.',
  'KGGGGGKSFFFFSFK...',
  '.KGGGKKSFFFFFK....',
  '.KGGK..KSSFFFK....',
  '..KK..KSSSSSK.....',
  '.....KFFFFFK......',
];

const headwear = {
  K: [
    '.KK...K...K...KK.',
    '.KYK.KYK.KYK.KYK.',
    '.KYYKYYYKYYYKYYK.',
    '..KGGGGGGGGGGGK..',
    '..KYYRYYBYYRYYK..',
    '...KKKKKKKKKKK...',
  ],
  Q: [
    '.......K.......',
    '......KYK......',
    '.K...KYYYK...K.',
    '.KYKKGYRYGKKYK.',
    '..KYYGYBYGYYK..',
    '...KGGGGGGGK...',
    '...KKKKKKKKK...',
  ],
  J: [
    '...........KKKKKK.',
    '.........KKIIIGK..',
    '.......KKBBIWGK...',
    '.....KKBBBGIK.....',
    '...KKBBBBGIK......',
    '..KBBRBBGIK.......',
    '.KRRRRRRRRKKKK....',
    '..KKKKKKKKKKK.....',
  ],
};

const whiskers = [
  'K....KKSSSK..',
  'KK..KGGKKGKK.',
  '.KGGGGGGGIK..',
  '..KGYGYGYK...',
  '...KGGGGK....',
  '....KGGK.....',
];

const sleeve = [
  '.KKKKK..........',
  'KYYIIGKK........',
  'KBBBYGIIK.......',
  '.KBBBYGIIK......',
  '..KBBBYGIIKK....',
  '...KBBBYGIIRKK..',
  '....KBBBYGIRRKK.',
  '.....KBBBYGIRRYK',
  '......KBBBYGIRRK',
];

const tinySuits = {
  '♥': ['.##.##.', '#######', '#######', '.#####.', '..###..', '...#...'],
  '♦': ['...#...', '..###..', '.#####.', '#######', '.#####.', '..###..', '...#...'],
  '♣': ['..###..', '..###..', '##.#.##', '#######', '.#####.', '...#...', '..###..'],
  '♠': ['...#...', '..###..', '.#####.', '#######', '.#####.', '...#...', '..###..'],
};

const implementsArt = {
  K: [
    '...K...',
    '..KIK..',
    '..KWK..',
    '..KWK..',
    '..KWK..',
    '..KWK..',
    '..KWK..',
    '..KWK..',
    '..KWK..',
    'KKKIKKK',
    'KYYGYYK',
    '..KGK..',
    '..KGK..',
    '..KGK..',
    '..KYK..',
  ],
  Q: [
    '..RR.RR..',
    '.RYYRYYR.',
    '.RYGGGYR.',
    '..RYGYR..',
    '.RRRYRRR.',
    '..RRGRR..',
    '....G....',
    '..BBG....',
    '...BG.BB.',
    '....GBB..',
    '....G....',
    '....G....',
  ],
  J: [
    '...K....',
    '..KIK...',
    '.KIIWK..',
    'KKIWKK..',
    '..KWK...',
    '..KGK...',
    '..KGK...',
    '..KGK...',
    '..KGK...',
    '..KGK...',
    '..KGK...',
    '..KGK...',
    '..KGK...',
    '..KGK...',
  ],
};

function halfPortrait(ctx, rank, mirror) {
  ctx.save();
  if (mirror) {
    ctx.translate(WIDTH, HEIGHT);
    ctx.rotate(Math.PI);
  }
  // Crop the double-ended robes at the exact middle of the engraved frame.
  ctx.beginPath();
  ctx.rect(14, 14, 42, 35);
  ctx.clip();
  const palette = rank === 'J' ? { ...courtInk, G: '#a77843' } : courtInk;
  const silk = rank === 'Q' ? { ...palette, B: '#ad393c', R: '#345e7b' } : palette;
  stamp(ctx, robe, 20, 37, silk);
  stamp(ctx, sleeve, 17, rank === 'Q' ? 38 : 35, silk);
  stamp(ctx, hair, 26, 23, palette);
  if (rank === 'K') stamp(ctx, whiskers, 31, 31, palette);
  if (rank === 'Q') {
    stamp(ctx, ['..KGK.', '.KYYK.', '.KYGK.', '..KK..'], 27, 33, palette);
    stamp(ctx, ['.KRRK.', '..KK..'], 39, 32, palette);
  }
  stamp(ctx, headwear[rank], 27, rank === 'J' ? 17 : 19, palette);
  stamp(ctx, implementsArt[rank], 17, rank === 'Q' ? 25 : 18, palette);
  // The hand wraps around the hilt or stem.
  stamp(ctx, ['.KKK..', 'KFFFKS', 'KSFFFK', '.KKKK.'], 18,
    rank === 'Q' ? 35 : 32, palette);
  ctx.restore();
}

function drawCourt(ctx, rank, suit) {
  ctx.fillStyle = colors.ink;
  ctx.fillRect(13, 13, 44, 72);
  ctx.fillStyle = courtInk.Y;
  ctx.fillRect(14, 14, 42, 70);
  ctx.fillStyle = '#ebd7a7';
  ctx.fillRect(15, 15, 40, 68);
  halfPortrait(ctx, rank, false);
  halfPortrait(ctx, rank, true);
  // A small printed suit beside each head identifies the face at a glance.
  const color = suit === '♥' || suit === '♦' ? colors.vermilion : colors.ink;
  for (const mirrored of [false, true]) {
    ctx.save();
    if (mirrored) {
      ctx.translate(WIDTH, HEIGHT);
      ctx.rotate(Math.PI);
    }
    ctx.translate(45, 16);
    stamp(ctx, tinySuits[suit], 0, 0, { '#': color });
    ctx.restore();
  }
}

export function drawCard(card) {
  const canvas = document.createElement('canvas');
  canvas.width = WIDTH;
  canvas.height = HEIGHT;
  canvas.className = 'card-art';
  canvas.setAttribute('aria-hidden', 'true');
  canvas.style.imageRendering = 'pixelated';
  const ctx = canvas.getContext('2d');
  paintCardFace(ctx, card);
  return canvas;
}

export const CARD_ART_WIDTH = WIDTH;
export const CARD_ART_HEIGHT = HEIGHT;

export function paintCardFace(ctx, card) {
  ctx.imageSmoothingEnabled = false;
  ctx.fillStyle = colors.paper;
  ctx.fillRect(0, 0, WIDTH, HEIGHT);
  ctx.fillStyle = colors.border;
  ctx.fillRect(1, 2, 1, HEIGHT - 4);
  ctx.fillRect(WIDTH - 2, 2, 1, HEIGHT - 4);
  ctx.fillRect(2, 1, WIDTH - 4, 1);
  ctx.fillRect(2, HEIGHT - 2, WIDTH - 4, 1);
  const rank = String(card.rank);
  if (pips[rank]) drawPips(ctx, rank, card.suit);
  else if (headwear[rank]) drawCourt(ctx, rank, card.suit);
}
