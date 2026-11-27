import {createHash, randomBytes} from 'node:crypto';
import {avatarMessage, avatarSessionDays, defaultAvatar, isAvatar} from './avatars.js';
import {isWalletAddress, validSignature} from './wallet-signature.js';

const fresh = () => randomBytes(32).toString('hex');
const digest = value => createHash('sha256').update(value).digest('hex');
const tokenLike = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
function fail(status, message) { throw Object.assign(new Error(message), {status}); }

export function createAvatarProfile(db, transaction, now) {
  transaction(() => {
    db.exec(`CREATE TABLE IF NOT EXISTS wallet_avatars (wallet TEXT PRIMARY KEY, avatar TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS avatar_authorizations (
        id TEXT PRIMARY KEY, wallet TEXT NOT NULL, host TEXT NOT NULL, kind TEXT NOT NULL, expires INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS avatar_auth_expiry ON avatar_authorizations(kind,expires);`);
    if (!db.prepare('PRAGMA table_info(wallet_avatars)').all().some(row => row.name === 'saved_in_profile')) {
      db.exec('ALTER TABLE wallet_avatars ADD COLUMN saved_in_profile INTEGER NOT NULL DEFAULT 0');
    }
  });
  const read = db.prepare('SELECT avatar FROM wallet_avatars WHERE wallet=?');
  const put = db.prepare(`INSERT INTO wallet_avatars(wallet,avatar,saved_in_profile) VALUES (?,?,1)
    ON CONFLICT(wallet) DO UPDATE SET avatar=excluded.avatar, saved_in_profile=1`);
  const legacy = db.prepare(`INSERT INTO wallet_avatars(wallet,avatar) VALUES (?,?)
    ON CONFLICT(wallet) DO UPDATE SET avatar=excluded.avatar WHERE wallet_avatars.saved_in_profile=0`);
  const issue = db.prepare('INSERT INTO avatar_authorizations(id,wallet,host,kind,expires) VALUES (?,?,?,?,?)');
  const has = db.prepare('SELECT 1 FROM avatar_authorizations WHERE id=? AND wallet=? AND host=? AND kind=? AND expires>?');
  const remove = db.prepare('DELETE FROM avatar_authorizations WHERE id=?');
  function current(wallet) {
    if (!isWalletAddress(wallet)) fail(400, 'Invalid wallet address.');
    return {avatar: read.get(wallet)?.avatar ?? null};
  }
  function seat(wallet, avatar) {
    // Clients from the previous release sent their choice with a signed search.
    if (avatar === undefined) return current(wallet).avatar ?? defaultAvatar;
    legacy.run(wallet, avatar);
    return avatar;
  }
  function save({wallet, avatar, nonce, signature}, {host, token, collectionWallet}) {
    if (!isWalletAddress(wallet) || !isAvatar(avatar)) fail(400, 'Choose a wallet and an available avatar.');
    return transaction(() => {
      const time = now();
      const result = {wallet, avatar};
      if (nonce !== undefined || signature !== undefined) {
        if (!tokenLike(nonce) || !has.get(digest(nonce), wallet, host, 'challenge', time) ||
            !validSignature(wallet, signature, avatarMessage(host, wallet, nonce, avatar))) {
          fail(403, 'Avatar confirmation expired or did not match. Try saving again.');
        }
        remove.run(digest(nonce));
        result.session = fresh();
        issue.run(digest(result.session), wallet, host, 'session', time + avatarSessionDays * 86400000);
      } else if (collectionWallet !== wallet && !(tokenLike(token) && has.get(digest(token), wallet, host, 'session', time))) {
        db.prepare('DELETE FROM avatar_authorizations WHERE expires<=?').run(time);
        if (db.prepare("SELECT count(*) AS count FROM avatar_authorizations WHERE kind='challenge'").get().count >= 4096)
          fail(429, 'Please try saving your avatar again shortly.');
        const challenge = fresh();
        issue.run(digest(challenge), wallet, host, 'challenge', time + 300000);
        return {nonce: challenge};
      }
      put.run(wallet, avatar);
      return result;
    });
  }
  return {current, seat, save};
}
