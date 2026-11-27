// Version 1 is also the artwork format for collection exports. Keep this renderer deterministic.
export const PATTERN_VERSION = 1;

const families = {
  classic:  [345, 24,  'spade'],
  aurora:   [168, 276, 'star'],
  sunburst: [32,  51,  'sun'],
  obsidian: [247, 42,  'gem'],
  tide:     [199, 165, 'wave'],
  ember:    [9,   33,  'flame'],
};

const emblems = {
  spade: '<path d="M0-14c-3 6-14 11-14 18 0 7 9 9 13 2l-4 10h10L1 6c4 7 13 5 13-2C14-3 3-8 0-14Z"/>',
  star: '<path d="m0-17 4.1 11.7 9.7-5.6-5.7 9.1L18 1 6.6 4.1 9.8 13l-8.1-5.5L0 18l-3.4-11.1-9.1 5.6 5.6-10-10-2.6 11.8-3.2-4.3-8 7.4 4.5Z"/>',
  sun: '<path d="m0-18 3.6 9.6 6.8-5-1.3 8.2 8-1.2-5.8 6.7 6.7 3.1-9.4 2.2 2.2 8.1-7.5-4.9L0 18l-3.3-9.2-7.5 4.9 2.2-8.1-9.4-2.2 6.7-3.1-5.8-6.7 8 1.2-1.3-8.2 6.8 5Z"/><circle r="6.8" fill="none" stroke="var(--inscription)" stroke-width="1.4"/>',
  gem: '<path d="M-16-3-8-13h16l8 10L0 16Z"/><path d="M-15-3h30M-7-12l-2 9L0 15 8-3l-2-9M-8-3l8-9 8 9" fill="none" stroke="var(--inscription)" stroke-width="1.3"/>',
  wave: '<path d="M-17 9c4-2 5-12 9-18 4-6 11-9 17-5 3 2 5 5 5 8-4-4-7-3-9 0-2 5 2 9 7 8 2 0 4-1 6-2-2 8-9 13-16 11-6-2-9-5-14 0l-5 3Z"/><path d="M-8 4c3-10 8-16 15-16" fill="none" stroke="var(--inscription)" stroke-width="1.1"/>',
  flame: '<path d="M-12 7c-3-7 2-13 4-17l3 7c5-7 8-12 6-18C11-14 11-6 8 1l6-6c2 10-3 19-13 20-6 1-10-2-13-8Z"/><path d="M-2 11c-4-4-2-7 1-11l1 3 4-7c0 7 3 10-1 14z" fill="var(--inscription)"/>',
};

