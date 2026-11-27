const reduced = matchMedia('(prefers-reduced-motion: reduce)');
const key = card => `${card.rank}${card.suit}`;
const liveCards = ':is(#player-hand, #bot-hand, #player-table, #bot-table) > .card[data-card]';
let before = new Map(), used = new Set(), dealing = false;
export function beginCards(isDeal = false) {
  dealing = isDeal;
  used = new Set();
  before = new Map([...document.querySelectorAll(liveCards)].map(el => [el.dataset.card, {el, rect: el.getBoundingClientRect()}]));
}
export function placeCards(container, cards, create) {
  container.replaceChildren(...cards.map((card, index) => {
    const id = key(card), old = !dealing && before.get(id);
    const el = old ? old.el : create(card, index);
    el.dataset.card = id;
    el.classList.toggle('revealed-card', container.id === 'bot-hand');
    used.add(id);
    if (el.tagName === 'BUTTON' && container.id !== 'player-hand') {
      el.disabled = false;
      el.removeAttribute('aria-pressed');
      el.classList.remove('selected');
      el.setAttribute('role', 'img');
      el.onclick = null;
      el.tabIndex = -1;
    }
    return el;
  }));
}
export function finishCards() {
  if (reduced.matches) return;
  const deck = document.querySelector('.deck').getBoundingClientRect();
  const nodes = [...document.querySelectorAll(liveCards)];
  for (const [index, el] of nodes.entries()) {
    const old = !dealing && before.get(el.dataset.card);
    const target = el.getBoundingClientRect();
    const source = old?.rect || deck;
    const dx = source.left + source.width / 2 - target.left - target.width / 2;
    const dy = source.top + source.height / 2 - target.top - target.height / 2;
    if (Math.abs(dx) + Math.abs(dy) < 1 && old) continue;
    el.getAnimations().forEach(a => a.cancel());
    el.animate([
      {translate: `${dx}px ${dy}px`, scale: old ? '1' : '.6', opacity: old ? 1 : 0, rotate: old ? '0deg' : '-18deg'},
      {translate: '0px -6px', scale: '1.03', opacity: 1, rotate: '2deg', offset: .8},
      {translate: '0px 0px', scale: '1', opacity: 1, rotate: '0deg'}
    ], {duration: old ? 430 : 540, delay: dealing ? index * 90 : 0, easing: 'cubic-bezier(.2,.75,.25,1)', fill: 'backwards'});
  }
  if (!dealing) for (const [id, old] of before) {
    if (used.has(id)) continue;
    const ghost = old.el;
    ghost.getAnimations().forEach(a => a.cancel());
    ghost.classList.add('card-ghost');
    ghost.classList.remove('selected');
    ghost.setAttribute('aria-hidden', 'true');
    Object.assign(ghost.style, {left: `${old.rect.left}px`, top: `${old.rect.top}px`, width: `${old.rect.width}px`, height: `${old.rect.height}px`});
    document.body.append(ghost);
    ghost.animate([{translate:'0px 0px',rotate:'0deg',opacity:1},{translate:'100px -90px',rotate:'30deg',scale:'.6',opacity:0}], {duration:360,easing:'ease-in'}).finished.then(() => ghost.remove(), () => ghost.remove());
  }
}
export function scorePulse(el) {
  if (!reduced.matches) el.animate([{scale:'1'},{scale:'1.16',offset:.35},{scale:'1'}], {duration:350,easing:'ease-out'});
}
