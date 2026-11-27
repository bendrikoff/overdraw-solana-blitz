import {randomBytes, createHash, timingSafeEqual} from 'node:crypto';
import {mkdir, readFile, readdir, writeFile, link, unlink, rmdir, stat} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {ROUND_ALGORITHM, roundCommitment, shuffleRound} from './blitz-shuffle.js';
import {createRoundGame, applyRoundAction, roundView, roundAudit, roundOptions} from './blitz-round-engine.js';
import {abilities} from './abilities.js';

const hex32 = /^[a-f0-9]{64}$/;
const address = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const project = path.dirname(fileURLToPath(import.meta.url));
const lifetime = 24 * 60 * 60 * 1000;
const makeSecret = () => randomBytes(32).toString('hex');
const hashToken = token => createHash('sha256').update(token).digest('hex');
const validText = (value, pattern) => typeof value === 'string' && pattern.test(value);

class DealerError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}
function fail(status, message) { throw new DealerError(status, message); }

function authorized(state, token) {
  if (!validText(token, hex32) || !timingSafeEqual(Buffer.from(hashToken(token), 'hex'), Buffer.from(state.tokenHash, 'hex'))) {
    fail(403, 'Invalid deal access token.');
  }
}

function transcript(state) {
  const {id, secret, commitment} = state;
  const {opening, programId, wallet, nonce, seed} = state.vrf;
  const draws = state.version === 2 ? roundAudit(state.game) :
    shuffleRound(id, secret, seed).slice(0, state.next).map((card, index) => ({index, ...card}));
  const result = {algorithm:ROUND_ALGORITHM, cluster:'devnet', kind:2, id, secret, commitment, opening, programId, wallet, nonce, seed, draws};
  if (state.version === 2) result.duel = {algorithm:'overdraw-duel-v1', options:state.options, actions:state.actions,
    winner:state.game.winner, roundValue:state.game.roundValue};
  return result;
}

// Publish one complete revision atomically. Concurrent workers can never
// overwrite one another's draws or reveal; after EEXIST the operation is retried.
async function publish(dir, revision, value) {
  const temp = path.join(dir, 'tmp-' + makeSecret());
  try {
    await writeFile(temp, JSON.stringify(value), {flag:'wx', mode:0o600});
    await link(temp, path.join(dir, revision + '.json'));
    return true;
  } catch (error) {
    if (error.code === 'EEXIST') return false;
    throw error;
  } finally {
    await unlink(temp).catch(error => { if (error.code !== 'ENOENT') throw error; });
  }
}

async function latest(dir) {
  try {
    // Round rules cap the number of legal actions on a 52-card deck.
    const files = await readdir(dir);
    const revision = Math.max(-1, ...files.filter(name => /^\d{1,3}\.json$/.test(name)).map(name => parseInt(name, 10)));
    if (revision < 0) fail(404, 'Deal not found.');
    const state = JSON.parse(await readFile(path.join(dir, revision + '.json'), 'utf8'));
    return {revision, state};
  } catch (error) {
    if (error.code === 'ENOENT') fail(404, 'Deal not found or expired.');
    throw error;
  }
}

async function cleanExpired(root, id) {
  const dir = path.join(root, id);
  // Only the dealer's strictly named revision and scratch files are removable.
  for (const name of await readdir(dir)) {
    if (/^(?:\d{1,3}\.json|tmp-[0-9a-f]{64})$/.test(name)) {
      await unlink(path.join(dir, name)).catch(error => { if (error.code !== 'ENOENT') throw error; });
    }
  }
  await rmdir(dir).catch(error => { if (!['ENOENT','ENOTEMPTY'].includes(error.code)) throw error; });
}