// 0..256 samples for one quarter turn. All sampled geometry uses integer arithmetic.
const quarter = [0, 25, 50, 74, 98, 121, 142, 162, 181, 198, 213, 226, 237, 245, 251, 255, 256];
function sine(angle) {
  const n = (angle % 64 + 64) % 64;
  const half = n % 32;
  return (n < 32 ? 1 : -1) * quarter[half <= 16 ? half : 32 - half];
}
function mix(text) {
  // Four distinct 32-bit accumulators consume the complete ID, including its trailing bytes.
  const h = [0x811c9dc5, 0x9e3779b9, 0x243f6a88, 0xb7e15162];
  for (let i = 0; i < text.length; i++) {
    const k = i & 3;
    h[k] = Math.imul(h[k] ^ text.charCodeAt(i) ^ (h[(k + 3) & 3] >>> 13), 0x85ebca6b);
  }
  let [a, b, c, d] = h;
  function next() {
    const t = ((a + b) | 0) + d | 0;
    d = (d + 1) | 0;
    a = b ^ (b >>> 9);
    b = c + (c << 3) | 0;
    c = ((c << 21 | c >>> 11) + t) | 0;
    return t >>> 0;
  }
  for (let i = 0; i < 15; i++) next();
  return (min, max) => min + next() % (max - min + 1);
}
function identity(instance) {
  const version = instance?.version ?? PATTERN_VERSION;
  if (version !== PATTERN_VERSION) throw new RangeError('Unsupported card pattern version');
  const skin = instance?.skinId ?? instance?.skin ?? 'classic';
  if (!Object.hasOwn(families, skin)) throw new RangeError('Unknown card finish');
  const seed = String(instance?.seed ?? '').trim().toLowerCase();
  if (!seed) throw new TypeError('A collectible needs a pattern seed');
  return {key: version + '/' + skin + '/' + seed, skin};
}
const hs = (h, s, l) => `hsl(${(h + 720) % 360},${s}%,${l}%)`;
const point = n => Math.round(n * 10) / 10;
function coloring(skin, pick) {
  const [family, accent, emblem] = families[skin];
  const h = family + pick(-15, 15);
  const a = accent + pick(-19, 19);
  const saturation = skin === 'obsidian' ? 23 : pick(43, 67);
  return {
    emblem, h, a, rotation: pick(-14, 14), composition: pick(0,3),
    ink:hs(h,saturation,9), ground:hs(h,saturation,pick(18,27)),
    deep:hs(h,saturation,14), mid:hs(h+9,saturation,pick(36,45)),
    silk:hs(a,pick(44,62),pick(57,68)), foil:hs(a,pick(61,82),pick(72,82)),
    pearl:hs(a+8,62,90), front:hs(h,Math.min(48,saturation),33),
  };
}
function lace(lobes, base, depth, phase, ripple, orbit) {
  // A closed curve with a secondary harmonic. Reuse it as gilded and sunken engravings.
  const points = [];
  for (let t=0;t<128;t++) {
    const ang=t/2, step=Math.floor(ang), rad=base + depth * sine(Math.floor(ang*lobes)+phase)/256 + ripple*sine(Math.floor(ang*(lobes+2))+orbit)/256;
    const cos=(sine(step+16)+(t%2?sine(step+17):sine(step+16)))/512;
    const sin=(sine(step)+(t%2?sine(step+1):sine(step)))/512;
    points.push(point(cos*rad)+','+point(sin*rad));
  }
  return 'M'+points.join(' ')+'Z';
}
function buildMotifs(pick,p) {
  const tile=pick(12,20), rise=tile+pick(1,7), unit=pick(3,5), mode=pick(0,4);
  const x=tile/2, y=rise/2;
  const loom=[
    `M0 ${y} ${x} 0 ${tile} ${y} ${x} ${rise}ZM${x-unit} ${y}l${unit} -${unit} ${unit} ${unit}-${unit} ${unit}Z`,
    `M${-x} ${y}Q0 ${-y} ${x} ${y}T${tile+x} ${y}M${-x} ${y}Q0 ${rise+y} ${x} ${y}T${tile+x} ${y}`,
    `M0 ${rise}Q0 0 ${tile} 0Q${tile} ${rise} 0 ${rise}ZM${x} ${y}l${unit} -${unit}`,
    `M0 0 ${x} ${y} 0 ${rise}m${x} -${rise} ${x} ${y}-${x} ${y}m${unit-x} -${rise} ${x} ${y}-${x} ${y}`,
    `M0 ${y}q${x} -${rise} ${tile} 0m-${tile} 0q${x} ${rise} ${tile} 0M${x} ${y-unit}v${unit*2}`,
  ][mode];
  const n=pick(6,12), phase=pick(0,63), orbit=pick(0,63), depth=pick(3,9);
  const a=lace(n,pick(29,34),depth,phase,pick(1,3),orbit);
  const b=lace(n,pick(23,29),depth*.8,(phase+pick(9,24))%64,2,orbit);
  const flare=pick(3,6), nib=pick(7,12), cornerType=pick(0,2);
  const corners=[
    `M0 31V${nib}L${nib} 0h20M4 23V${nib+2}L${nib+2} 4h10M6 17q6-6 11-11-3 11-11 11Z`,
    `M1 30V5l5-4h24M5 24V9l4-4h15M4 18l14-14M7 11l4-4 4 4-4 4z`,
    `M0 28V0h28M3 22V7l4-4h15M6 18V9l3-3h9M9 14l5-5M10 18l8-8`,
  ][cornerType];
  return {defs:`<pattern id="w" width="${tile}" height="${rise}" patternUnits="userSpaceOnUse" patternTransform="rotate(${p.rotation})"><path d="${loom}" fill="none" stroke="${p.foil}" stroke-width=".7"/><circle cx="${x}" cy="${y}" r=".7" fill="${p.pearl}"/></pattern><path id="r" d="${a}"/><path id="q" d="${b}"/><g id="c" fill="none" stroke-linecap="square"><path d="${corners}" stroke="currentColor" stroke-width="1.2"/><path d="m${nib+6} 7 ${flare} -2 -2 ${flare}Z" fill="currentColor"/></g>`, n, mode, depth};
}
function use(id, attrs='') { return `<use href="#${id}" ${attrs}/>`; }
function fourCorners(margin,color,scale=1) {
  const pos=[[margin,margin,0],[144-margin,margin,90],[144-margin,200-margin,180],[margin,200-margin,270]];
  return pos.map(([x,y,r])=>use('c',`transform="translate(${x} ${y}) rotate(${r}) scale(${scale})" color="${color}"`)).join('');
}

