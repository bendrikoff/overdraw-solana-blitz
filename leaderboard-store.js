import {isWalletAddress} from './wallet-signature.js';
import {COIN} from './wager.js';

// The matchmaker holds a write transaction when recording a win or importing history.
export function createLeaderboard(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS duel_results (
      match_id TEXT PRIMARY KEY, winner TEXT NOT NULL, points INTEGER NOT NULL, unranked_reason TEXT
    );
    CREATE TABLE IF NOT EXISTS player_totals (
      wallet TEXT PRIMARY KEY, wins INTEGER NOT NULL, winnings TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS most_wins ON player_totals
      (wins DESC, length(winnings) DESC, winnings DESC, wallet);
    CREATE INDEX IF NOT EXISTS most_points ON player_totals
      (length(winnings) DESC, winnings DESC, wins DESC, wallet);
    CREATE TABLE IF NOT EXISTS coin_wins (match_id TEXT PRIMARY KEY, wallet TEXT NOT NULL, lamports INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS coin_totals (wallet TEXT PRIMARY KEY, wins INTEGER NOT NULL, winnings TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS most_sol ON coin_totals (length(winnings) DESC,winnings DESC,wins DESC,wallet);
  `);
  const insertResult=db.prepare('INSERT INTO duel_results(match_id,winner,points) VALUES (?,?,?) ON CONFLICT(match_id) DO NOTHING');
  const totalFor=db.prepare('SELECT winnings FROM player_totals WHERE wallet=?');
  const updateTotal=db.prepare(`INSERT INTO player_totals VALUES (?,1,?)
    ON CONFLICT(wallet) DO UPDATE SET wins=wins+1, winnings=excluded.winnings`);
  function recordWin(matchId,wallet,points) {
    if (!insertResult.run(matchId,wallet,points).changes) return;
    // Lifetime winnings can exceed JavaScript's safe integer range.
    const total=BigInt(totalFor.get(wallet)?.winnings ?? '0')+BigInt(points);
    updateTotal.run(wallet,total.toString());
  }
  function recordFinishedRoom(room) {
    if (room.phase!=='finished' || room.currency===COIN) return;
    const winner=room.wins.findIndex(score=>score>=3);
    if (winner>=0 && room.wins[1-winner]<3) recordWin(room.id,room.players[winner].wallet,room.amount);
  }
  function importHistory() {
    const rooms=db.prepare(`SELECT data FROM rooms WHERE json_extract(data,'$.phase')='finished'
      AND NOT EXISTS (SELECT 1 FROM duel_results WHERE match_id=rooms.id)`).all();
    for (const room of rooms) recordFinishedRoom(JSON.parse(room.data));

    // Rooms expire earlier than round transcripts. Only a continuous run from
    // round one that reaches the match-winning score proves a finished duel.
    const rounds=db.prepare(`WITH history AS (
        SELECT json_extract(data,'$.duel.options.matchId') AS id,
          json_extract(data,'$.duel.options.number') AS round_no,
          json_extract(data,'$.duel.options.amount') AS amount,
          json_extract(data,'$.duel.options.firstWallet') AS opener,
          json_extract(data,'$.duel.options.secondWallet') AS peer,
          json_extract(data,'$.duel.winner') AS winner,
          json_extract(data,'$.duel.roundValue') AS value
        FROM proofs WHERE json_extract(data,'$.duel.algorithm')='overdraw-pvp-v1'
          AND json_extract(data,'$.duel.options.currency') IS NULL
      )
      SELECT * FROM history h WHERE NOT EXISTS (SELECT 1 FROM rooms WHERE id=h.id)
        AND NOT EXISTS (SELECT 1 FROM duel_results WHERE match_id=h.id)
      ORDER BY h.id,round_no`).all();
    let match;
    for (const row of rounds) {
      if (match?.id!==row.id) {
        match={id:row.id,amount:row.amount,players:[row.opener,row.peer],wins:[0,0],next:1,valid:
          isWalletAddress(row.opener) && isWalletAddress(row.peer) && row.opener!==row.peer &&
          Number.isSafeInteger(row.amount) && row.amount>=10};
      }
      if (!match.valid) continue;
      const opener=(match.next-1)%2;
      if (row.round_no!==match.next || row.amount!==match.amount ||
          row.opener!==match.players[opener] || row.peer!==match.players[1-opener] ||
          !['player','bot','draw'].includes(row.winner) || ![1,2].includes(row.value)) {
        match.valid=false;
        continue;
      }
      match.next++;
      if (row.winner==='draw') continue;
      const winner=row.winner==='player'?opener:1-opener;
      match.wins[winner]+=row.value;
      if (match.wins[winner]>=3) {
        recordWin(match.id,match.players[winner],match.amount);
        match.valid=false;
      }
    }
  }
  const byWins=db.prepare(`SELECT wallet,wins,winnings FROM player_totals
    ORDER BY wins DESC,length(winnings) DESC,winnings DESC,wallet LIMIT 10`);
  const byWinnings=db.prepare(`SELECT wallet,wins,winnings FROM player_totals
    ORDER BY length(winnings) DESC,winnings DESC,wins DESC,wallet LIMIT 10`);
  const coinWins=db.prepare(`WITH wallets AS (SELECT wallet FROM coin_totals UNION SELECT wallet FROM player_totals)
    SELECT wallets.wallet,coalesce(c.wins,0)+coalesce(p.wins,0) AS wins,coalesce(c.winnings,'0') AS winnings
    FROM wallets LEFT JOIN coin_totals c USING(wallet) LEFT JOIN player_totals p USING(wallet)
    ORDER BY wins DESC,length(coalesce(c.winnings,'0')) DESC,winnings DESC,wallets.wallet LIMIT 10`);
  const coinWinnings=db.prepare(`SELECT c.wallet,c.wins+coalesce(p.wins,0) AS wins,c.winnings FROM coin_totals c
    LEFT JOIN player_totals p USING(wallet) ORDER BY length(c.winnings) DESC,c.winnings DESC,wins DESC,c.wallet LIMIT 10`);
  function recordPaidWin(id,wallet,amount) {
    if (!db.prepare('INSERT INTO coin_wins VALUES (?,?,?) ON CONFLICT DO NOTHING').run(id,wallet,amount).changes) return;
    const before=db.prepare('SELECT winnings FROM coin_totals WHERE wallet=?').get(wallet)?.winnings || '0';
    db.prepare(`INSERT INTO coin_totals VALUES (?,1,?) ON CONFLICT(wallet) DO UPDATE SET wins=wins+1,winnings=excluded.winnings`)
      .run(wallet,(BigInt(before)+BigInt(amount)).toString());
  }
  function ranked(rows,metric) {
    let rank=0;
    return rows.map((row,index)=>{
      if (!index || row[metric]!==rows[index-1][metric]) rank=index+1;
      return {...row,rank};
    });
  }
  return {recordFinishedRoom,recordPaidWin,importHistory,readCoins:()=>({currency:COIN,
    byWins:ranked(coinWins.all(),'wins'),byWinnings:ranked(coinWinnings.all(),'winnings')}),read:()=>({
    byWins:ranked(byWins.all(),'wins'),byWinnings:ranked(byWinnings.all(),'winnings')
  })};
}