export function createBlitzDealer({
  directory = process.env.OVERDRAW_ROUNDS_DIR || path.join(tmpdir(), 'overdraw-blitz-rounds-v1'),
  verifyOpening = async (opening, expected) => (await import('./blitz-client.js')).readVerifiedOpening(opening, expected),
  now = Date.now, maxRounds = 2048, ttl = lifetime
} = {}) {
  const root = path.resolve(directory);
  const relative = path.relative(project, root);
  if (!relative || (!relative.startsWith('..' + path.sep) && !path.isAbsolute(relative))) {
    throw new Error('Deal storage must be outside the website directory.');
  }
  let creates = Promise.resolve();
  let lastCleanup = -Infinity;
  async function capacity() {
    await mkdir(root, {recursive:true, mode:0o700});
    const ids = (await readdir(root, {withFileTypes:true})).filter(e => e.isDirectory() && hex32.test(e.name));
    let count = ids.length;
    if (now() - lastCleanup >= 60000 || count >= maxRounds) {
      for (const {name} of ids) {
        try {
          const folder = path.join(root, name);
          // New rounds have revision zero, including their absolute expiry.
          let expired;
          try { expired = JSON.parse(await readFile(path.join(folder, '0.json'), 'utf8')).expiresAt <= now(); }
          catch (error) {
            if (error.code !== 'ENOENT') throw error;
            expired = (await stat(folder)).mtimeMs < now() - ttl;
          }
          if (expired) { await cleanExpired(root, name); count--; }
        } catch (error) { if (error.code !== 'ENOENT') throw error; }
      }
      lastCleanup = now();
    }
    if (count >= maxRounds) fail(503, 'No capacity for new deals at the moment.');
  }

  async function create({wallet, playerAbility='eye', botAbility='seal', difficulty='normal'} = {}) {
    if (!validText(wallet,address)) fail(400, 'Provide a wallet address for the verified round.');
    let options;
    try { options = roundOptions({playerAbility,botAbility,difficulty}); }
    catch { fail(400, 'Invalid duel parameters.'); }
    const work = async () => {
      await capacity();
      const id = makeSecret(), token = makeSecret(), secret = makeSecret();
      const commitment = roundCommitment(id, secret, options, wallet);
      const expiresAt = now() + ttl;
      const state = {version:2,id,tokenHash:hashToken(token),secret,commitment,expectedWallet:wallet,
        expiresAt,options,game:null,vrf:null,revealed:false,actions:[]};
      const dir = path.join(root, id);
      await mkdir(dir, {mode:0o700});
      await publish(dir, 0, state);
      return {id, token, commitment, expiresAt};
    };
    const result = creates.then(work, work);
    creates = result.catch(() => {});
    return result;
  }

  async function change(id, operation) {
    if (!validText(id, hex32)) fail(404, 'Deal not found.');
    const dir = path.join(root, id);
    for (;;) {
      const {revision, state} = await latest(dir);
      if (state.expiresAt <= now()) fail(410, 'The stored deal has expired.');
      const {write, result} = await operation(state, dir);
      if (!write || await publish(dir, revision + 1, state)) return result;
    }
  }

  function current(state) {
    const view = roundView(state.game);
    return {revision:view.revision, view};
  }
  function requireCurrent(state) {
    if (state.version !== 2) fail(409, 'The rules for this saved duel have changed. Start a new round.');
  }

  function bind(id, {token, opening, programId}) {
    let checked;
    return change(id, async state => {
      authorized(state, token);
      requireCurrent(state);
      if (!validText(opening, address) || (programId !== undefined && !validText(programId,address))) fail(400, 'Invalid VRF account address.');
      if (state.vrf) {
        if (opening !== state.vrf.opening || (programId && programId !== state.vrf.programId)) fail(409, 'A different request is already assigned to this deal.');
      } else {
        const expected = {kind:2, nonce:id, commitment:state.commitment};
        if (state.expectedWallet) expected.wallet = state.expectedWallet;
        try { checked ??= await verifyOpening(opening, expected); }
        catch { fail(409, 'Could not verify the completed VRF request on Solana Devnet. Check the address and try again.'); }
        if (!checked || checked.opening !== opening || checked.kind !== 2 || checked.nonce !== id ||
            checked.commitment !== state.commitment || !validText(checked.seed,hex32) || !validText(checked.programId,address) ||
            !validText(checked.wallet,address) || (state.expectedWallet && checked.wallet !== state.expectedWallet) ||
            (programId && programId !== checked.programId) || checked.cluster !== 'devnet') fail(409, 'The VRF response belongs to a different deal.');
        state.vrf = {opening, programId:checked.programId, wallet:checked.wallet, nonce:id, seed:checked.seed};
        state.game = createRoundGame(shuffleRound(id, state.secret, checked.seed), state.options);
        return {write:true, result:{id, opening, ...current(state)}};
      }
      return {result:{id, opening, ...current(state)}};
    });
  }

  function getState(id, {token}) {
    return change(id, state => {
      authorized(state,token);
      requireCurrent(state);
      if (!state.game) fail(409, 'A completed VRF request is required first.');
      return {result:current(state)};
    });
  }

  function act(id, {token,revision,who,action,index,ability}) {
    return change(id, async (state,dir) => {
      authorized(state,token);
      requireCurrent(state);
      if (!state.game) fail(409, 'A completed VRF request is required first.');
      if (!Number.isSafeInteger(revision) || revision < 0 || revision > 200 ||
          !['player','bot'].includes(who) || !['play','swap','stand','ability','auto'].includes(action) ||
          (who === 'bot') !== (action === 'auto') ||
          (index !== undefined && (!Number.isSafeInteger(index) || index < 0 || index > 2)) ||
          (ability !== undefined && (action !== 'ability' || typeof ability !== 'string' || !Object.hasOwn(abilities,ability)))) {
        fail(400, 'Invalid action.');
      }
      const signature = JSON.stringify([revision,who,action,index ?? null,ability ?? null]);
      if (revision < state.game.revision) {
        // Revision zero was initialized in file 1 (bind). One committed action
        // always advances both the disk log and the public revision once.
        const original = JSON.parse(await readFile(path.join(dir,(revision + 2) + '.json'),'utf8'));
        if (original.lastAction === signature && original.game.revision === revision + 1) return {result:current(original)};
        fail(409, 'This move has already been applied. Refresh the round state.');
      }
      if (revision !== state.game.revision || state.revealed || state.game.done) fail(409, 'This move is no longer available.');
      const command = {who,action,revision};
      if (index !== undefined) command.index = index;
      if (ability !== undefined) command.id = ability;
      try { applyRoundAction(state.game, command); }
      catch { fail(409, 'This action is not available on this turn.'); }
      state.lastAction = signature;
      state.actions.push(command);
      return {write:true, result:current(state)};
    });
  }

  function reveal(id, {token}) {
    return change(id, state => {
      authorized(state, token);
      if (!state.revealed) {
        requireCurrent(state);
        if (!state.game?.done || !state.vrf) fail(409, 'The deal transcript will be available after the round ends.');
      }
      const write = !state.revealed;
      state.revealed = true;
      return {write, result:transcript(state)};
    });
  }
  function proof(id) {
    return change(id, state => {
      if (!state.revealed) fail(404, 'The deal transcript has not been published yet.');
      return {result:transcript(state)};
    });
  }
  return {create, bind, state:getState, act, reveal, proof};
}