function signature(p, size=1) {
  return `<g transform="scale(${size})" fill="url(#metal)" stroke-linejoin="round" style="--inscription:${p.deep}">${emblems[p.emblem]}</g>`;
}
function engraving(p) {
  return `<g fill="none" stroke-linejoin="round">${use('r',`stroke="${p.foil}" stroke-width="1.4"`)}${use('r',`transform="rotate(4) scale(.966)" stroke="${p.silk}" stroke-width=".75"`)}${use('q',`stroke="${p.pearl}" stroke-width="1"`)}</g>`;
}
function composition(p, y, halo, rays) {
  const trim = engraving(p);
  const roundSeal = `<circle r="${halo}" fill="${p.deep}" stroke="url(#metal)" stroke-width="1.5"/><circle r="${halo-3}" fill="url(#w)" opacity=".33"/><g fill="none" stroke="${p.foil}" stroke-width="1.3">${rays}</g>${trim}<circle r="19" fill="${p.ground}" stroke="${p.foil}" stroke-width="1.2"/>${signature(p)}`;
  if (p.composition === 0) return `<g transform="translate(72 ${y})">${roundSeal}</g>`;
  if (p.composition === 1) {
    return `<path d="M28 42Q72 58 96 85T116 158M116 42Q72 58 48 85T28 158" fill="none" stroke="${p.silk}" stroke-width="3"/><path d="m49 98 23-14 23 14-23 18z" fill="${p.mid}" stroke="${p.foil}"/><path d="m63 99 9-6 9 6-9 7z" fill="${p.pearl}"/><g transform="translate(63 65) scale(.69)">${roundSeal}</g><g transform="translate(81 135) rotate(180) scale(.69)">${roundSeal}</g>`;
  }
  if (p.composition === 2) {
    return `<g transform="translate(72 ${y})"><path d="M0-69 47-17 54 0 46 18 0 69-47 17-54 0-46-18Z" fill="${p.deep}" stroke="url(#metal)" stroke-width="2.3"/><path d="M0-61 46 0 0 61-46 0Z" fill="url(#w)" stroke="${p.silk}" stroke-width="1.3"/><path d="M0-61 0-28 43 0 20-33zM0 61v-32l-44-29 25 34z" fill="${p.mid}" opacity=".83"/><g fill="none" stroke="${p.foil}" stroke-width=".85"><path d="M0-60 18-36 44 0 14-13-1-35zM0 60l-18-24-25-36 27 13 16 24zM0-54V-35M0 54V35"/></g><g transform="scale(.83)">${trim}</g><path d="m0-24 23 24L0 24-23 0z" fill="${p.ground}" stroke="url(#metal)" stroke-width="1.8"/>${signature(p,.87)}</g>`;
  }
  const fan=[];
  for (let i=0;i<=14;i++) {
    const a=15+i*2.4;
    const x=point(sine(Math.floor(a))/256*58), dy=point(sine(Math.floor(a)+16)/256*58);
    const b=a+2.4, bx=point(sine(Math.floor(b))/256*58), by=point(sine(Math.floor(b)+16)/256*58);
    fan.push(`<path d="M0 0 ${x} ${dy} ${bx} ${by}Z" fill="${i%2?p.mid:p.ground}" stroke="${p.silk}" stroke-width=".75"/>`);
  }
  const ribs=fan.join('');
  return `<g transform="translate(72 100)"><g transform="translate(-42 0) rotate(-24)">${ribs}</g><g transform="translate(42 0) rotate(156)">${ribs}</g><path d="M-45 42C-61 11-42-35 3-62M45-42C61-11 42 35-3 62" fill="none" stroke="url(#metal)" stroke-width="2"/><path d="M-24 0 0-30l24 30L0 30Z" fill="${p.deep}" stroke="url(#metal)" stroke-width="1.8"/><path d="M-20 0 0-24 20 0 0 24Z" fill="${p.ground}" stroke="${p.silk}"/>${signature(p,.88)}</g>`;
}
function backArt(pick,p,m) {
  const frame=pick(3,7), y=pick(88,111), halo=pick(40,47), top=pick(21,31);
  const axis=pick(0,3);
  const rayCount=pick(14,26);
  const rays=[];
  for(let i=0;i<rayCount;i++) rays.push(`<path transform="rotate(${point(i*360/rayCount)})" d="M0 -${halo+1}v-${i%2?2:5}" />`);
  const axes=[
    `M16 ${y} 72 24 128 ${y} 72 176ZM22 ${y} 72 33 122 ${y} 72 167Z`,
    `M15 44h12l11-12h68l11 12h12v112h-12l-11 12H38l-11-12H15ZM19 50l28-9h50l28 9M19 150l28 9h50l28-9`,
    `M17 35Q72 69 127 35M17 42Q72 78 127 42M17 165Q72 131 127 165M17 158Q72 122 127 158`,
    `M23 30q49 32 98 0M23 170q49-32 98 0M27 32v23l13 16m77-39v23l-13 16M27 168v-23l13-16m77 39v-23l-13-16`,
  ][axis];
  const band = `M10 10h124v180H10ZM${frame+11} ${frame+11}v${178-2*frame}H${133-frame}V${frame+11}Z`;
  const crown=(cx,cy,rot)=>`<g transform="translate(${cx} ${cy}) rotate(${rot})" fill="none" stroke="${p.foil}"><path d="M-20 3h10L0-2l10 5h10M-14 6h8l6-3 6 3h8"/><path d="m0-7 2.5 3L0-1l-2.5-3Z" fill="${p.pearl}" stroke="none"/></g>`;
  return `<defs>${m.defs}<linearGradient id="metal" x2="1" y2="1"><stop stop-color="${p.pearl}"/><stop offset=".36" stop-color="${p.foil}"/><stop offset=".62" stop-color="${p.silk}"/><stop offset=".85" stop-color="${p.pearl}"/><stop offset="1" stop-color="${p.foil}"/></linearGradient><radialGradient id="base" cx="42%" cy="39%" r="79%"><stop stop-color="${p.mid}"/><stop offset=".69" stop-color="${p.ground}"/><stop offset="1" stop-color="${p.ink}"/></radialGradient></defs>
  <rect x="1" y="1" width="142" height="198" rx="8" fill="${p.ink}" stroke="${p.foil}" stroke-width="1.8"/>
  <rect x="4" y="4" width="136" height="192" rx="5" fill="url(#base)" stroke="${p.mid}" stroke-width="1.3"/>
  <rect x="8" y="8" width="128" height="184" rx="2" fill="url(#w)" opacity=".48"/>
  <path d="${band}" fill="url(#w)" fill-rule="evenodd"/>
  <rect x="8.5" y="8.5" width="127" height="183" rx="2" fill="none" stroke="url(#metal)" stroke-width="1.2"/>
  <path d="${axes}" fill="none" stroke="${p.foil}" opacity=".63" stroke-width="1.1"/>
  ${fourCorners(11,p.pearl,.9)}${crown(72,top,0)}${crown(72,200-top,180)}
  ${composition(p,y,halo,rays.join(''))}`;
}
function faceArt(p,m) {
  const sideRosette=(x,y,scale)=>use('r',`transform="translate(${x} ${y}) scale(${scale})" fill="none" stroke="${p.front}" stroke-width="1.7"`);
  const faceStamp=(x,y,scale)=>`<g transform="translate(${x} ${y}) scale(${scale})" fill="${p.front}" style="--inscription:${p.pearl}">${emblems[p.emblem]}</g>`;
  const ribbon=[
    `M13 100Q72 57 131 100Q72 144 13 100Z`,
    `M12 40Q72 71 132 160M12 160Q72 129 132 40`,
    `M72 32 121 100 72 168 23 100ZM72 44l38 56-38 56-38-56Z`,
    `M9 61Q49 80 60 117M12 50Q55 76 66 116M135 139Q95 120 84 83M132 150Q89 124 78 84`,
  ][p.composition];
  return `<defs>${m.defs}<mask id="safe"><rect width="144" height="200" fill="white"/><rect x="0" y="0" width="35" height="52" rx="6" fill="black"/><rect x="109" y="148" width="35" height="52" rx="6" fill="black"/></mask></defs>
  <g mask="url(#safe)"><rect x="3" y="3" width="138" height="194" rx="6" fill="url(#w)" opacity=".17"/>
  <path d="M4 4H140V196H4ZM17 19V181H127V19Z" fill="url(#w)" fill-rule="evenodd" opacity=".65"/>
  <path d="${ribbon}" stroke="${p.front}" fill="none" stroke-width="1.05" opacity=".16"/>
  <g opacity=".24">${faceStamp(72,36,.42)}${faceStamp(72,164,.42)}</g>
  <g opacity=".28">${sideRosette(0,87,.68)}${sideRosette(144,113,.68)}</g>
  <g opacity=".8">${use('c',`transform="translate(136 8) rotate(90) scale(1.12)" color="${p.front}"`)}${use('c',`transform="translate(8 192) rotate(270) scale(1.12)" color="${p.front}"`)}</g>
  <rect x="5" y="5" width="134" height="190" rx="5" fill="none" stroke="${p.front}" opacity=".5" stroke-width="1"/>
  <path d="M12 56v74m120-60v74" fill="none" stroke="${p.silk}" opacity=".8" stroke-width="1.5"/></g>`;
}

