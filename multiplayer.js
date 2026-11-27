import {DatabaseSync} from 'node:sqlite';
import {createHash, randomBytes, randomInt} from 'node:crypto';
import {mkdirSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {validSignature, isWalletAddress as address} from './wallet-signature.js';
import {abilities} from './abilities.js';
import {defaultAvatar,isAvatar} from './avatars.js';
import {createAvatarProfile} from './avatar-profile.js';
import {applyRoundAction, createRoundGame, roundAudit, roundView, SWAPS_PER_DUEL} from './blitz-round-engine.js';
import {roundCommitment, shuffleRound, ROUND_ALGORITHM} from './blitz-shuffle.js';
import {readVerifiedOpening,createDealReader} from './blitz-client.js';
import {walletMessage,roomMessage,roomAlphabet,roomCode} from './multiplayer-message.js';
import {createLeaderboard} from './leaderboard-store.js';
import {createWagerStore} from './wager-store.js';
import {createWagerRpc} from './wager-rpc.js';
import {COIN,REFUND_SECONDS,validStake} from './wager.js';

const hex = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const random = () => randomBytes(32).toString('hex');
const digest = value => createHash('sha256').update(value).digest('hex');
const day = 86400000;
const roomGrace = 90000, disconnectGrace = 300000;
const terminal = room => ['ended','finished'].includes(room.phase);
function fail(status, message) { throw Object.assign(new Error(message), {status}); }
function first(room) { return (room.number - 1) % 2; }
function role(room, seat) { return seat === first(room) ? 'player' : 'bot'; }

function startRound(room) {
  const opener = first(room);
  const [one,two] = [room.players[opener],room.players[1-opener]];
  const options = {mode:'pvp', matchId:room.id, number:room.number, amount:room.amount,
    firstWallet:one.wallet, secondWallet:two.wallet, playerAbility:one.ability, botAbility:two.ability,
    ...(room.currency===COIN?{currency:COIN}:{})};
  const previous = room.round;
  if (room.swapsPerDuel !== undefined) {
    // The opener rotates each round. Carry the remaining exchanges with their wallet.
    options.swapsAtStart = [one, two].map(({wallet}) =>
      previous ? previous.game[wallet === previous.options.firstWallet ? 'player' : 'bot'].swaps : room.swapsPerDuel);
  }
  const id = random(), secret = random();
  room.round = {id, secret, options, commitment:roundCommitment(id, secret, options, one.wallet), actions:[]};
  room.ready = [false,false];
  room.phase = 'deal';
}
function transcript(round) {
  return {algorithm:ROUND_ALGORITHM, ...round.vrf, id:round.id, secret:round.secret, draws:roundAudit(round.game),
    duel:{algorithm:'overdraw-pvp-v1', options:round.options, actions:round.actions,
      winner:round.game.winner, roundValue:round.game.roundValue}};
}
export function createMatchmaker({directory = process.env.OVERDRAW_ROUNDS_DIR || path.join(tmpdir(), 'overdraw-blitz-rounds-v1'),
  now = Date.now, verifyOpening = readVerifiedOpening, readDeals=createDealReader(), wagerRpc, background=true} = {}) {
  mkdirSync(directory, {recursive:true, mode:0o700});
  const db = new DatabaseSync(path.join(directory,'multiplayer.sqlite'));
  db.exec(`PRAGMA busy_timeout=4000; PRAGMA journal_mode=WAL;
    CREATE TABLE IF NOT EXISTS seats (id TEXT PRIMARY KEY, profile TEXT NOT NULL, amount INTEGER NOT NULL,
      ability TEXT NOT NULL, joined INTEGER NOT NULL, seen INTEGER NOT NULL, room TEXT, seat INTEGER);
    CREATE INDEX IF NOT EXISTS waiting ON seats(room, amount, joined);
    CREATE TABLE IF NOT EXISTS queue_challenges(id TEXT PRIMARY KEY, wallet TEXT NOT NULL, host TEXT NOT NULL, nonce TEXT NOT NULL, expires INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS queue_expiry ON queue_challenges(expires);
    CREATE TABLE IF NOT EXISTS rooms (id TEXT PRIMARY KEY, data TEXT NOT NULL, updated INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS proofs (id TEXT PRIMARY KEY, data TEXT NOT NULL, created INTEGER NOT NULL);`);
  const sql = text => db.prepare(text);
  function newRoomCode() {
    let code;
    do {
      code=Array.from({length:6},()=>roomAlphabet[randomInt(roomAlphabet.length)]).join('');
    } while (sql("SELECT 1 FROM seats WHERE room_mode='create' AND room_code=?").get(code));
    return code;
  }
  transaction(()=>{
    const columns=sql('PRAGMA table_info(seats)').all().map(row=>row.name);
    if (!columns.includes('avatar')) db.exec('ALTER TABLE seats ADD COLUMN avatar TEXT');
    if (!columns.includes('currency')) db.exec("ALTER TABLE seats ADD COLUMN currency TEXT NOT NULL DEFAULT 'points'");
    if (!columns.includes('wallet')) {
      db.exec(`ALTER TABLE seats ADD COLUMN wallet TEXT;
        UPDATE seats SET wallet=(SELECT json_extract(rooms.data,'$.players[' || seats.seat || '].wallet') FROM rooms WHERE rooms.id=seats.room)
          WHERE room IS NOT NULL;
        CREATE INDEX seats_wallet ON seats(wallet,seen);`);
    }
    if (!columns.includes('room_code')) db.exec('ALTER TABLE seats ADD COLUMN room_code TEXT');
    if (!columns.includes('room_mode')) db.exec('ALTER TABLE seats ADD COLUMN room_mode TEXT');
    db.exec("CREATE UNIQUE INDEX IF NOT EXISTS host_codes ON seats(room_code) WHERE room_mode='create'");
    const legacy=sql('SELECT id FROM seats WHERE room IS NULL AND currency=? AND wallet IS NOT NULL AND room_code IS NULL AND seen>=?').all(COIN,now()-roomGrace);
    const migrate=sql("UPDATE seats SET room_mode='create', room_code=? WHERE id=?");
    for (const seat of legacy) migrate.run(newRoomCode(),seat.id);
  });
  const loadSeat = id => sql('SELECT * FROM seats WHERE id=?').get(id);
  const loadRoom = id => JSON.parse(sql('SELECT data FROM rooms WHERE id=?').get(id).data);
  function save(room) {
    room.version++;
    room.progressAt=now();
    if (room.currency===COIN && terminal(room)) {
      const winner=room.phase==='finished'?room.wins.findIndex(n=>n>=3):room.forfeitWinner;
      wagers.decide(room.id,winner===0?'first':winner===1?'second':'refund');
    }
    sql('INSERT OR REPLACE INTO rooms VALUES (?,?,?)').run(room.id, JSON.stringify(room), now());
  }
  function transaction(fn,mode='IMMEDIATE') {
    db.exec('BEGIN '+mode);
    try { const result=fn(); db.exec('COMMIT'); return result; }
    catch (error) { db.exec('ROLLBACK'); throw error; }
  }
  const leaderboard=createLeaderboard(db);
  const avatarProfile=createAvatarProfile(db,transaction,now);
  transaction(leaderboard.importHistory);
  const rpc=wagerRpc || createWagerRpc(directory);
  const wagers=createWagerStore(db,transaction,rpc,now,leaderboard.recordPaidWin);
  function end(room,reason,forfeitWinner) {
    room.phase='ended';room.reason=reason;
    if (forfeitWinner!==undefined) room.forfeitWinner=forfeitWinner;
    save(room);
  }
  function maintain(room) {
    if (terminal(room)) return;
    if (room.currency===COIN && room.phase==='wallets') {
      end(room,'Connect your wallet and choose a room. This duel had no funded stakes.');
      return;
    }
    const seats=sql('SELECT seat,seen FROM seats WHERE room=? ORDER BY seat').all(room.id);
    const offline=[0,1].map(i=>!seats[i] || seats[i].seen<now()-disconnectGrace);
    const coin=room.currency===COIN;
    const playing=coin && (room.number>1 || Boolean(room.round?.game));
    if (offline.some(Boolean)) {
      const single=offline[0]!==offline[1];
      end(room,playing && single?'A player disconnected for five minutes and forfeited the duel.':
        coin?'The duel was cancelled. Funded stakes are returned.':'A player disconnected. Both bets are returned.',
        playing && single?(offline[0]?1:0):undefined);
      return;
    }
    if (!coin) return;
    const w=wagers.read(room.id);
    if (!w) return;
    const clock=Math.floor(now()/1000);
    if (clock>=w.terms.fundBy+REFUND_SECONDS || w.stage==='refunded') {
      end(room,'The escrow deadline passed. Both stakes are returned.');return;
    }
    if (room.phase==='funding') {
      if (w.stage==='locked' && !w.decision) {startRound(room);save(room);}
      else if (w.stage==='void' || (w.stage==='collecting' && clock>=w.terms.fundBy)) end(room,'The stake request expired.');
      return;
    }
    if (now()-room.progressAt<disconnectGrace) return;
    let late;
    if (room.phase==='playing') late=room.round.game.turn==='player'?first(room):1-first(room);
    if (room.phase==='deal' && room.number>1 && !room.round.requestedOpening) late=first(room);
    if (room.phase==='between' && room.ready[0]!==room.ready[1]) late=room.ready[0]?1:0;
    end(room,late===undefined?'The duel timed out. Both stakes are returned.':'The move timed out and the opponent wins the duel.',
      late===undefined?undefined:1-late);
  }
  function dealTerms(round) {
    return {kind:2,cluster:'devnet',wallet:round.options.firstWallet,nonce:round.id,commitment:round.commitment};
  }
  function applyReceipt(room,opening,proof) {
    const round=room.round,expected=dealTerms(round);
    if (!proof || proof.opening!==opening || !hex(proof.seed) || !address(proof.programId) ||
        Object.entries(expected).some(([k,v])=>proof[k]!==v)) fail(409,'The receipt does not match this duel.');
    round.vrf={...expected,opening,seed:proof.seed,programId:proof.programId};
    round.game=createRoundGame(shuffleRound(round.id,round.secret,proof.seed),round.options);
    room.phase='playing';
  }
  let checkingDeals;
  async function checkOpenings(rooms) {
    for (let i=0;i<rooms.length;i+=100) {
      const batch=rooms.slice(i,i+100);
      const results=await readDeals(batch.map(room=>dealTerms(room.round)));
      transaction(()=>{
        results.forEach((entry,n)=>{
          if (!entry) return;
          const previous=batch[n],room=loadRoom(previous.id);
          if (room?.phase!=='deal' || room.round.id!==previous.round.id) return;
          if (entry.proof) applyReceipt(room,entry.opening,entry.proof);
          else if (room.round.requestedOpening!==entry.opening) room.round.requestedOpening=entry.opening;
          else return;
          save(room);
        });
      });
    }
  }
  function tick() {
    const deals=transaction(()=>{
      const active=sql(`SELECT r.data FROM rooms r JOIN coin_escrows e ON e.id=r.id
        WHERE e.stage IN ('collecting','submitted','locked') AND json_extract(r.data,'$.phase') NOT IN ('ended','finished')`).all();
      const rooms=active.map(row=>JSON.parse(row.data));
      rooms.forEach(maintain);
      return rooms.filter(room=>room.phase==='deal');
    });
    if (!checkingDeals && deals.length) {
      checkingDeals=checkOpenings(deals).catch(error=>console.warn('Devnet deal check',error.message)).finally(()=>{checkingDeals=null;});
    }
    return Promise.all([wagers.pump(),checkingDeals]);
  }
  const timer=background?setInterval(()=>{try {void tick();} catch(error){console.warn('Escrow maintenance',error.message);}},3500):null;
  timer?.unref();
  let lastCleanup = -Infinity;
  function clean() {
    if (now()-lastCleanup < 60000) return;
    sql('DELETE FROM seats WHERE room IS NULL AND seen < ?').run(now()-roomGrace);
    const expired="updated < ? AND NOT EXISTS (SELECT 1 FROM coin_escrows e WHERE e.id=rooms.id AND e.stage NOT IN ('paid','refunded','void'))";
    sql('DELETE FROM seats WHERE room IN (SELECT id FROM rooms WHERE '+expired+')').run(now()-day);
    sql('DELETE FROM rooms WHERE '+expired).run(now()-day);
    sql('DELETE FROM proofs WHERE created < ?').run(now()-7*day);
    lastCleanup=now();
  }
  function session(token) {
    if (!hex(token)) fail(403, 'Invalid player session.');
    const seat = loadSeat(digest(token));
    if (!seat) fail(410, 'This room session has ended. Return to the lobby.');
    const room = seat.room ? loadRoom(seat.room) : null;
    if (room) maintain(room);
    if (!room && !seat.wallet) fail(410,'Connect your wallet and choose a room.');
    if (!room && seat.currency!==COIN) fail(410,'Refresh the game to use Devnet SOL stakes.');
    if (!room && seat.seen < now()-roomGrace) fail(410, 'Your room closed while you were offline.');
    if (seat.seen < now()-3000) sql('UPDATE seats SET seen=? WHERE id=?').run(now(),seat.id);
    return {seat,room};
  }
  function snapshot({seat,room}) {
    if (!room) return {phase:'waiting', roomCode:seat.room_code, amount:seat.amount, ability:seat.ability,currency:seat.currency,wallet:seat.wallet,avatar:seat.avatar ?? defaultAvatar};
    const me=seat.seat, them=1-me, mine=room.players[me], other=room.players[them];
    const result={phase:room.phase, matchId:room.id, version:room.version, amount:room.amount, number:room.number,
      ability:mine.ability, opponentAbility:other.ability, wallet:mine.wallet, opponentWallet:other.wallet,
      avatar:mine.avatar ?? defaultAvatar, opponentAvatar:other.avatar ?? defaultAvatar,
      wins:{player:room.wins[me], bot:room.wins[them]}, ready:room.ready[me], opponentReady:room.ready[them]};
    if (seat.room_code) result.roomCode=seat.room_code;
    if (room.currency===COIN) {result.currency=COIN;result.wager=wagers.view(wagers.read(room.id));}
    if (room.phase==='wallets' && !mine.wallet) result.challenge=mine.challenge;
    if (room.phase==='ended') {
      result.reason=room.reason;
      if (room.forfeitWinner===0 || room.forfeitWinner===1) result.outcome=room.forfeitWinner===me?'player':'bot';
      return result;
    }
    const r=room.round;
    if (r) {
      result.round={id:r.id, commitment:r.commitment, signer:r.options.firstWallet, role:role(room,me), opening:r.vrf?.opening || r.requestedOpening || null};
      result.round.swapScope = r.options.swapsAtStart ? 'duel' : 'round';
      if (r.game) result.view=roundView(r.game,result.round.role);
    }
    return result;
  }
  function current(token) {
    return snapshot(session(token));
  }
  const openHosts="room_mode='create' AND room IS NULL AND seen>=?";
  function openRooms(code=null) {
    if (code!==null && !roomCode(code)) fail(400,'Enter the six-character room code.');
    const fields='SELECT room_code AS code,amount,currency,COALESCE(avatar,?) AS avatar FROM seats WHERE '+openHosts;
    const since=now()-roomGrace;
    const rooms=code===null ? sql(fields+' ORDER BY joined DESC,rowid DESC LIMIT 100').all(defaultAvatar,since)
      : sql(fields+' AND room_code=?').all(defaultAvatar,since,roomCode(code));
    return {rooms};
  }
  function seatGuest(hostSeat,guest) {
    const players=[hostSeat,guest];
    const room={id:random(),amount:hostSeat.amount,currency:hostSeat.currency,version:0,number:1,wins:[0,0],ready:[false,false],phase:'funding',
      swapsPerDuel:SWAPS_PER_DUEL,players:players.map(p=>({ability:p.ability,wallet:p.wallet,avatar:p.avatar ?? defaultAvatar}))};
    wagers.create(room);
    save(room);
    const assign=sql('UPDATE seats SET room=?,seat=? WHERE id=?');
    players.forEach((p,i)=>assign.run(room.id,i,p.id));
  }
  function challenge({token,wallet},host) {
    if (!hex(token) || !address(wallet) || !host) fail(400,'Connect a Solana wallet to take a seat.');
    return transaction(()=>{
      sql('DELETE FROM queue_challenges WHERE expires<=?').run(now());
      const id=digest(token);
      const prior=sql('SELECT * FROM queue_challenges WHERE id=?').get(id);
      if (prior) {
        if (prior.host!==host || prior.wallet!==wallet) fail(409,'This request belongs to a different wallet.');
        return {nonce:prior.nonce};
      }
      if (loadSeat(id)) fail(409,'This player already has a seat.');
      if (sql('SELECT COUNT(*) AS n FROM queue_challenges').get().n>=4096) fail(429,'Please try again shortly.');
      const nonce=random();
      sql('INSERT INTO queue_challenges VALUES (?,?,?,?,?)').run(id,wallet,host,nonce,now()+180000);
      return {nonce};
    });
  }
  async function join({token,profile,amount,ability,currency,wallet,nonce,signature,avatar,mode,code},host) {
    if (avatar!==undefined && !isAvatar(avatar)) fail(400,'Choose one of the available avatars.');
    if (!hex(token) || !hex(profile) || !validStake(amount) || typeof ability!=='string' || !Object.hasOwn(abilities,ability)) fail(400,'Invalid room settings.');
    if (currency!==COIN) fail(409,'Refresh the game to place a stake in Devnet SOL.');
    if (!address(wallet) || !hex(nonce) || typeof signature!=='string') fail(403,'Connect your wallet and sign to take a seat.');
    const id=digest(token), identity=digest(profile);
    function existing() {
      const seat=loadSeat(id);
      if (!seat) return null;
      if (seat.wallet!==wallet || seat.profile!==identity || seat.currency!==currency || seat.amount!==amount || seat.ability!==ability ||
          (avatar!==undefined && seat.avatar!==avatar) || (mode!==undefined && (seat.room_mode!==mode || (mode==='join' && seat.room_code!==code))))
        fail(409,'This request belongs to a different room or player.');
      return current(token);
    }
    function verifyChallenge() {
      const row=sql('SELECT * FROM queue_challenges WHERE id=?').get(id);
      if (!row || row.expires<=now()) fail(410,'Your wallet confirmation expired. Return to the lobby.');
      if (row.host!==host || row.wallet!==wallet || row.nonce!==nonce) fail(403,'This wallet confirmation does not match this request.');
    }
    const old=transaction(existing);
    if (old) return old;
    if (mode!=='create' && mode!=='join') fail(409,'Refresh the game to create or join a room.');
    if (mode==='join' ? !roomCode(code) || code!==roomCode(code) : code!=null)
      fail(400,'Choose a valid room.');
    verifyChallenge();
    if (!validSignature(wallet,signature,roomMessage(host,wallet,nonce,amount,ability,mode,code,avatar))) fail(403,'The wallet signature could not be verified.');
    let balance;
    try { balance=await rpc.balance(wallet); }
    catch { fail(503,'Could not verify the wallet balance on Solana Devnet. Try again.'); }
    if (!Number.isSafeInteger(balance) || balance<amount) fail(409,'The stake exceeds your Devnet wallet balance.');
    return transaction(()=>{
      const currentSeat=existing();
      if (currentSeat) return currentSeat;
      verifyChallenge();
      clean();
      let hostSeat;
      if (mode==='join') {
        hostSeat=sql('SELECT * FROM seats WHERE '+openHosts+' AND room_code=?').get(now()-roomGrace,code);
        if (!hostSeat) fail(409,'This room is full or closed. Choose another room.');
        if (hostSeat.wallet===wallet || hostSeat.profile===identity) fail(409,'You cannot join your own room.');
        if (hostSeat.amount!==amount) fail(409,'The signed stake does not match this room.');
      }
      const duplicate=sql('SELECT * FROM seats WHERE (profile=? OR wallet=?) AND seen>=?').all(identity,wallet,now()-disconnectGrace)
        .some(s=>s.room ? !terminal(loadRoom(s.room)) : s.wallet && s.currency===COIN && s.seen>=now()-roomGrace);
      if (duplicate) fail(409,'This wallet or browser already has an open room or duel.');
      if (mode==='create' && sql('SELECT count(*) AS n FROM seats WHERE '+openHosts).get(now()-roomGrace).n>=2048)
        fail(503,'The room list is full. Try again shortly.');
      sql('DELETE FROM queue_challenges WHERE id=?').run(id);
      sql('INSERT INTO seats(id,profile,amount,ability,joined,seen,currency,wallet,avatar,room_mode,room_code) VALUES (?,?,?,?,?,?,?,?,?,?,?)')
        .run(id,identity,amount,ability,now(),now(),COIN,wallet,avatarProfile.seat(wallet,avatar),mode,hostSeat?.room_code ?? newRoomCode());
      if (hostSeat) seatGuest(hostSeat,loadSeat(id));
      return current(token);
    });
  }
  function update(input, change) {
    return transaction(() => {
      const ctx=session(input.token);
      if (input.matchId && ctx.room?.id!==input.matchId) fail(409,'This request belongs to a different duel.');
      if (change(ctx)) save(ctx.room);
      return snapshot(ctx);
    });
  }
  function wallet(input) {
    return update(input,({seat,room})=>{
      if (!room || room.id!==input.matchId) fail(409,'Wait for a second player before connecting.');
      const mine=room.players[seat.seat];
      if (mine.wallet===input.wallet && mine.wallet) return false;
      if (room.phase!=='wallets' || mine.wallet) fail(409,'This seat is already linked.');
      if (room.players[1-seat.seat].wallet===input.wallet) fail(409,'Each player needs a different wallet.');
      if (!validSignature(input.wallet,input.signature,walletMessage(room.id,mine.challenge,input.wallet))) fail(403,'The wallet signature could not be verified.');
      mine.wallet=input.wallet;
      if (room.players.every(p=>p.wallet)) {
        if (room.currency===COIN) {wagers.create(room);room.phase='funding';}
        else startRound(room);
      }
      return true;
    });
  }
  function checkDeal(ctx,input) {
    const {room,seat}=ctx;
    if (!room || room.id!==input.matchId || room.round?.id!==input.roundId || room.phase==='ended') fail(409,'This deal is no longer current.');
    if (role(room,seat.seat)!=='player') fail(403,'Your opponent signs this deal.');
    if (!address(input.opening)) fail(400,'Invalid Devnet opening.');
    if (room.round.vrf && room.round.vrf.opening!==input.opening) fail(409,'A different opening is already bound.');
    return room.round;
  }
  async function bind(input) {
    const ctx=transaction(()=>session(input.token));
    const round=checkDeal(ctx,input);
    if (round.vrf) return snapshot(ctx);
    const expected=dealTerms(round);
    let checked;
    try { checked=await verifyOpening(input.opening,expected); } catch { fail(409,'The Devnet receipt is not finalized yet. Retry this deal.'); }
    return update(input,ctx=>{
      const current=checkDeal(ctx,input);
      if (current.vrf) return false;
      applyReceipt(ctx.room,input.opening,checked);
      return true;
    });
  }
  function act(input) {
    return update(input,({seat,room})=>{
      if (!room || room.id!==input.matchId || room.round?.id!==input.roundId || !room.round.game || room.phase==='ended') fail(409,'This round is unavailable.');
      const r=room.round, who=role(room,seat.seat);
      const {revision,action,index,ability}=input;
      if (input.who!==undefined || !Number.isSafeInteger(revision) || revision<0 || !['play','stand','swap','ability'].includes(action)) fail(400,'Invalid player action.');
      const cmd={who,action,revision};
      if (['play','swap'].includes(action)) {
        if (!Number.isInteger(index) || index<0 || index>2) fail(400,'Select a card from your hand.');
        cmd.index=index;
      }
      if (action==='ability') {
        if (typeof ability!=='string' || !Object.hasOwn(abilities,ability)) fail(400,'Unknown ability.');
        cmd.id=ability;
      }
      if (revision<r.game.revision && JSON.stringify(r.actions[revision])===JSON.stringify(cmd)) return false;
      if (room.phase!=='playing') fail(409,'The round has ended.');
      applyRoundAction(r.game,cmd);
      r.actions.push(cmd);
      if (r.game.done) {
        if (r.game.winner!=='draw') room.wins[r.game.winner==='player'?first(room):1-first(room)]+=r.game.roundValue;
        room.phase=Math.max(...room.wins)>=3?'finished':'between';
        sql('INSERT INTO proofs VALUES (?,?,?)').run(r.id,JSON.stringify(transcript(r)),now());
        leaderboard.recordFinishedRoom(room);
      }
      return true;
    });
  }
  function ready(input) {
    return update(input,({room,seat})=>{
      if (!room || room.id!==input.matchId) fail(409,'This match has ended.');
      if (room.round?.id!==input.roundId || room.ready[seat.seat]) return false;
      if (room.phase!=='between') fail(409,'Finish the current round first.');
      room.ready[seat.seat]=true;
      if (room.ready.every(Boolean)) { room.number++; startRound(room); }
      return true;
    });
  }
  function leave(input) {
    return transaction(()=>{
      if (!hex(input.token)) fail(403,'Invalid player session.');
      const seat=loadSeat(digest(input.token));
      if (!seat) {
        sql('DELETE FROM queue_challenges WHERE id=?').run(digest(input.token));
        return {phase:'ended'};
      }
      if (!seat.room) sql('DELETE FROM seats WHERE id=?').run(seat.id);
      else {
        const room=loadRoom(seat.room);
        maintain(room);
        if (input.waitingOnly===true) return snapshot({seat,room});
        if (!terminal(room)) {
          const forfeit=room.currency===COIN && (room.number>1 || Boolean(room.round?.game));
          end(room,forfeit?'A player left and forfeited the duel.':room.currency===COIN?'The duel was cancelled before play.':'A player left the duel. Both bets are returned.',
            forfeit?1-seat.seat:undefined);
        }
        return snapshot({seat,room});
      }
      return {phase:'ended'};
    });
  }
  function proof(id) {
    const row=hex(id) && sql('SELECT data FROM proofs WHERE id=? AND created>=?').get(id,now()-7*day);
    if (!row) fail(404,'The transcript will be available when the round is complete.');
    return JSON.parse(row.data);
  }
  function fundingSeat(input) {
    const ctx=session(input.token);
    if (!ctx.room || ctx.room.id!==input.matchId || ctx.room.phase!=='funding') fail(409,'This stake request is no longer open.');
    return ctx;
  }
  async function offer(input) {
    transaction(()=>fundingSeat(input));
    try {return await wagers.prepare(input.matchId,input.format);}
    catch(error){if(error.status)throw error;fail(503,'Could not prepare the Devnet stake. Please retry.');}
  }
  async function stake(input) {
    function getStakeContext() {
      const ctx=session(input.token);
      if (!ctx.room || ctx.room.id!==input.matchId) fail(409,'This stake request is no longer open.');
      const w=wagers.read(input.matchId);
      if (w?.stage!=='collecting' && w?.offer?.blockhash===input.blockhash &&
          typeof input.signature==='string' && w?.signatures[ctx.seat.seat]===input.signature) return {ctx,accepted:true};
      if (ctx.room.phase!=='funding' || !w?.offer || w.offer.blockhash!==input.blockhash)
        fail(409,'This stake request has ended. Return to the room to see the current stake.');
      return {ctx,accepted:false};
    }
    const receipt=transaction(()=>{
      const {ctx,accepted}=getStakeContext();
      return accepted?snapshot(ctx):null;
    });
    if (receipt) return receipt;
    let height;
    try {height=await rpc.height('confirmed');}
    catch {fail(503,'Could not reach Solana Devnet to record the signature.');}
    return transaction(()=>{
      const {ctx,accepted}=getStakeContext();
      if (!accepted) wagers.sign(input.matchId,ctx.seat.seat,input.blockhash,input.signature,height);
      return snapshot(ctx);
    });
  }
  function publicWager(id) {
    const w=hex(id) && wagers.read(id);if(!w)fail(404,'Unknown escrow.');return wagers.view(w);
  }
  return {openRooms,challenge,join,state:input=>transaction(()=>current(input.token)),wallet,walletAvatar:avatarProfile.current,saveAvatar:avatarProfile.save,offer,stake,bind,act,ready,leave,proof,publicWager,wagerConfig:wagers.config,tick,
    leaderboard:currency=>transaction(currency===COIN?leaderboard.readCoins:leaderboard.read,'DEFERRED'),
    close(){clearInterval(timer);const pending=wagers.stop();if(pending || checkingDeals)return Promise.allSettled([pending,checkingDeals]).finally(()=>db.close());db.close();}};
}