let httpDealer;
export async function readJsonBody(req, limit = 2048) {
  if (!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] || '')) fail(415, 'Content type must be application/json.');
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) fail(413, 'Request too large.');
    chunks.push(Buffer.from(chunk));
  }
  try {
    const value = JSON.parse(Buffer.concat(chunks).toString());
    if (value !== null && typeof value === 'object' && !Array.isArray(value)) return value;
  } catch {}
  fail(400, 'Invalid JSON.');
}

export async function handleBlitzRound(req, res) {
  const pathname = (req.url || '').split('?')[0];
  if (pathname !== '/api/blitz/rounds' && !pathname.startsWith('/api/blitz/rounds/')) return false;
  const json = (status, payload) => {
    res.writeHead(status, {'Content-Type':'application/json; charset=utf-8', 'Cache-Control':'no-store', 'X-Content-Type-Options':'nosniff'});
    res.end(JSON.stringify(payload));
  };
  try {
    if (req.method === 'POST') fail(410, 'Solo deals have closed. Use Find player to start a multiplayer duel.');
    const match = /^\/api\/blitz\/rounds\/([a-f0-9]{64})\/proof$/.exec(pathname);
    if (!match) fail(404, 'This deal address does not exist.');
    if (req.method !== 'GET') fail(405, 'This method is not supported.');
    httpDealer ??= createBlitzDealer();
    json(200, await httpDealer.proof(match[1]));
  } catch (error) {
    json(error instanceof DealerError ? error.status : 500, {error:error instanceof DealerError ? error.message : 'Could not process the deal.'});
  }
  return true;
}