const cache = new Map();
function artwork(instance) {
  const {key,skin}=identity(instance);
  if (cache.has(key)) return cache.get(key);
  const pick=mix(key), p=coloring(skin,pick), motifs=buildMotifs(pick,p);
  const svg=body=>`<svg xmlns="http://www.w3.org/2000/svg" width="144" height="200" viewBox="0 0 144 200">${body}</svg>`;
  const art={front:svg(faceArt(p,motifs)),back:svg(backArt(pick,p,motifs)),palette:p};
  if (cache.size >= 200) cache.delete(cache.keys().next().value);
  cache.set(key,art);
  return art;
}
export function renderPatternSvg(instance, side='back') {
  if (side!=='front' && side!=='back') throw new RangeError('Unknown card side');
  return artwork(instance)[side];
}
// The display foil has its own version so the original back/front engraving exports remain stable.
export const FACE_FOIL_VERSION = 1;

const opticalHues = {
  classic: [341, 18, 30], aurora: [168, 232, 288], sunburst: [39, 20, 57],
  obsidian: [241, 269, 185], tide: [185, 213, 153], ember: [12, 337, 39],
};
function faceFoil(instance) {
  const art = artwork(instance);
  if (art.foil) return art.foil;
  const {key, skin} = identity(instance);
  const pick = mix('optical/1/' + key);
  const p = art.palette;
  const [base, side, flash] = opticalHues[skin];
  const glass = hs(base + pick(-13,13), 82, 53);
  const spectral = hs(side + pick(-15,15), 79, 59);
  const gold = hs(flash + pick(-8,8), 87, 70);
  const violet = hs(side + pick(6,17), 68, 31);
  const angle = pick(-27,24);
  const interval = pick(13,19);
  const weavePhase = pick(2,8);
  const cx = pick(31,46), cy = pick(113,136);
  const secondX = 144 - cx, secondY = 200 - cy;
  const lobes = pick(6,10), grain = pick(3,8), off = pick(0,63);
  const curl = lace(lobes,18,grain,off,2,pick(0,63));
  const fans = [];
  for (let i=0; i<=14; i++) {
    const dx=pick(-2,2), y=point(30+i*6.7);
    fans.push(`M-10 ${y+28}Q${54+dx} ${y-28} 154 ${y-4}`);
  }
  const mesh = [
    `M0 ${interval/2} ${interval/2} 0 ${interval} ${interval/2} ${interval/2} ${interval}Z`,
    `M-${interval/2} ${interval/2}Q0 0 ${interval/2} ${interval/2}T${1.5*interval} ${interval/2}M0 0l${interval} ${interval}`,
    `M0 ${interval}Q${interval} ${interval*.76} ${interval} 0Q0 ${interval*.24} 0 ${interval}Z`,
    `M0 0 ${interval/2} ${interval/2} 0 ${interval}M${interval/2} 0l${interval/2} ${interval/2}-${interval/2} ${interval/2}`,
  ][p.composition];
  const large = [
    `M-20 140Q57 22 160 39M-18 149Q65 37 160 47M-18 158Q67 49 160 53`,
    `M-9 22C63 42 41 84 78 111S120 166 157 179M-9 29C56 46 35 87 73 118s50 54 83 72`,
    `M-6 163 112 24l37 34M-8 174 112 36l37 34M9 179 113 59l36 32`,
    `M-5 177Q43 66 149 40M-5 183Q50 79 149 47M-5 190Q66 85 149 54`,
  ][p.composition];
  const medallion = (x,y,k) => `<g transform="translate(${x} ${y}) scale(${k})" fill="none"><use href="#intaglio" stroke="${violet}" stroke-width="1.05"/><use href="#intaglio" transform="rotate(5) scale(.9)" stroke="${gold}" stroke-width="1.4"/><circle r="12" stroke="${violet}" stroke-width=".6"/><g transform="scale(.47)" fill="${violet}" style="--inscription:${gold}">${emblems[p.emblem]}</g></g>`;
  const stars = [];
  for (let i=0;i<13;i++) {
    const x=i%2 ? pick(8,45) : pick(98,136), y=pick(14,187), r=pick(13,32)/10;
    stars.push(`<path transform="translate(${x} ${y}) scale(${r})" d="M0-2 .34-.36 1.4 0 .34.36 0 2-.34.36-1.4 0-.34-.36Z"/>`);
  }
  const front=renderPatternSvg(instance,'front');
  const original=front.slice(front.indexOf('>')+1, front.lastIndexOf('</svg>'));
  art.foil=`<svg xmlns="http://www.w3.org/2000/svg" width="144" height="200" viewBox="0 0 144 200"><defs>
  <linearGradient id="sheet" x1="0%" y1="12%" x2="94%" y2="91%" gradientTransform="rotate(${angle} .5 .5)">
    <stop stop-color="${violet}" stop-opacity=".36"/><stop offset=".14" stop-color="${glass}" stop-opacity=".67"/>
    <stop offset=".28" stop-color="${gold}" stop-opacity=".33"/><stop offset=".38" stop-color="${spectral}" stop-opacity=".51"/>
    <stop offset=".53" stop-color="${gold}" stop-opacity=".15"/><stop offset=".62" stop-color="${glass}" stop-opacity=".48"/>
    <stop offset=".76" stop-color="${spectral}" stop-opacity=".64"/><stop offset=".88" stop-color="${gold}" stop-opacity=".39"/>
    <stop offset="1" stop-color="${violet}" stop-opacity=".53"/></linearGradient>
  <linearGradient id="engraved"><stop stop-color="${violet}"/><stop offset=".34" stop-color="${glass}"/><stop offset=".52" stop-color="white"/><stop offset=".73" stop-color="${spectral}"/><stop offset="1" stop-color="${violet}"/></linearGradient>
  <pattern id="holo-grid" width="${interval}" height="${interval}" patternUnits="userSpaceOnUse" patternTransform="rotate(${angle})">
    <path d="${mesh}" fill="none" stroke="${violet}" stroke-width=".65"/><path d="${mesh}" transform="translate(0 1.1)" fill="none" stroke="white" stroke-width=".7"/>
    <circle cx="${weavePhase}" cy="${weavePhase}" r=".7" fill="${gold}"/></pattern>
  <path id="intaglio" d="${curl}"/><radialGradient id="index-fade"><stop offset=".54" stop-color="#333"/><stop offset="1" stop-color="white"/></radialGradient>
  <mask id="foil-plate"><rect width="144" height="200" fill="white"/><ellipse cx="9" cy="24" rx="35" ry="42" fill="url(#index-fade)"/><ellipse cx="135" cy="176" rx="35" ry="42" fill="url(#index-fade)"/></mask>
  </defs><g mask="url(#foil-plate)"><rect x="2" y="2" width="140" height="196" rx="7" fill="url(#sheet)"/>
  <rect x="3" y="3" width="138" height="194" rx="6" fill="url(#holo-grid)" opacity=".38"/>
  <g fill="none" stroke-linecap="round"><path d="${fans.join('')}" stroke="${glass}" stroke-width=".65" opacity=".41"/><path d="${large}" stroke="url(#engraved)" stroke-width="1.6" opacity=".85"/><path d="${large}" transform="translate(0 1.6)" stroke="white" stroke-width=".55" opacity=".77"/></g>
  <g opacity=".57">${medallion(cx,cy,.82)}${medallion(secondX,secondY,.56)}</g>
  <g fill="white" opacity=".76">${stars.join('')}</g><rect x="3" y="3" width="138" height="194" rx="6" fill="none" stroke="url(#engraved)" stroke-width="1.45"/></g>
  ${original}</svg>`;
  return art.foil;
}
// Transparent static coating for the collector, the live card and any flattened NFT export.
// Composite it over the card illustration using multiply; small rank indices are protected.
export function renderFaceFoilSvg(instance) { return faceFoil(instance); }
function cssVariables(instance) {
  const art=artwork(instance);
  if (!art.variables) {
    const p=art.palette;
    const uri=svg=>'url(data:image/svg+xml;base64,'+btoa(svg)+')';
    art.variables = {
      '--deck-art':uri(art.back), '--face-art':uri(art.front), '--face-foil-art':uri(faceFoil(instance)),
      '--finish-hairline':p.silk,
      '--foil-angle':(112+p.rotation)+'deg',
      '--foil-a':p.silk, '--foil-b':p.pearl, '--foil-c':hs(p.h+35,73,75),
      '--finish-patina':`hsla(${(p.a+720)%360},56%,78%,.2)`,
    };
  }
  return art.variables;
}
export function patternStyle(instance) {
  return Object.entries(cssVariables(instance)).map(([name,value])=>name+':'+value).join(';');
}
export function applyPattern(element, instance) {
  if (!element?.style) throw new TypeError('A styled element is required');
  const values=cssVariables(instance);
  if (element.dataset) element.dataset.patternInstance=String(instance.id ?? identity(instance).key);
  for (const [name,value] of Object.entries(values)) element.style.setProperty(name,value);
  return values;
}
export function clearPattern(element) {
  if (!element?.style) return;
  if (element.dataset) delete element.dataset.patternInstance;
  for (const name of ['--deck-art', '--face-art', '--face-foil-art', '--finish-hairline', '--finish-patina', '--foil-angle', '--foil-a', '--foil-b', '--foil-c']) {
    element.style.removeProperty(name);
  }
}
