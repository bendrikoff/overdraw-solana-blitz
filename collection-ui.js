import {CARD_RANKS, CARD_SUITS, SUIT_NAMES, cardName, COLLECTION, PACKS, COLLECTION_STORAGE_KEY} from './collection.js';
import {formatSol} from './wager.js';
import {createCollectionAccount} from './collection-account.js';
import {applyPattern} from './pattern-art.js';
import {drawCard} from './face-art.js';
import {acknowledgeVrf, estimatedPackFees, explorerUrl, getBlitzConfig, readVerifiedOpening, requestVrf, pendingPackOpening} from './blitz-client.js';

const skins = new Map(COLLECTION.map(skin => [skin.id, skin]));
const rarityNames = {common: 'Common', rare: 'Rare', epic: 'Epic', legendary: 'Legendary'};
const finishNames = {plain: 'Classic', holo: 'Holographic', gold: 'Gold', prism: 'Prism', pearl: 'Pearl', foil: 'Foil'};
const VARIANTS_PER_PAGE = 5;
let initialized = false;

function element(tag, className, text) {
  const node = document.createElement(tag);
  node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function standardCard(rank, suit) {
  return {instance: {id: null, rank, suit, cardKey: rank + suit}, skin: {name: 'Standard'}, standard: true};
}

function cardArt(entry, front = true) {
  const card = entry.instance;
  const art = element('span', front ? 'collection-card-face skin-face-preview' : 'skin-back');
  art.setAttribute('aria-hidden', 'true');
  if (front) {
    art.dataset.rank = card.rank;
    art.dataset.suit = card.suit;
    const print = element('span', 'collection-card-print');
    print.append(drawCard({rank: card.rank, suit: card.suit}));
    if (!entry.standard) print.append(element('span', 'collection-card-foil'));
    art.append(print);
  } else {
    art.dataset.skin = entry.standard ? 'classic' : card.skinId;
  }
  if (entry.standard) art.classList.add(front ? 'deck-standard-card' : 'deck-standard-back');
  else applyPattern(art, card);
  return art;
}

function serial(entry) {
  return '#' + String(entry.number).padStart(3, '0');
}

function styleName(entry) {
  return entry.standard ? entry.skin.name : entry.skin.name + ' · ' + serial(entry);
}

function details(entry) {
  if (entry.standard) return 'Standard · Paper';
  return [styleName(entry), rarityNames[entry.skin.rarity], finishNames[entry.skin.finish]].filter(Boolean).join(' · ');
}

function explorerLink(label, value, type) {
  const link = element('a', '', label);
  link.href = explorerUrl(value, type);
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  return link;
}

function showOrigin(container, entry) {
  container.replaceChildren();
  container.hidden = !entry || entry.standard;
  if (container.hidden) return;
  const proof = entry.instance.vrf;
  if (!proof) {
    container.textContent = entry.instance.source === 'pack' ? 'Card from a legacy pack' : entry.instance.source === 'starter' ? 'Starter card' : 'Imported card';
    return;
  }
  const label = element('strong', '', proof.paidLamports ? 'Pack purchase · ' + formatSol(proof.paidLamports) + ' SOL · Devnet' : 'MagicBlock VRF · Solana Devnet');
  const links = element('div', 'pack-proof-links');
  for (const [text, type, value] of [
    ['Pack opening account', 'address', proof.opening],
    [proof.paidLamports ? 'Purchase transaction' : 'VRF request', 'tx', proof.requestSignature],
    ['Oracle response', 'tx', proof.fulfillSignature]
  ]) {
    if (!value) continue;
    links.append(explorerLink(text, value, type));
  }
  const check = element('button', 'pack-proof-check', 'Verify on Devnet');
  check.type = 'button';
  const status = element('span', 'pack-proof-status');
  status.setAttribute('role', 'status');
  check.addEventListener('click', async () => {
    check.disabled = true;
    status.textContent = 'Verifying…';
    try {
      await readVerifiedOpening(proof.opening, proof);
      status.textContent = 'Verified on Devnet';
    } catch (error) {
      status.textContent = error.message || 'Could not verify the opening.';
    } finally {
      check.disabled = false;
    }
  });
  links.append(check);
  container.append(label, links, status);
}

export function initCollection() {
  if (initialized) return;
  const dialog = element('dialog', 'collection-dialog');
  dialog.id = 'collection-dialog';
  dialog.setAttribute('aria-labelledby', 'collection-title');
  dialog.innerHTML = `
    <div class="collection-shell collection-panel">
      <header class="collection-header collection-heading">
        <h2 id="collection-title">Collection</h2>
        <button class="collection-close" type="button" aria-label="Close collection">×</button>
      </header>
      <div class="wallet-collection-bar">
        <span class="wallet-collection-label" role="status">Wallet collection</span>
        <button class="wallet-collection-connect collection-secondary" type="button">Connect wallet</button>
      </div>
      <div class="wallet-collection-import" hidden><span role="status"></span><button type="button" class="collection-secondary" hidden>Retry import</button></div>
      <div class="collection-tabs" role="tablist" aria-label="Collection sections">
        <button id="collection-tab-cards" class="collection-tab" type="button" role="tab" aria-controls="collection-gallery" aria-selected="true">Deck</button>
        <button id="collection-tab-packs" class="collection-tab" type="button" role="tab" aria-controls="collection-packs" aria-selected="false" tabindex="-1">Packs</button>
      </div>
      <section class="collection-body collection-content deck-collection" role="tabpanel" id="collection-gallery" aria-labelledby="collection-tab-cards">
        <div class="deck-overview">
          <div class="deck-summary">
            <span>Cards with skins</span><strong class="deck-total"></strong>
            <label class="deck-filter"><input type="checkbox"> Only cards with skins</label>
          </div>
          <div class="deck-suits"></div>
          <p class="deck-empty-hint deck-filter-empty" hidden>All the cards in your deck currently use the standard style.</p>
        </div>
        <div class="deck-inspector-container" hidden>
          <button class="deck-inspector-back collection-secondary" type="button">← Back to deck</button>
          <h3 class="deck-inspector-title" tabindex="-1"></h3>
          <p class="deck-active-label"></p>
          <div class="deck-variant-list" role="group" aria-label="Style variants for this card"></div>
          <div class="pack-proof deck-variant-proof" hidden></div>
          <p class="deck-empty-hint" hidden>Find skins for this card in packs.</p>
          <div class="deck-variant-pager" hidden>
            <button class="deck-variant-prev" type="button" aria-label="Previous variants">‹</button>
            <span class="deck-variant-page"></span>
            <button class="deck-variant-next" type="button" aria-label="Next variants">›</button>
          </div>
          <div class="deck-variant-actions">
            <button class="deck-inspect-art collection-secondary" type="button">Inspect</button>
            <button class="deck-apply-variant collection-action collection-primary" type="button">Equip</button>
          </div>
        </div>
      </section>
      <section class="collection-body collection-content" role="tabpanel" id="collection-packs" aria-labelledby="collection-tab-packs" hidden>
        <p class="pack-network-note">Prices are in Devnet SOL. The estimated total includes the pack opening account, the MagicBlock oracle fee, and the network fee.</p>
        <div class="collection-pack-options collection-pack-selector" role="group" aria-label="Pack type"></div>
        <div class="collection-pack">
          <img class="collection-pack-cover" alt="">
          <div class="collection-pack-info">
            <h3 class="collection-pack-name"></h3>
            <p class="collection-pack-description"></p>
            <p class="pack-total" aria-live="polite"></p>
            <button class="collection-action collection-primary collection-open-pack" type="button"></button>
            <div class="pack-proof-links pack-pending" hidden></div>
          </div>
        </div>
        <section class="collection-reveal" aria-labelledby="pack-result-title" hidden>
          <div class="pack-reveal-heading">
            <h3 id="pack-result-title" class="collection-reveal-title" tabindex="-1">Cards in this pack</h3>
            <button type="button" class="pack-reveal-skip" hidden>Reveal all</button>
          </div>
          <div class="pack-spread">
            <div class="collection-drops"></div>
            <div class="pack-sleeve" aria-hidden="true"></div>
          </div>
          <span class="sr-only pack-reveal-announcement" role="status"></span>
          <div class="pack-proof pack-reveal-proof" hidden></div>
        </section>
        <details class="pack-restore">
          <summary>Recover a paid pack</summary>
          <form>
            <label>Pack opening address (PDA)<input name="opening" required autocomplete="off" spellcheck="false" maxlength="44"></label>
            <button type="submit" class="collection-secondary">Recover cards</button>
          </form>
        </details>
      </section>
      <p class="collection-status" role="status" aria-live="polite" aria-atomic="true"></p>
      <p class="collection-note">Connect the same wallet on each device to see your cards.</p>
    </div>`;
  const preview = element('dialog', 'collection-preview-dialog');
  preview.id = 'collection-preview-dialog';
  preview.setAttribute('aria-labelledby', 'collection-preview-name');
  preview.setAttribute('aria-describedby', 'collection-preview-finish');
  preview.innerHTML = `
    <div class="collection-preview-panel">
      <h2 id="collection-preview-name"></h2>
      <div class="collection-preview-sides" role="group" aria-label="Card side">
        <button type="button" class="collection-show-face" aria-pressed="true">Front</button>
        <button type="button" class="collection-show-back" aria-pressed="false">Back</button>
      </div>
      <button type="button" class="collection-preview-stage" aria-label="Flip card"></button>
      <p id="collection-preview-finish"></p>
      <div class="pack-proof preview-proof" hidden></div>
      <div class="collection-preview-actions">
        <button type="button" class="collection-preview-equip">Equip</button>
        <button type="button" class="collection-preview-close">Close</button>
      </div>
      <p class="collection-preview-status" role="status"></p>
    </div>`;
  document.body.append(dialog, preview);
  initialized = true;

  const find = selector => dialog.querySelector(selector);
  const tabs = [...dialog.querySelectorAll('[role="tab"]')];
  const panels = [...dialog.querySelectorAll('[role="tabpanel"]')];
  const overview = find('.deck-overview');
  const skinFilter = find('.deck-filter input');
  const inspector = find('.deck-inspector-container');
  const backToDeck = find('.deck-inspector-back');
  const inspect = find('.deck-inspect-art');
  const apply = find('.deck-apply-variant');
  const notice = find('.collection-status');
  const stage = preview.querySelector('.collection-preview-stage');
  const previewEquip = preview.querySelector('.collection-preview-equip');
  const previewNotice = preview.querySelector('.collection-preview-status');
  const closePreview = preview.querySelector('.collection-preview-close');
  const faceSide = preview.querySelector('.collection-show-face');
  const backSide = preview.querySelector('.collection-show-back');
  const packCover = find('.collection-pack-cover');
  const open = find('.collection-open-pack');
  const reveal = find('.collection-reveal');
  const drops = find('.collection-drops');
  const revealTitle = find('.collection-reveal-title');
  const skipReveal = find('.pack-reveal-skip');
  const revealAnnouncement = find('.pack-reveal-announcement');
  const packButtons = new Map();
  const packNote = find('.pack-network-note');
  const packInstructions = packNote.textContent;
  const restore = find('.pack-restore');
  const pendingLinks = find('.pack-pending');
  const slots = new Map();
  const legends = new Map();
  for (const suit of CARD_SUITS) for (const rank of CARD_RANKS) {
    const base = standardCard(rank, suit);
    slots.set(base.instance.cardKey, {base, count: 0});
  }
  let state;
  let entries = new Map();
  let variants = new Map();
  let deckDirty = true;
  let inspectorKey = null;
  let chosenId = null;
  let variantPage = 0;
  let activeTab = 0;
  let opener;
  let previewEntry;
  let previewOpener;
  let busy = false;
  let packApproval;
  let selectedPack = PACKS[0].id;
  let revealedPack;
  let packProgramId = null;
  // Rounded fallback from observed Devnet fees when the RPC cannot provide a fresh quote.
  let estimatedFees = 2_060_000;
  const totalFormat = new Intl.NumberFormat('en', {maximumFractionDigits: 5});
  let configCheck = 0;
  const walletButton=find('.wallet-collection-connect');
  const walletLabel=find('.wallet-collection-label');
  const walletNote=find('.collection-note');
  const importBox=find('.wallet-collection-import');
  const importRetry=importBox.querySelector('button');
  const cloud=createCollectionAccount({
    onState:applyState,
    onAccount:updateAccount,
    onImport(text,retry=false) {
      importBox.hidden=!text; importBox.querySelector('span').textContent=text; importRetry.hidden=!retry;
    }
  });
  function updateAccount(wallet,count=0) {
    walletButton.textContent=wallet?'Disconnect':'Connect wallet';
    walletLabel.textContent=wallet ? wallet.slice(0,4)+'…'+wallet.slice(-4)+' · Cards: '+count : 'Wallet collection';
    walletLabel.title=wallet || '';
    let earlier=false;
    try { earlier=[COLLECTION_STORAGE_KEY,'overdraw-collection-v2','overdraw-collection-v1'].some(key=>localStorage.getItem(key)!==null); } catch {}
    walletNote.textContent=wallet?'Your cards and equipped skins sync across devices.':
      earlier?'Connect your wallet to import saved cards. Each pack belongs to the wallet that opened it.':
      'Use the same wallet on each device. On mobile, open the game in your Solana wallet’s browser.';
    if (!wallet) {
      finishReveal();
      pendingLinks.hidden=true; revealedPack=undefined; reveal.hidden=true; drops.replaceChildren();
      if (preview.open) preview.close();
    }
    if (!busy) updatePackAction();
  }
  walletButton.addEventListener('click',async()=>{
    if (busy) return;
    setBusy(true); notice.textContent='';
    try {
      if (cloud.wallet) await cloud.disconnect();
      else await cloud.connect();
    } catch(error) { notice.textContent=error.message; }
    finally { setBusy(false); }
  });
  importRetry.onclick=()=>cloud.migrate();
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');

  function activeEntry(key) {
    return entries.get(state?.equippedByCard?.[key]) || slots.get(key).base;
  }

  function chosenEntry() {
    return entries.get(chosenId) || slots.get(inspectorKey)?.base;
  }

  function isActive(entry) {
    return Boolean(entry && activeEntry(entry.instance.cardKey).instance.id === entry.instance.id);
  }

  function isPinned(entry) {
    return entry.standard && Object.hasOwn(state?.equippedByCard || {}, entry.instance.cardKey);
  }

  function equipAction(entry) {
    if (!isActive(entry)) return 'Equip on ' + entry.instance.cardKey;
    if (entry.standard) return isPinned(entry) ? null : 'Pin standard style';
    return entry.instance.id !== state.equippedId ? 'Use as deck back' : null;
  }

  function updateApplyButton(button, entry) {
    if (!entry || !state) {
      button.disabled = true;
      return;
    }
    const action = equipAction(entry);
    button.disabled = busy || !action;
    button.textContent = action || 'Equipped · ' + entry.instance.cardKey;
    button.setAttribute('aria-label', button.textContent + '. ' + styleName(entry));
  }

  function buildDeck() {
    if (legends.size) return;
    const sections = [];
    for (const suit of CARD_SUITS) {
      const section = element('section', 'deck-suit-section');
      section.dataset.suit = suit;
      const heading = element('h3', 'deck-suit-heading');
      const symbol = element('span', 'deck-suit-symbol', suit);
      symbol.setAttribute('aria-hidden', 'true');
      heading.append(symbol, document.createTextNode(SUIT_NAMES[suit]));
      const grid = element('div', 'deck-suit-grid');
      grid.setAttribute('role', 'group');
      grid.setAttribute('aria-label', SUIT_NAMES[suit]);
      CARD_RANKS.forEach((rank, index) => {
        const key = rank + suit;
        const slot = slots.get(key);
        const button = element('button', 'deck-slot');
        button.type = 'button';
        button.dataset.cardKey = key;
        button.dataset.suit = suit;
        button.tabIndex = index === 0 ? 0 : -1;
        const corner = element('span', 'deck-slot-index');
        corner.setAttribute('aria-hidden', 'true');
        corner.append(element('b', '', rank), element('i', '', suit));
        const name = element('span', 'deck-slot-style');
        const count = element('span', 'deck-slot-count');
        count.setAttribute('aria-hidden', 'true');
        button.append(corner, name, count);
        button.addEventListener('click', () => openInspector(key));
        button.addEventListener('focus', () => {
          for (const other of grid.children) other.tabIndex = other === button ? 0 : -1;
        });
        button.addEventListener('keydown', event => {
          if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
          event.preventDefault();
          const visible = [...grid.children].filter(card => !card.hidden);
          const last = visible.length - 1;
          const at = event.key === 'Home' ? 0 : event.key === 'End' ? last :
            (visible.indexOf(button) + (event.key === 'ArrowRight' ? 1 : last)) % visible.length;
          visible[at].focus();
        });
        Object.assign(slot, {button, name, countNode: count});
        grid.append(button);
      });
      const legend = element('ul', 'deck-suit-legend');
      legend.setAttribute('aria-label', 'Card styles for ' + SUIT_NAMES[suit]);
      legends.set(suit, legend);
      section.append(heading, grid, legend);
      sections.push(section);
    }
    find('.deck-suits').append(...sections);
  }

  function filterDeck() {
    let visibleCards = 0;
    for (const section of find('.deck-suits').children) {
      const buttons = [...section.querySelector('.deck-suit-grid').children];
      for (const button of buttons) button.hidden = skinFilter.checked && button.dataset.custom !== 'true';
      const visible = buttons.filter(button => !button.hidden);
      const tabStop = visible.find(button => button.tabIndex === 0) || visible[0];
      for (const button of buttons) button.tabIndex = button === tabStop ? 0 : -1;
      section.hidden = visible.length === 0;
      visibleCards += visible.length;
    }
    find('.deck-filter-empty').hidden = !skinFilter.checked || visibleCards > 0;
  }
  skinFilter.addEventListener('change', filterDeck);

  function paintDeck() {
    if (!state || !deckDirty) return;
    buildDeck();
    let customCount = 0;
    for (const suit of CARD_SUITS) {
      const badges = [];
      for (const rank of CARD_RANKS) {
        const key = rank + suit;
        const slot = slots.get(key);
        const active = activeEntry(key);
        const count = variants.get(key)?.length || 0;
        if (!active.standard) customCount++;
        if (!slot.art || slot.artId !== active.instance.id || slot.seed !== active.instance.seed) {
          const art = cardArt(active);
          if (slot.art) slot.art.replaceWith(art);
          else slot.button.prepend(art);
          Object.assign(slot, {art, artId: active.instance.id, seed: active.instance.seed});
        }
        slot.name.textContent = styleName(active);
        slot.button.dataset.custom = String(!active.standard);
        slot.button.dataset.hasVariants = String(count > 0);
        slot.button.dataset.variantCount = String(count);
        slot.countNode.hidden = !count;
        slot.countNode.textContent = String(count);
        slot.button.setAttribute('aria-label', cardName(slot.base.instance, true) + '. Equipped: ' +
          styleName(active) + '. Variants collected: ' + count);
        slot.button.title = key + ' — ' + styleName(active);
        if (!active.standard) {
          const row = element('li', 'deck-legend-row');
          const link = element('button', 'deck-skin-link');
          link.type = 'button';
          link.setAttribute('aria-label', cardName(active.instance, true) + ', ' + styleName(active));
          link.append(element('b', 'deck-legend-key', key), element('span', 'deck-legend-style', active.skin.name),
            element('small', 'deck-legend-number', serial(active)));
          link.addEventListener('click', () => openInspector(key));
          row.append(link);
          badges.push(row);
        }
      }
      if (!badges.length) badges.push(element('li', 'deck-all-standard', 'All cards use the standard style'));
      legends.get(suit).replaceChildren(...badges);
    }
    find('.deck-total').textContent = customCount + ' of 52';
    filterDeck();
    deckDirty = false;
  }

  function selectVariant(id) {
    chosenId = id;
    const list = find('.deck-variant-list');
    for (const row of list.children) {
      const picked = row.dataset.instanceId === (id || '');
      row.dataset.chosen = String(picked);
      row.setAttribute('aria-pressed', String(picked));
    }
    updateApplyButton(apply, chosenEntry());
    showOrigin(find('.deck-variant-proof'), chosenEntry());
    notice.textContent = '';
  }

  function paintInspector() {
    if (!inspectorKey) return;
    const base = slots.get(inspectorKey).base;
    const active = activeEntry(inspectorKey);
    const owned = variants.get(inspectorKey) || [];
    inspector.querySelector('.deck-empty-hint').hidden = owned.length !== 0;
    const pages = Math.max(1, Math.ceil(owned.length / VARIANTS_PER_PAGE));
    variantPage = Math.min(variantPage, pages - 1);
    const given = owned.slice(variantPage * VARIANTS_PER_PAGE, (variantPage + 1) * VARIANTS_PER_PAGE);
    if (chosenId && !given.some(entry => entry.instance.id === chosenId)) chosenId = active.standard ? null :
      given.find(entry => entry.instance.id === active.instance.id)?.instance.id || null;
    find('.deck-inspector-title').textContent = cardName(base.instance);
    find('.deck-active-label').textContent = 'Equipped: ' + styleName(active);
    const list = find('.deck-variant-list');
    const previousFocus = document.activeElement;
    const focusedId = list.contains(previousFocus) ? previousFocus.dataset.instanceId : undefined;
    const buttons = [base, ...given].map(entry => {
      const row = element('button', 'deck-variant');
      row.type = 'button';
      row.dataset.standard = String(Boolean(entry.standard));
      row.dataset.instanceId = entry.instance.id || '';
      row.dataset.active = String(isActive(entry));
      row.dataset.rarity = entry.skin.rarity || 'standard';
      row.setAttribute('aria-label', details(entry) + (isActive(entry) ? '. Equipped' : ''));
      const metadata = entry.standard ? 'Paper' : serial(entry) + ' · ' + (rarityNames[entry.skin.rarity] || entry.skin.rarity);
      row.append(cardArt(entry), element('span', 'deck-variant-name', entry.skin.name),
        element('span', 'deck-variant-meta', metadata));
      if (isActive(entry)) row.append(element('span', 'deck-variant-active', 'Equipped'));
      row.addEventListener('click', () => selectVariant(entry.instance.id));
      return row;
    });
    list.replaceChildren(...buttons);
    find('.deck-variant-pager').hidden = pages === 1;
    find('.deck-variant-page').textContent = (variantPage + 1) + ' / ' + pages;
    find('.deck-variant-prev').disabled = variantPage === 0;
    find('.deck-variant-next').disabled = variantPage + 1 >= pages;
    selectVariant(chosenId);
    if (focusedId !== undefined) buttons.find(b => b.dataset.instanceId === focusedId)?.focus();
  }

  function openInspector(key) {
    inspectorKey = key;
    chosenId = activeEntry(key).instance.id;
    const owned = variants.get(key) || [];
    variantPage = Math.max(0, Math.floor(owned.findIndex(e => e.instance.id === chosenId) / VARIANTS_PER_PAGE));
    overview.hidden = true;
    inspector.hidden = false;
    paintInspector();
    find('.deck-inspector-title').focus();
  }

  function returnToDeck() {
    const key = inspectorKey;
    inspectorKey = null;
    inspector.hidden = true;
    overview.hidden = false;
    notice.textContent = '';
    paintDeck();
    const button = slots.get(key)?.button;
    if (button && !button.hidden) button.focus();
    else skinFilter.focus();
  }

  function changeVariantPage(delta) {
    const owned = variants.get(inspectorKey) || [];
    const next = variantPage + delta;
    if (next < 0 || next * VARIANTS_PER_PAGE >= owned.length) return;
    variantPage = next;
    chosenId = owned[next * VARIANTS_PER_PAGE].instance.id;
    paintInspector();
    find('.deck-variant-list').querySelector('[aria-pressed="true"]')?.focus();
  }
  backToDeck.addEventListener('click', returnToDeck);
  find('.deck-variant-prev').addEventListener('click', () => changeVariantPage(-1));
  find('.deck-variant-next').addEventListener('click', () => changeVariantPage(1));

  function markDrop(button, entry) {
    const active = isActive(entry);
    button.dataset.equipped = String(active);
    button.querySelector('.collection-loadout-marker').hidden = !active;
    button.setAttribute('aria-label', 'Inspect: ' + cardName(entry.instance, true) + ', ' + details(entry) + (active ? '. Equipped' : ''));
  }

  function applyState(next) {
    state = next;
    entries = new Map();
    variants = new Map();
    state.instances.forEach((instance, i) => {
      const entry = {instance, skin: skins.get(instance.skinId), number: i + 1};
      entries.set(instance.id, entry);
      if (!variants.has(instance.cardKey)) variants.set(instance.cardKey, []);
      variants.get(instance.cardKey).push(entry);
    });
    for (const owned of variants.values()) owned.reverse();
    document.dispatchEvent(new CustomEvent('overdraw:card-loadout', {detail: state}));
    deckDirty = true;
    if (dialog.open && activeTab === 0) {
      if (inspectorKey) paintInspector();
      else paintDeck();
    }
    if (preview.open && previewEntry && !previewEntry.standard && !entries.has(previewEntry.instance.id)) preview.close();
    if (preview.open) updateApplyButton(previewEquip, previewEntry);
    for (const drop of drops.children) {
      const entry = entries.get(drop.dataset.instanceId);
      if (entry) markDrop(drop, entry);
      else {
        finishReveal();
        revealedPack = undefined;
        reveal.hidden = true;
      }
    }
  }

  function reloadState() {
    cloud.watch();
    void cloud.refresh().catch(error=>{ if (dialog.open) notice.textContent=error.message || 'Could not sync your collection.'; });
  }

  function setTab(index, focus = false) {
    activeTab = index;
    if (index !== 1) {
      packApproval?.abort();
      finishReveal();
    }
    tabs.forEach((tab, i) => {
      tab.setAttribute('aria-selected', String(index === i));
      tab.tabIndex = i === index ? 0 : -1;
      panels[i].hidden = index !== i;
    });
    notice.textContent = '';
    if (dialog.open && index === 0) {
      if (inspectorKey) paintInspector();
      else paintDeck();
    }
    if (dialog.open && index === 1) void checkPackConfig();
    if (focus) tabs[index].focus();
  }
  tabs.forEach((tab, i) => {
    tab.addEventListener('click', () => setTab(i));
    tab.addEventListener('keydown', event => {
      const next = {ArrowRight: 1 - i, ArrowLeft: 1 - i, Home: 0, End: 1}[event.key];
      if (next === undefined) return;
      event.preventDefault();
      setTab(next, true);
    });
  });

  for (const pack of PACKS) {
    const button = element('button', 'collection-pack-option');
    button.type = 'button';
    button.dataset.pack = pack.id;
    button.dataset.packVariant = pack.id === 'atelier' ? 'alternate' : 'base';
    const cover = element('img', 'collection-pack-thumb');
    cover.src = pack.cover;
    cover.alt = '';
    const label = element('span', 'collection-pack-option-label', pack.name);
    label.append(element('span', 'collection-pack-price', formatSol(pack.priceLamports) + ' SOL'));
    button.append(cover, label);
    button.addEventListener('click', () => selectPack(pack));
    find('.collection-pack-selector').append(button);
    packButtons.set(pack.id, button);
  }

  function selectPack(pack) {
    if (pack.id !== selectedPack) finishReveal();
    selectedPack = pack.id;
    packCover.src = pack.cover;
    const display = find('.collection-pack');
    display.dataset.pack = pack.id;
    display.dataset.packVariant = packButtons.get(pack.id).dataset.packVariant;
    find('.collection-pack-name').textContent = pack.name;
    find('.collection-pack-description').textContent = pack.description;
    for (const [id, button] of packButtons) button.setAttribute('aria-pressed', String(id === selectedPack));
    updatePackAction();
    reveal.hidden = revealedPack !== selectedPack;
    notice.textContent = '';
  }
  selectPack(PACKS[0]);

  function updatePackAction(opening = false) {
    const pack = PACKS.find(p => p.id === selectedPack);
    const saved = pendingPackOpening(packProgramId, cloud.wallet, pack.kind);
    const total = totalFormat.format((pack.priceLamports + estimatedFees) / 1_000_000_000);
    find('.pack-total').textContent = saved ? 'This pack is already paid for. Resume opening it at no extra cost.' : 'Estimated total with fees ≈ ' + total + ' SOL';
    const text = opening ? 'Opening…' : saved ? 'Resume opening' : 'Buy and open · ' + formatSol(pack.priceLamports) + ' SOL';
    open.textContent = text;
    open.setAttribute('aria-label', pack.name + ' · ' + text);
    if (!opening) {
      pendingLinks.hidden = !saved;
      if (saved && pendingLinks.firstElementChild?.href !== explorerUrl(saved)) {
        pendingLinks.replaceChildren(explorerLink('Pack opening account', saved, 'address'));
      }
    }
  }

  async function checkPackConfig() {
    const check = ++configCheck;
    packNote.textContent = packInstructions;
    try {
      const config = await getBlitzConfig();
      if (check !== configCheck) return;
      packProgramId = config.programId;
      if (!busy) updatePackAction();
      if (!packProgramId) {
        packNote.textContent = 'Pack purchases will be available once the Overdraw program is configured on Devnet.';
        return;
      }
      try {
        const fees = await estimatedPackFees(config);
        if (check === configCheck) {
          estimatedFees = fees;
          if (!busy) updatePackAction();
        }
      } catch { /* The displayed estimate remains available while the RPC is offline. */ }
    } catch {
      if (check === configCheck) packNote.textContent = 'Could not load Devnet settings. The game will check the connection again when you open a pack.';
    }
  }

  function setBusy(value, openingPack = false) {
    busy = value;
    walletButton.disabled=value;
    importRetry.disabled=value;
    open.disabled = value;
    open.setAttribute('aria-busy', String(openingPack && value));
    updatePackAction(value && openingPack);
    restore.querySelector('button').disabled = value;
    for (const button of packButtons.values()) button.disabled = value;
    if (inspectorKey) updateApplyButton(apply, chosenEntry());
    if (preview.open) updateApplyButton(previewEquip, previewEntry);
  }

  function uncover(button) {
    button.disabled = false;
    button.removeAttribute('aria-hidden');
  }

  function announceDraws() {
    revealAnnouncement.textContent = [...drops.children].map(button => {
      const name = button.querySelector('.collection-item-name').textContent;
      return name + ' — ' + rarityNames[button.dataset.rarity];
    }).join('. ');
  }

  function finishReveal() {
    if (!reveal.classList.contains('is-opening')) return;
    reveal.classList.remove('is-opening');
    if (document.activeElement === skipReveal) revealTitle.focus({preventScroll: true});
    skipReveal.hidden = true;
    for (const button of drops.children) uncover(button);
    announceDraws();
  }

  skipReveal.addEventListener('click', finishReveal);
  drops.addEventListener('animationstart', event => {
    if (event.animationName === 'pack-caption-in') uncover(event.target.closest('.collection-drop'));
  });
  drops.addEventListener('animationend', event => {
    if (event.animationName === 'pack-turn-over' && drops.lastElementChild?.contains(event.target)) finishReveal();
  });
  reducedMotion.addEventListener('change', event => { if (event.matches) finishReveal(); });
  document.addEventListener('visibilitychange', () => { if (document.hidden) finishReveal(); });

  function showDraws(ids, packId) {
    finishReveal();
    const pulled = ids.map(id => entries.get(id));
    const buttons = pulled.map((entry, index) => {
      const button = element('button', 'collection-drop');
      button.type = 'button';
      button.dataset.instanceId = entry.instance.id;
      button.dataset.rarity = entry.skin.rarity;
      button.style.setProperty('--reveal-index', String(index));
      const stage = element('span', 'pack-card-stage');
      const turn = element('span', 'pack-card-turn');
      turn.append(element('span', 'pack-card-back'), cardArt(entry));
      stage.setAttribute('aria-hidden', 'true');
      stage.append(turn);
      const caption = element('span', 'pack-card-caption');
      const meta = element('span', 'collection-item-meta');
      meta.append(element('span', 'collection-instance-theme', entry.skin.name),
        element('span', 'collection-instance-serial', 'Pattern ' + serial(entry)));
      caption.append(element('span', 'collection-instance-rarity', rarityNames[entry.skin.rarity]),
        element('span', 'collection-item-name', cardName(entry.instance)), meta,
        element('span', 'collection-loadout-marker', 'Equipped'), element('span', 'collection-drop-copy', 'Inspect'));
      button.append(stage, caption);
      markDrop(button, entry);
      button.addEventListener('click', () => { finishReveal(); showPreview(entry, button); });
      return button;
    });
    drops.replaceChildren(...buttons);
    revealedPack = packId;
    reveal.hidden = selectedPack !== packId;
    showOrigin(find('.pack-reveal-proof'), pulled[0]);
    notice.textContent = 'The cards have been added to your collection.';
    revealAnnouncement.textContent = '';
    if (!dialog.open || preview.open || activeTab !== 1 || reveal.hidden || document.hidden) return;
    revealTitle.focus({preventScroll: true});
    revealTitle.scrollIntoView({block: 'start', behavior: 'instant'});
    if (reducedMotion.matches) {
      announceDraws();
      return;
    }
    reveal.style.setProperty('--pack-wrapper', 'url("' + packCover.src + '")');
    for (const button of buttons) {
      button.disabled = true;
      button.setAttribute('aria-hidden', 'true');
    }
    skipReveal.hidden = false;
    reveal.classList.add('is-opening');
    // Leave the cards usable if the animation stylesheet could not load.
    if (getComputedStyle(drops.querySelector('.pack-card-turn')).animationName !== 'pack-turn-over') finishReveal();
  }

  async function finishReceipt(receipt) {
    try {
      await acknowledgeVrf(receipt);
    } catch {
      notice.textContent = 'All three cards are already in your collection. Resume the opening with the same wallet to finish it and allow the next request.';
      return;
    }
  }

  // A slow Devnet check or wallet login can consume the original tap on mobile.
  // Keep the prepared purchase on the same button until the player can open the wallet.
  function approvePack(sign, pack, signal) {
    const cancelled = () => new Error('Pack approval cancelled.');
    if (signal.aborted || !dialog.open || activeTab !== 1) throw cancelled();
    if (navigator.userActivation?.isActive) return sign();
    const label = 'Confirm in wallet · ' + formatSol(pack.priceLamports) + ' SOL';
    open.textContent = label;
    open.setAttribute('aria-label', pack.name + ' · ' + label);
    open.setAttribute('aria-busy', 'false');
    open.disabled = false;
    notice.textContent = 'Your purchase is ready. Confirm it in your Solana Devnet wallet.';
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        cleanup();
        reject(new Error('The price estimate has expired. Select Buy and open for a new estimate.'));
      }, 35000);
      function cleanup() {
        clearTimeout(timer);
        signal.removeEventListener('abort', cancel);
        open.removeEventListener('click', confirm);
        setBusy(true, true);
      }
      function cancel() {
        cleanup();
        reject(cancelled());
      }
      function confirm() {
        cleanup();
        notice.textContent = 'Confirm your pack purchase in your Devnet wallet.';
        resolve(sign());
      }
      signal.addEventListener('abort', cancel, {once: true});
      open.addEventListener('click', confirm, {once: true});
    });
  }

  open.addEventListener('click', async () => {
    if (busy) return;
    packApproval = new AbortController();
    setBusy(true, true);
    notice.textContent = '';
    try {
      const pack = PACKS.find(item => item.id === selectedPack);
      const wallet = await cloud.connect();
      const receipt = await requestVrf({kind: pack.kind, expectedWallet:wallet,
        approve: sign => approvePack(sign, pack, packApproval.signal), onStatus: (message, progress) => {
        notice.textContent = message;
        if (progress?.opening && progress.requestSignature) {
          pendingLinks.replaceChildren(explorerLink('Pack opening account', progress.opening, 'address'));
          pendingLinks.append(explorerLink('Purchase transaction', progress.requestSignature, 'tx'));
          pendingLinks.hidden = false;
        }
      }});
      const {ids} = await cloud.claim(receipt.opening, wallet);
      showDraws(ids, pack.id);
      await finishReceipt(receipt);
    } catch (error) {
      notice.textContent = error.message || 'Could not open the pack.';
    } finally {
      packApproval = null;
      setBusy(false);
    }
  });

  const openingAddress = restore.querySelector('input');
  openingAddress.addEventListener('invalid', () => {
    if (openingAddress.validity.valueMissing) openingAddress.setCustomValidity('Enter the opening address for your paid pack.');
  });
  openingAddress.addEventListener('input', () => openingAddress.setCustomValidity(''));
  restore.querySelector('form').addEventListener('submit', async event => {
    event.preventDefault();
    if (busy) return;
    const address = openingAddress.value.trim();
    setBusy(true);
    notice.textContent = 'Checking the owner and opening result on Devnet…';
    try {
      const wallet=await cloud.connect();
      const {ids,pack:packId,receipt}=await cloud.claim(address,wallet);
      const pack=PACKS.find(p=>p.id===packId);
      selectPack(pack);
      showDraws(ids,packId);
      restore.open = false;
      await finishReceipt(receipt);
    } catch (error) {
      notice.textContent = error.message || 'Could not restore the pack.';
    } finally {
      setBusy(false);
    }
  });

  async function applyEntry(entry, fromPreview) {
    if (busy || !state || !entry || !equipAction(entry)) return;
    const backOnly = !entry.standard && isActive(entry);
    const feedback = fromPreview ? previewNotice : notice;
    const card = entry.instance;
    setBusy(true);
    try {
      const wallet=await cloud.connect();
      await cloud.equip(card,entry.standard?null:card.id,wallet);
      feedback.textContent = backOnly ? 'Deck back updated to ' + styleName(entry) + '.' :
        card.cardKey + ' · Equipped: ' + styleName(entry) + '.';
      if (fromPreview && preview.open) closePreview.focus();
      else if (dialog.open && !preview.open && activeTab === 0) inspect.focus();
    } catch (error) {
      feedback.textContent = error.message || 'Could not change the card style.';
    } finally {
      setBusy(false);
    }
  }
  apply.addEventListener('click', () => applyEntry(chosenEntry(), false));
  previewEquip.addEventListener('click', () => applyEntry(previewEntry, true));

  function displaySide(front) {
    if (!previewEntry) return;
    faceSide.setAttribute('aria-pressed', String(front));
    backSide.setAttribute('aria-pressed', String(!front));
    const art = cardArt(previewEntry, front);
    art.classList.add('collection-preview-art');
    stage.setAttribute('aria-label', cardName(previewEntry.instance, true) + '. ' + (front ? 'Show card back' : 'Show card front'));
    stage.replaceChildren(art);
  }
  faceSide.addEventListener('click', () => displaySide(true));
  backSide.addEventListener('click', () => displaySide(false));
  stage.addEventListener('click', () => displaySide(faceSide.getAttribute('aria-pressed') !== 'true'));
  stage.addEventListener('pointermove', event => {
    if (reducedMotion.matches || event.pointerType === 'touch') return;
    const bounds = stage.getBoundingClientRect();
    if (!bounds.width || !bounds.height) return;
    const x = Math.max(0, Math.min(100, (event.clientX - bounds.left) * 100 / bounds.width));
    const y = Math.max(0, Math.min(100, (event.clientY - bounds.top) * 100 / bounds.height));
    stage.style.setProperty('--inspection-x', x.toFixed(1) + '%');
    stage.style.setProperty('--inspection-y', y.toFixed(1) + '%');
    stage.dataset.lit = 'true';
  });
  stage.addEventListener('pointerleave', () => { delete stage.dataset.lit; });

  function showPreview(entry, trigger) {
    if (!entry || preview.open) return;
    previewEntry = entry;
    previewOpener = trigger;
    delete stage.dataset.lit;
    preview.querySelector('#collection-preview-name').textContent = cardName(entry.instance);
    preview.querySelector('#collection-preview-finish').textContent = details(entry);
    showOrigin(preview.querySelector('.preview-proof'), entry);
    preview.dataset.rarity = entry.skin.rarity || 'standard';
    previewNotice.textContent = '';
    updateApplyButton(previewEquip, entry);
    displaySide(true);
    preview.showModal();
    faceSide.focus();
  }
  inspect.addEventListener('click', () => showPreview(chosenEntry(), inspect));
  closePreview.addEventListener('click', () => preview.close());
  preview.addEventListener('close', () => {
    previewEntry = null;
    if (!dialog.open) return;
    if (previewOpener?.isConnected) previewOpener.focus();
    else tabs[activeTab].focus();
  });
  preview.addEventListener('keydown', event => {
    if (event.key === 'Escape') event.stopPropagation();
  });
  dialog.addEventListener('cancel', event => {
    if (activeTab === 0 && inspectorKey) {
      event.preventDefault();
      returnToDeck();
    }
  });
  find('.collection-close').addEventListener('click', () => dialog.close());
  for (const sheet of [dialog, preview]) {
    sheet.addEventListener('click', event => {
      if (event.target !== sheet) return;
      const rect = sheet.getBoundingClientRect();
      if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) sheet.close();
    });
  }
  dialog.addEventListener('close', () => {
    finishReveal();
    packApproval?.abort();
    if (preview.open) preview.close();
    if (opener?.isConnected) opener.focus();
  });
  document.addEventListener('click', event => {
    const trigger = event.target.closest?.('[data-open-collection]');
    if (!trigger || dialog.open) return;
    event.preventDefault();
    opener = trigger;
    inspectorKey = null;
    inspector.hidden = true;
    overview.hidden = false;
    dialog.showModal();
    setTab(trigger.dataset.openCollection === 'packs' ? 1 : 0);
    reloadState();
    tabs[activeTab].focus();
  });
  window.addEventListener('keydown', event => {
    if (!dialog.open || !['1', '2', '3'].includes(event.key)) return;
    // Let the browser enter digits in a recovery address while shielding the table shortcuts.
    if (!event.target.closest?.('input[name="opening"]')) event.preventDefault();
    event.stopImmediatePropagation();
  }, true);
  window.addEventListener('storage', event => {
    if ((!event.key || [COLLECTION_STORAGE_KEY,'overdraw-collection-v2','overdraw-collection-v1'].includes(event.key)) && cloud.wallet) void cloud.migrate();
  });
  window.addEventListener('focus',reloadState);
  document.addEventListener('visibilitychange',()=>{ if (!document.hidden) reloadState(); });
  setInterval(()=>{ if (dialog.open && !document.hidden && !busy && cloud.wallet) reloadState(); },5000);
  applyState(cloud.state); updateAccount(null); reloadState();
}
