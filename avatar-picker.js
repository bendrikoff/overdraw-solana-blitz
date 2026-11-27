import {avatars, avatarMessage, defaultAvatar, isAvatar, paintAvatar} from './avatars.js';
import {connectedProfileWallet, connectProfileWallet, signWalletMessage} from './blitz-client.js';

const storagePrefix = 'overdraw-avatar:';
const storageKey = wallet => storagePrefix + (wallet || 'guest');
const memory = new Map();

function preference(wallet) {
  const key = storageKey(wallet);
  try {
    const saved = JSON.parse(localStorage.getItem(key));
    if (isAvatar(saved?.id)) return saved;
  } catch {}
  return memory.get(key);
}

function remember(wallet, id) {
  const key = storageKey(wallet), value = {id, pending: !wallet};
  memory.set(key, value);
  try { localStorage.setItem(key, JSON.stringify(value)); } catch {}
}

export async function saveWalletAvatar(wallet, avatar, assertCurrent, status) {
  async function submit(proof = {}) {
    assertCurrent();
    const response = await fetch('/api/collection/avatar', {
      method: 'POST', credentials: 'same-origin', cache: 'no-store',
      headers: {'Content-Type': 'application/json'}, body: JSON.stringify({wallet, avatar, ...proof}),
      signal: AbortSignal.timeout(12000)
    });
    const result = await response.json();
    if (!response.ok) throw Error(result.error || 'Could not save your avatar. Try again.');
    return result;
  }
  let result = await submit();
  if (result.nonce) {
    assertCurrent();
    if (!/^[a-f0-9]{64}$/.test(result.nonce)) throw Error('Invalid avatar confirmation. Try again.');
    status('Sign the message in your wallet. There is no fee.');
    const signature = await signWalletMessage(wallet, avatarMessage(location.host.toLowerCase(), wallet, result.nonce, avatar));
    status('Saving avatar…');
    result = await submit({nonce: result.nonce, signature});
  }
  if (result.wallet !== wallet || result.avatar !== avatar) throw Error('Could not confirm the saved avatar. Try again.');
  return result;
}

export function initAvatarPicker() {
  const dialog = document.getElementById('avatar-picker');
  const trigger = document.getElementById('choose-avatar');
  const options = document.getElementById('avatar-options');
  const form = document.getElementById('avatar-form');
  const apply = form.querySelector('[type=submit]');
  const localOnly = document.getElementById('use-guest-avatar');
  const note = document.getElementById('avatar-save-note');
  const feedback = document.getElementById('avatar-feedback');
  const portrait = trigger.querySelector('img');
  let wallet, reading, saving, feedbackTimer, lastRead = 0, edited = false;

  for (const [id, name] of Object.entries(avatars)) {
    const label = document.createElement('label');
    const radio = document.createElement('input');
    radio.type = 'radio';
    radio.name = 'avatar';
    radio.value = id;
    radio.setAttribute('aria-label', name);
    const face = document.createElement('img');
    face.alt = '';
    face.width = 128;
    face.height = 128;
    paintAvatar(face, id);
    const caption = document.createElement('span');
    caption.textContent = name;
    label.append(radio, face, caption);
    options.append(label);
  }

  function selected() { return preference(wallet)?.id || defaultAvatar; }
  function status(message) { note.textContent = message; }
  function help() {
    status(wallet ? 'This avatar will be saved to your wallet across devices.' : 'Connect your wallet to use this avatar on all your devices.');
  }
  function controls() {
    options.disabled = apply.disabled = Boolean(saving);
    localOnly.hidden = Boolean(wallet || saving);
    apply.textContent = saving ? 'Saving…' : wallet ? 'Save avatar' : 'Connect and save';
  }
  function draw() {
    const id = selected();
    paintAvatar(portrait, id);
    trigger.setAttribute('aria-label', 'Choose an avatar. Current avatar: ' + avatars[id]);
    if (dialog.open && !edited && !saving) form.elements.avatar.value = id;
  }
  function refresh(force = false) {
    const address = connectedProfileWallet();
    if (wallet !== address) {
      wallet = address;
      reading = null;
      lastRead = 0;
      feedback.textContent = '';
      if (dialog.open && (!saving || (saving.wallet && saving.wallet !== address))) dialog.close();
      controls();
    }
    draw();
    if (!address || saving || (!force && Date.now() - lastRead < 15000)) return;
    if (reading) return reading;
    lastRead = Date.now();
    const request = fetch('/api/matches/avatar?wallet=' + encodeURIComponent(address), {
      cache: 'no-store', signal: AbortSignal.timeout(5000)
    }).then(async response => {
      if (!response.ok) return;
      const {avatar} = await response.json();
      if (reading !== request || connectedProfileWallet() !== address) return;
      if (isAvatar(avatar)) remember(address, avatar);
      draw();
    }).catch(() => {}).finally(() => { if (reading === request) reading = null; });
    reading = request;
    return request;
  }
  trigger.addEventListener('click', () => {
    void refresh(true);
    edited = false;
    controls();
    help();
    form.elements.avatar.value = selected();
    dialog.showModal();
    options.querySelector(':checked').focus({preventScroll: true});
  });
  options.addEventListener('change', () => { edited = true; help(); });
  localOnly.addEventListener('click', () => {
    const id = form.elements.avatar.value;
    if (connectedProfileWallet() || saving || !isAvatar(id)) return;
    remember(null, id);
    dialog.close();
    draw();
  });
  form.addEventListener('submit', async event => {
    event.preventDefault();
    const id = form.elements.avatar.value;
    if (saving || !isAvatar(id)) return;
    if (wallet !== connectedProfileWallet()) { void refresh(true); return; }
    const attempt = {wallet};
    saving = attempt;
    reading = null;
    controls();
    status(wallet ? 'Saving avatar…' : 'Connect your wallet to save this avatar.');
    function assertCurrent() {
      if (saving !== attempt || !dialog.open || connectedProfileWallet() !== attempt.wallet)
        throw Error('Your wallet changed. Choose the avatar again.');
    }
    try {
      attempt.wallet ||= await connectProfileWallet();
      assertCurrent();
      void refresh();
      const saved = await saveWalletAvatar(attempt.wallet, id, assertCurrent, message => {
        if (saving === attempt && dialog.open) status(message);
      });
      assertCurrent();
      wallet = saved.wallet;
      remember(wallet, saved.avatar);
      lastRead = Date.now();
      dialog.close();
      draw();
      feedback.textContent = avatars[id] + ' saved to your wallet.';
      clearTimeout(feedbackTimer);
      feedbackTimer = setTimeout(() => { feedback.textContent = ''; }, 5000);
    } catch (error) {
      if (saving === attempt && dialog.open) status(error.code === 4001 ? 'Signature cancelled. Try again to save your avatar.' : error.message);
    } finally {
      if (saving === attempt) { saving = null; controls(); }
    }
  });
  document.getElementById('close-avatar').onclick = () => dialog.close();
  dialog.addEventListener('close', () => {
    saving = null;
    edited = false;
    controls();
  });
  window.addEventListener('overdraw:duel-wallet', () => { void refresh(true); });
  window.addEventListener('storage', event => {
    if (event.key?.startsWith(storagePrefix)) draw();
  });
  function refreshLobby() {
    if (!document.hidden && document.getElementById('setup-dialog').open) void refresh(true);
  }
  window.addEventListener('focus', refreshLobby);
  window.addEventListener('online', refreshLobby);
  document.addEventListener('visibilitychange', refreshLobby);
  setInterval(refreshLobby, 15000);
  return {lobby: () => refresh(true)};
}
