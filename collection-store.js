import {DatabaseSync} from 'node:sqlite';
import {createHash, randomBytes} from 'node:crypto';
import {mkdirSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {COLLECTION, PACKS, cardKey, derivePackInstances, instance, packKind, packReceipt, snapshot} from './collection.js';
import {readVerifiedOpening} from './blitz-client.js';
import {isWalletAddress, validSignature} from './wallet-signature.js';
import {collectionMessage} from './multiplayer-message.js';

const random = () => randomBytes(32).toString('hex');
const hash = value => createHash('sha256').update(value).digest('hex');
const hex = value => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
const validId = value => typeof value === 'string' && /^od1-[0-9a-f]{64}$/.test(value);
const skins = new Set(COLLECTION.map(s => s.id));
const packs = new Map(PACKS.map(p => [p.id,p]));
export const sessionSeconds = 7 * 86400;
function fail(status,message) { throw Object.assign(new Error(message),{status}); }

export function createCollectionStore({directory = process.env.OVERDRAW_ROUNDS_DIR || path.join(tmpdir(),'overdraw-blitz-rounds-v1'),
  now = Date.now, verifyOpening = readVerifiedOpening} = {}) {
  mkdirSync(directory,{recursive:true,mode:0o700});
  const db = new DatabaseSync(path.join(directory,'collections.sqlite'));
  db.exec(`PRAGMA busy_timeout=4000; PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;
    CREATE TABLE IF NOT EXISTS accounts(wallet TEXT PRIMARY KEY, equipped TEXT, selection_priority INTEGER NOT NULL DEFAULT 0, revision INTEGER NOT NULL DEFAULT 1);
    CREATE TABLE IF NOT EXISTS cards(wallet TEXT NOT NULL REFERENCES accounts(wallet), id TEXT NOT NULL, face TEXT NOT NULL, data TEXT NOT NULL, PRIMARY KEY(wallet,id));
    CREATE TABLE IF NOT EXISTS styles(wallet TEXT NOT NULL REFERENCES accounts(wallet), face TEXT NOT NULL, id TEXT, priority INTEGER NOT NULL, PRIMARY KEY(wallet,face));
    CREATE TABLE IF NOT EXISTS openings(address TEXT PRIMARY KEY, wallet TEXT NOT NULL REFERENCES accounts(wallet), pack TEXT NOT NULL, receipt TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS archives(device TEXT PRIMARY KEY, wallet TEXT NOT NULL REFERENCES accounts(wallet));
    CREATE TABLE IF NOT EXISTS challenges(nonce TEXT PRIMARY KEY, wallet TEXT NOT NULL, host TEXT NOT NULL, expires INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS challenge_expiry ON challenges(expires);
    CREATE TABLE IF NOT EXISTS sessions(token TEXT PRIMARY KEY, wallet TEXT NOT NULL REFERENCES accounts(wallet), host TEXT NOT NULL, expires INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS session_expiry ON sessions(expires);`);
  const sql = query => db.prepare(query);
  const matchPrints = sql(`WITH selected(slot,id) AS (
    SELECT 'back',equipped FROM accounts WHERE wallet=?
    UNION ALL
    SELECT face,id FROM styles WHERE wallet=? AND face IN (SELECT value FROM json_each(?))
  )
  SELECT selected.slot,c.id,json_extract(c.data,'$.skinId') AS skinId,json_extract(c.data,'$.seed') AS seed
  FROM selected JOIN cards c ON c.wallet=? AND c.id=selected.id ORDER BY selected.slot`);

  function duelStyles(wallet, side) {
    // The match view already masks the other hand. Only look up faces visible to this seat.
    const styles = {back: null, faces: {}};
    if (!wallet) return styles;
    const visible = [...side.hand, ...side.table].filter(Boolean).map(card => cardKey(card.rank, card.suit));
    for (const {slot, id, skinId, seed} of matchPrints.all(wallet, wallet, JSON.stringify(visible), wallet)) {
      const print = {id, skinId, seed};
      if (slot === 'back') styles.back = print;
      else styles.faces[slot] = print;
    }
    return styles;
  }
  function transaction(fn) {
    db.exec('BEGIN IMMEDIATE');
    try { const value=fn(); db.exec('COMMIT'); return value; }
    catch (error) { db.exec('ROLLBACK'); throw error; }
  }
  function challenge(wallet,host) {
    if (!isWalletAddress(wallet)) fail(400,'Invalid wallet address.');
    return transaction(()=>{
      sql('DELETE FROM challenges WHERE expires<=?').run(now());
      sql('DELETE FROM sessions WHERE expires<=?').run(now());
      if (sql('SELECT COUNT(*) AS n FROM challenges').get().n >= 4096) fail(429,'Please retry the wallet connection shortly.');
      const nonce=random();
      sql('INSERT INTO challenges VALUES (?,?,?,?)').run(nonce,wallet,host,now()+300000);
      return {nonce};
    });
  }
  function session(token,host,expectedWallet) {
    const row=hex(token) && sql('SELECT wallet FROM sessions WHERE token=? AND host=? AND expires>?').get(hash(token),host,now());
    if (!row) fail(401,'Connect your wallet to sync your collection.');
    if (expectedWallet && row.wallet!==expectedWallet) fail(409,'Your wallet session changed. Reopen your collection.');
    return row.wallet;
  }
  function putCards(wallet,cards) {
    let changed=false;
    for (const card of cards) {
      const data=JSON.stringify(card);
      const added=sql('INSERT OR IGNORE INTO cards VALUES (?,?,?,?)').run(wallet,card.id,card.cardKey,data).changes;
      if (!added && card.vrf) {
        const old=sql('SELECT data FROM cards WHERE wallet=? AND id=?').get(wallet,card.id);
        if (!JSON.parse(old.data).vrf) {
          sql('UPDATE cards SET data=? WHERE wallet=? AND id=?').run(data,wallet,card.id); changed=true;
        }
      }
      if (added) {
        sql('INSERT OR IGNORE INTO styles VALUES (?,?,?,0)').run(wallet,card.cardKey,card.id);
        changed=true;
      }
    }
    return changed;
  }
  function login({wallet,nonce,signature,device,starter},host,oldToken) {
    if (!hex(nonce) || !isWalletAddress(wallet)) fail(400,'Invalid sign-in challenge.');
    return transaction(()=>{
      const row=sql('SELECT wallet,host,expires FROM challenges WHERE nonce=?').get(nonce);
      if (!row || row.expires<=now() || row.wallet!==wallet || row.host!==host ||
          !validSignature(wallet,signature,collectionMessage(host,wallet,nonce))) fail(403,'The wallet sign-in could not be verified.');
      sql('DELETE FROM challenges WHERE nonce=?').run(nonce);
      const fresh=sql('INSERT OR IGNORE INTO accounts(wallet) VALUES (?)').run(wallet).changes;
      const owner=hex(device) ? bindArchive(wallet,device) : false;
      if (fresh) {
        const seed=owner && hex(starter) ? starter : hash('overdraw-wallet-starter-v1\0'+wallet);
        const first=instance('classic',seed,'starter');
        putCards(wallet,[first]);
        sql('UPDATE accounts SET equipped=? WHERE wallet=?').run(first.id,wallet);
      }
      if (hex(oldToken)) sql('DELETE FROM sessions WHERE token=? AND host=?').run(hash(oldToken),host);
      const token=random();
      sql('INSERT INTO sessions VALUES (?,?,?,?)').run(hash(token),wallet,host,now()+sessionSeconds*1000);
      return {token,wallet};
    });
  }
  function logout(token,host,expectedWallet) {
    if (hex(token) && isWalletAddress(expectedWallet)) sql('DELETE FROM sessions WHERE token=? AND host=? AND wallet=?').run(hash(token),host,expectedWallet);
  }
  function bindArchive(wallet,device) {
    if (!hex(device)) fail(400,'Invalid browser archive.');
    const id=hash(device);
    sql('INSERT OR IGNORE INTO archives VALUES (?,?)').run(id,wallet);
    return sql('SELECT wallet FROM archives WHERE device=?').get(id).wallet===wallet;
  }
  const bump=wallet=>sql('UPDATE accounts SET revision=revision+1 WHERE wallet=?').run(wallet);
  function state(wallet,previousWallet,previousRevision) {
    // One read transaction keeps the revision, cards and styles together across workers.
    db.exec('BEGIN');
    try {
      const {equipped,revision}=sql('SELECT equipped,revision FROM accounts WHERE wallet=?').get(wallet);
      const result={wallet,revision};
      if (previousWallet!==wallet || previousRevision!==revision) {
        const cards=sql('SELECT data FROM cards WHERE wallet=? ORDER BY rowid').all(wallet).map(c=>JSON.parse(c.data));
        const styles=sql('SELECT face,id FROM styles WHERE wallet=?').all(wallet);
        result.state=snapshot(cards,equipped,Object.fromEntries(styles.map(s=>[s.face,s.id])));
      }
      db.exec('COMMIT'); return result;
    } catch(error) { db.exec('ROLLBACK'); throw error; }
  }
  async function claim(wallet,{opening}) {
    if (!isWalletAddress(opening)) fail(400,'Invalid Devnet opening address.');
    function previous() {
      const row=sql('SELECT wallet,pack,receipt FROM openings WHERE address=?').get(opening);
      if (row && row.wallet!==wallet) fail(403,'This pack belongs to another wallet.');
      return row;
    }
    let row=previous();
    if (!row) {
      let checked;
      try { checked=await verifyOpening(opening,{wallet,cluster:'devnet'},{evidence:true}); }
      catch { fail(409,'Could not verify this finalized pack for the connected wallet on Devnet.'); }
      const pack=PACKS.find(p=>packKind(p.id)===checked?.kind);
      if (!pack || checked.wallet!==wallet || checked.opening!==opening) fail(409,'This opening is not a pack for this wallet.');
      let proof;
      try { proof=packReceipt(pack.id,checked); } catch { fail(409,'Invalid Devnet pack receipt.'); }
      const cards=(await derivePackInstances(proof.seed,pack.id)).map(c=>({...c,vrf:proof}));
      transaction(()=>{
        if (previous()) return;
        sql('INSERT INTO openings VALUES (?,?,?,?)').run(opening,wallet,pack.id,JSON.stringify(proof));
        putCards(wallet,cards); bump(wallet);
      });
      row=previous();
    }
    const proof=JSON.parse(row.receipt);
    return {pack:row.pack,receipt:proof,ids:(await derivePackInstances(proof.seed,row.pack)).map(c=>c.id)};
  }
  function setStyle(wallet,face,id,priority) {
    const owner=id===null || (validId(id) && sql('SELECT face FROM cards WHERE wallet=? AND id=?').get(wallet,id)?.face===face);
    if (!owner) {
      if (priority===1) return false;
      fail(403,'This wallet does not own that style for this card.');
    }
    return sql(`INSERT INTO styles VALUES (?,?,?,?) ON CONFLICT(wallet,face) DO UPDATE SET id=excluded.id,priority=excluded.priority
      WHERE (excluded.priority=2 OR styles.priority<excluded.priority) AND (styles.id IS NOT excluded.id OR styles.priority<>excluded.priority)`).run(wallet,face,id,priority).changes>0;
  }
  function equip(wallet,{rank,suit,id}) {
    const face=cardKey(rank,suit);
    if (!face || (id!==null && !validId(id))) fail(400,'Invalid card style.');
    transaction(()=>{
      let changed=setStyle(wallet,face,id,2);
      if (id) changed=Boolean(sql('UPDATE accounts SET equipped=?,selection_priority=2 WHERE wallet=? AND (equipped IS NOT ? OR selection_priority<>2)').run(id,wallet,id).changes) || changed;
      if (changed) bump(wallet);
    });
    return {};
  }
  async function importLocal(wallet,{device,items}) {
    if (!hex(device) || !Array.isArray(items) || items.length>30) fail(400,'Invalid local collection batch.');
    if (!transaction(()=>bindArchive(wallet,device))) return {ownsArchive:false};
    // Historical cards already stored in SQLite remain owned. Browser seeds alone
    // are not proof of a purchase or authority to issue new cards for a wallet.
    const owned=sql('SELECT 1 FROM cards WHERE wallet=? AND id=?');
    let browserOnly=0;
    for (const item of items) {
      if (!item || !hex(item.seed)) fail(400,'Invalid card in the old browser archive.');
      if (item.type==='pack-card') {
        const pack=packs.get(item.pack);
        if (!pack || !hex(item.openingSeed) || !Number.isInteger(item.slot) || item.slot<0 || item.slot>=pack.count)
          fail(400,'Invalid archived pack card.');
        const card=(await derivePackInstances(item.openingSeed,pack.id))[item.slot];
        if (card.seed!==item.seed) fail(400,'The archived card does not match its pack slot.');
      } else if (!['starter','legacy'].includes(item.type) || !skins.has(item.skin) || (item.type==='starter' && item.skin!=='classic')) {
        fail(400,'Unknown card in the old browser archive.');
      }
      if (!owned.get(wallet,'od1-'+item.seed)) browserOnly++;
    }
    return {ownsArchive:true,browserOnly};
  }
  function importStyles(wallet,{device,styles,equipped}) {
    if (!hex(device) || !Array.isArray(styles) || styles.length>52) fail(400,'Invalid saved deck styles.');
    return transaction(()=>{
      const own=bindArchive(wallet,device);
      let changed=false;
      for (const entry of styles) {
        const face=cardKey(entry?.rank,entry?.suit);
        if (!face || (entry.id!==null && !validId(entry.id))) fail(400,'Invalid saved card style.');
        if (entry.id===null && !own) continue;
        if (setStyle(wallet,face,entry.id,1)) changed=true;
      }
      if (validId(equipped) && sql('SELECT 1 FROM cards WHERE wallet=? AND id=?').get(wallet,equipped)) {
        if (sql('UPDATE accounts SET equipped=?,selection_priority=1 WHERE wallet=? AND selection_priority=0').run(equipped,wallet).changes) changed=true;
      }
      if (changed) bump(wallet);
      return {ownsArchive:own};
    });
  }
  return {challenge,login,logout,session,state,claim,equip,importLocal,importStyles,duelStyles,close:()=>db.close()};
}
