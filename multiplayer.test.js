import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash, generateKeyPairSync, randomBytes, sign} from 'node:crypto';
import {mkdtempSync, rmSync} from 'node:fs';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {DatabaseSync} from 'node:sqlite';
import {PublicKey} from '@solana/web3.js';
import * as sdk from '@solana/web3.js';
import {COIN,fundingTransaction,parseSol,formatSol} from './wager.js';
import {createMatchmaker} from './multiplayer.js';
import {roomMessage,collectionMessage} from './multiplayer-message.js';
import {createGameServer} from './server.js';
import {createCollectionStore} from './collection-store.js';
import {deriveCardIdentity} from './collection.js';
import {avatarMessage} from './avatars.js';
import {enterRoom,searchTicket,rememberMatch} from './blitz-round-ui.js';
import {verifyRoundTranscript} from './blitz-shuffle.js';

const random=()=>randomBytes(32).toString('hex');
function user(ability='eye',amount=100) {
  const {privateKey,publicKey}=generateKeyPairSync('ed25519');
  const wallet=new PublicKey(publicKey.export({format:'der',type:'spki'}).subarray(-32)).toBase58();
  return {token:random(),profile:random(),ability,amount,wallet,currency:COIN,signBytes:bytes=>sign(null,bytes,privateKey).toString('hex'),
  };
}
function fixture(t,readDeals=async rounds=>rounds.map(()=>null)) {
  const directory=mkdtempSync(path.join(tmpdir(),'overdraw-pvp-'));
  let time=Date.now();
  const rpc={referee:new PublicKey(randomBytes(32)).toBase58(),balance:async()=>1_000_000,height:async()=>1,vault:async()=>true,
    offer:async()=>({blockhash:new PublicKey(randomBytes(32)).toBase58(),lastValidBlockHeight:150,rent:2000000}),
    transaction:async()=>'confirmed',closedReceipt:async()=>null,settlement:async(t,decision)=>({decision,signature:random(),wire:'fixture',lastValidBlockHeight:150})};
  const options={directory,now:()=>time,wagerRpc:rpc,background:false,readDeals,verifyOpening:async(opening,expected)=>({...expected,opening,programId:'11111111111111111111111111111111',seed:'ab'.repeat(32)})};
  let service=createMatchmaker(options);
  t.after(()=>{service.close();rmSync(directory,{force:true,recursive:true});});
  return {directory,rpc,get s(){return service;},later:ms=>time+=ms,reopen(){service.close();service=createMatchmaker(options);}};
}
const host='halwa-games.lol';
function signedRoom(service,player,code) {
  const {nonce}=service.challenge(player,host), mode=code?'join':'create';
  const message=roomMessage(host,player.wallet,nonce,player.amount,player.ability,mode,code,player.avatar);
  return {...player,mode,code,nonce,signature:player.signBytes(Buffer.from(message))};
}
function enter(service,player,owner) {
  const code=owner?service.state(owner).roomCode:undefined;
  return service.join(signedRoom(service,player,code),host);
}
test('avatar authorization is scoped to its wallet, origin and lifetime and a queued choice cannot revert a profile',async t=>{
  const f=fixture(t), a=user(), b=user();
  const stale=signedRoom(f.s,{...a,avatar:'fox'});
  const choice={wallet:a.wallet,avatar:'velvet'};
  const {nonce}=f.s.saveAvatar(choice,{host});
  const proof={...choice,nonce,signature:a.signBytes(Buffer.from(avatarMessage(host,a.wallet,nonce,'velvet')))};
  assert.throws(()=>f.s.saveAvatar({...proof,avatar:'sage'},{host}),{status:403});
  assert.throws(()=>f.s.saveAvatar(proof,{host:'another.example'}),{status:403});
  const {session}=f.s.saveAvatar(proof,{host});
  assert.ok(f.s.saveAvatar({wallet:b.wallet,avatar:'brass'},{host,token:session}).nonce);
  assert.equal(f.s.walletAvatar(b.wallet).avatar,null);
  f.reopen();
  assert.equal(f.s.saveAvatar({...choice,avatar:'sage'},{host,token:session}).avatar,'sage');
  assert.equal((await f.s.join(stale,host)).avatar,'fox');
  assert.equal(f.s.walletAvatar(a.wallet).avatar,'sage');
  f.s.leave(a);
  assert.equal((await enter(f.s,{...a,token:random(),profile:random()})).avatar,'sage');
  f.later(8*86400000);
  assert.ok(f.s.saveAvatar(choice,{host,token:session}).nonce);
  assert.equal(f.s.walletAvatar(a.wallet).avatar,'sage');
});
test('signed avatar choices follow the wallet and each player sees their opponent across restarts',async t=>{
  const f=fixture(t);
  const a={...user(),avatar:'velvet'}, b={...user(),avatar:'brass'};
  assert.equal(f.s.walletAvatar(a.wallet).avatar,null);
  const search=signedRoom(f.s,a);
  await assert.rejects(f.s.join({...search,avatar:'sage'},host),{status:403});
  await assert.rejects(f.s.join({...search,avatar:'unknown'},host),{status:400});
  assert.equal((await f.s.join(search,host)).avatar,'velvet');
  const paired=await enter(f.s,b,a);
  assert.equal(paired.avatar,'brass');
  assert.equal(paired.opponentAvatar,'velvet');
  f.reopen();
  assert.equal(f.s.walletAvatar(a.wallet).avatar,'velvet');
  assert.equal(f.s.walletAvatar(b.wallet).avatar,'brass');
  assert.equal(f.s.state(a).opponentAvatar,'brass');
  assert.equal(f.s.state(a).avatar,'velvet');
  f.s.leave(a);
  const freshDevice={...a,token:random(),profile:random(),avatar:undefined};
  assert.equal((await enter(f.s,freshDevice)).avatar,'velvet');
  assert.equal(f.s.walletAvatar(a.wallet).avatar,'velvet');
});
test('rooms from before avatars use the default portrait for either seat',async t=>{
  const f=fixture(t),a=user(),b=user();
  await enter(f.s,a);
  const room=await enter(f.s,b,a);
  const db=new DatabaseSync(path.join(f.directory,'multiplayer.sqlite'));
  try {
    db.prepare("UPDATE rooms SET data=json_remove(data,'$.players[0].avatar','$.players[1].avatar') WHERE id=?").run(room.matchId);
  } finally { db.close(); }
  for (const player of [a,b]) {
    assert.equal(f.s.state(player).avatar,'fox');
    assert.equal(f.s.state(player).opponentAvatar,'fox');
  }
});
async function fund(f,a,b,pair) {
  assert.equal(pair.phase,'funding');
  const fields={matchId:pair.matchId},proposal=await f.s.offer({...a,...fields});
  const msg=fundingTransaction(sdk,proposal.terms,proposal.offer).serializeMessage();
  const stamp=(p)=>({...p,...fields,blockhash:proposal.offer.blockhash,signature:p.signBytes(msg)});
  await assert.rejects(f.s.stake({...stamp(a),signature:b.signBytes(msg)}),{status:403});
  assert.equal((await f.s.stake(stamp(a))).wager.stage,'collecting');
  assert.deepEqual((await f.s.stake(stamp(a))).wager.signed,[true,false]);
  assert.equal(f.s.state(b).phase,'funding');
  assert.equal((await f.s.stake(stamp(b))).wager.stage,'submitted');
  assert.equal((await f.s.stake(stamp(b))).wager.stage,'submitted');
  await f.s.tick();return f.s.state(a);
}

test('match HTTP serves each seat its own prints, a shared back for hidden cards, and the owner’s print on reveal and play',async t=>{
  const f=fixture(t), a=user(), b=user();
  await enter(f.s,a);
  const deal=await fund(f,a,b,await enter(f.s,b,a));
  const fields={matchId:deal.matchId,roundId:deal.round.id};
  await f.s.bind({...a,...fields,opening:a.wallet});
  const store=createCollectionStore({directory:f.directory});
  function dress(owner) {
    const card=f.s.state(owner).view.player.hand[0], face=card.rank+card.suit;
    let seed;
    do {seed=random();} while(deriveCardIdentity(seed).cardKey!==face);
    const {nonce}=store.challenge(owner.wallet,host);
    store.login({wallet:owner.wallet,nonce,signature:owner.signBytes(Buffer.from(collectionMessage(host,owner.wallet,nonce))),
      device:random(),starter:seed},host);
    return {face,print:{id:'od1-'+seed,skinId:'classic',seed}};
  }
  const first=dress(a),second=dress(b);
  store.close();
  const server=createGameServer({directory:f.directory,wagerRpc:f.rpc,background:false});
  await new Promise(ok=>server.listen(0,'127.0.0.1',ok));
  try {
    async function req(owner,action='state',params={}) {
      const res=await fetch('http://127.0.0.1:'+server.address().port+'/api/matches/'+action,{method:'POST',
        headers:{'Content-Type':'application/json'},body:JSON.stringify({token:owner.token,...fields,...params})});
      assert.equal(res.status,200);
      return res.json();
    }
    for(const [owner,mine,peer] of [[a,first,second],[b,second,first]]) {
      const {view,cardStyles}=await req(owner);
      assert.deepEqual(view.bot.hand,[null,null,null]);
      assert.deepEqual(cardStyles.player,{back:mine.print,faces:{[mine.face]:mine.print}});
      assert.deepEqual(cardStyles.bot,{back:peer.print,faces:{}});
    }
    const revealed=await req(a,'act',{action:'ability',ability:'eye',revision:0});
    assert.deepEqual(revealed.cardStyles.bot.faces,{[second.face]:second.print});
    assert.deepEqual((await req(b)).cardStyles.bot.faces,{});
    await req(a,'act',{action:'play',index:0,revision:1});
    const opponent=await req(b);
    assert.equal(opponent.view.bot.table[0].rank+opponent.view.bot.table[0].suit,first.face);
    assert.deepEqual(opponent.cardStyles.bot.faces,{[first.face]:first.print});
    assert.ok(opponent.view.bot.hand.every(card=>card===null));
  } finally {
    await new Promise(ok=>server.close(ok));
  }
});
test('both seats see the confirmed deal and receive cards after finality without a browser bind, including after restart',async t=>{
  const a=user(),b=user(),opening=a.wallet;
  let finalized=false;
  const f=fixture(t,async rounds=>rounds.map(expected=>({opening,proof:finalized?{
    ...expected,opening,seed:'ab'.repeat(32),programId:'11111111111111111111111111111111'}:null})));
  await enter(f.s,a);
  const state=await fund(f,a,b,await enter(f.s,b,a));
  await f.s.tick();
  for(const p of [a,b]) {
    const s=f.s.state(p);assert.equal(s.phase,'deal');assert.equal(s.round.opening,opening);assert.equal(s.view,undefined);
  }
  f.reopen();finalized=true;
  await Promise.all([f.s.tick(),f.s.tick()]);
  const mine=f.s.state(a),peer=f.s.state(b);
  assert.equal(mine.phase,'playing');assert.equal(peer.phase,'playing');assert.equal(mine.round.id,state.round.id);
  assert.equal(mine.view.player.hand.length,3);assert.equal(peer.view.player.hand.length,3);
  const retried=await f.s.bind({...a,matchId:state.matchId,roundId:state.round.id,opening});
  assert.equal(retried.version,mine.version);assert.deepEqual(retried.view,mine.view);
});
test('a finalized shuffle arriving after the funded room closes cannot reopen it',async t=>{
  let finish,started;
  const ready=new Promise(resolve=>{started=resolve;});
  const a=user(),b=user(),f=fixture(t,rounds=>new Promise(resolve=>{
    finish=()=>resolve(rounds.map(expected=>({opening:a.wallet,proof:{...expected,opening:a.wallet,
      programId:a.wallet,seed:'11'.repeat(32)}})));started();
  }));
  await enter(f.s,a);await fund(f,a,b,await enter(f.s,b,a));
  const pending=f.s.tick();await ready;
  assert.equal(f.s.leave(b).phase,'ended');
  finish();await pending;
  assert.equal(f.s.state(a).phase,'ended');assert.equal(f.s.state(a).wager.outcome,'refund');
});
test('open rooms stay separate, survive a restart and admit only the selected guest',async t=>{
  const f=fixture(t), a=user(), b=user(), other=user();
  const first=await enter(f.s,a), second=await enter(f.s,other);
  assert.notEqual(first.roomCode,second.roomCode);
  assert.equal(f.s.state(a).phase,'waiting');
  assert.equal(f.s.state(other).phase,'waiting');
  f.reopen();
  assert.equal(f.s.state(a).roomCode,first.roomCode);
  const available=f.s.openRooms().rooms;
  assert.equal(available.length,2);
  assert.deepEqual(f.s.openRooms(second.roomCode.toLowerCase()).rooms.map(row=>({...row})),
    [{code:second.roomCode,amount:other.amount,currency:COIN,avatar:'fox'}]);
  await assert.rejects(enter(f.s,{...b,profile:a.profile},a),{status:409});
  await assert.rejects(enter(f.s,{...a,profile:random(),token:random()},a),{status:409});
  await assert.rejects(enter(f.s,{...b,amount:b.amount+1},a),{status:409});
  const join=signedRoom(f.s,b,second.roomCode);
  await assert.rejects(f.s.join({...join,code:first.roomCode},host),{status:403});
  await assert.rejects(f.s.join({...join,code:undefined,mode:'create'},host),{status:403});
  const paired=await f.s.join(join,host);
  assert.equal(paired.opponentWallet,other.wallet);
  assert.equal((await f.s.join(join,host)).matchId,paired.matchId);
  assert.equal(f.s.state(other).matchId,paired.matchId);
  assert.equal(f.s.state(a).phase,'waiting');
  assert.deepEqual(f.s.openRooms().rooms.map(r=>r.code),[first.roomCode]);
  const pending=signedRoom(f.s,user(),first.roomCode);
  f.s.leave({...a,waitingOnly:true});
  await assert.rejects(f.s.join(pending,host),{status:409});
  assert.deepEqual(f.s.openRooms().rooms,[]);
  assert.equal(f.s.leave({...other,waitingOnly:true}).phase,'funding');
});
test('simultaneous guests can fill only one seat and expired rooms cannot be joined',async t=>{
  const f=fixture(t),a=user(),b=user(),c=user();
  const {roomCode}=await enter(f.s,a);
  const requests=[b,c].map(p=>signedRoom(f.s,p,roomCode));
  const results=await Promise.allSettled(requests.map(request=>f.s.join(request,host)));
  assert.equal(results.filter(r=>r.status==='fulfilled').length,1);
  const loser=results.findIndex(r=>r.status==='rejected');
  assert.equal(results[loser].reason.status,409);
  assert.throws(()=>f.s.state([b,c][loser]),{status:410});
  assert.equal(f.s.state(a).opponentWallet,[c,b][loser].wallet);
  const idle=user(), guest=user(), vacant=await enter(f.s,idle);
  const request=signedRoom(f.s,guest,vacant.roomCode);
  f.later(90001);
  assert.deepEqual(f.s.openRooms(vacant.roomCode).rooms,[]);
  await assert.rejects(f.s.join(request,host),{status:409});
  assert.throws(()=>f.s.state(idle),{status:410});
  assert.equal(f.s.state(a).phase,'funding');
});
test('signed legacy waiters receive a room code and formed duels retain their seat and escrow',async t=>{
  const f=fixture(t),a=user(),b=user(),waiting=user();
  await enter(f.s,a);
  const paired=await enter(f.s,b,a);
  await enter(f.s,waiting);
  const db=new DatabaseSync(path.join(f.directory,'multiplayer.sqlite'));
  db.exec('UPDATE seats SET room_code=NULL,room_mode=NULL');
  db.close();f.reopen();
  const open=f.s.state(waiting);
  assert.equal(f.s.openRooms().rooms[0].code,open.roomCode);
  assert.equal(f.s.state(a).matchId,paired.matchId);
  assert.deepEqual(f.s.state(b).wager,paired.wager);
  assert.equal((await enter(f.s,user(),waiting)).opponentWallet,waiting.wallet);
});
test('room admission binds the wallet, host and stake, requires funds and consumes the challenge once',async t=>{
  const f=fixture(t),a=user(),b=user(),request=signedRoom(f.s,a);
  const denied={status:403};
  await assert.rejects(f.s.join({...a,signature:undefined},host),denied);
  await assert.rejects(f.s.join(request,'other.example'),denied);
  await assert.rejects(f.s.join({...request,amount:a.amount+1},host),denied);
  await assert.rejects(f.s.join({...request,wallet:b.wallet},host),denied);
  f.rpc.balance=async()=>a.amount-1;
  await assert.rejects(f.s.join(request,host),{status:409});
  assert.throws(()=>f.s.state(a),{status:410});
  f.rpc.balance=async()=>a.amount;
  const concurrent=await Promise.all([f.s.join(request,host),f.s.join(request,host)]);
  assert.ok(concurrent.every(s=>s.phase==='waiting' && s.wallet===a.wallet));
  await assert.rejects(enter(f.s,{...a,profile:random(),token:random()}),{status:409});
  f.s.leave(a);
  await assert.rejects(f.s.join(request,host),{status:410});
  const expired=signedRoom(f.s,b); f.later(180001);
  await assert.rejects(f.s.join(expired,host),{status:410});
});
test('the browser persists room admission only after the connected wallet signs the request',async t=>{
  const f=fixture(t),player=user(),storage=new Map();
  const provider={publicKey:{toBase58:()=>player.wallet},isConnected:false,connect:async()=>{},signTransaction(){},
    signMessage:async()=>{throw Object.assign(Error('Declined'),{code:4001});}};
  let requests=0;
  const scope={window:{solana:provider},location:{host},
    localStorage:{getItem:k=>storage.get(k)??null,setItem:(k,v)=>storage.set(k,v)},
    fetch:async(url,options)=>{
      requests++;assert.equal(url,'/api/matches/challenge');
      return Response.json(f.s.challenge(JSON.parse(options.body),host));
    }};
  for (const [k,v] of Object.entries(scope)) {
    const old=Object.getOwnPropertyDescriptor(globalThis,k);Object.defineProperty(globalThis,k,{value:v,configurable:true});
    t.after(()=>old?Object.defineProperty(globalThis,k,old):delete globalThis[k]);
  }
  await assert.rejects(enterRoom('eye',100,player.wallet,'create'),/Connect/);assert.equal(requests,0);assert.equal(searchTicket(),null);
  provider.isConnected=true;
  await assert.rejects(enterRoom('eye',100,player.wallet,'create'),/cancelled/);assert.equal(searchTicket(),null);
  provider.signMessage=async bytes=>({signature:Buffer.from(player.signBytes(Buffer.from(bytes)),'hex')});
  const ticket=await enterRoom('eye',100,player.wallet,'create');
  const state=await f.s.join(ticket,host);assert.equal(state.wallet,player.wallet);assert.equal(state.phase,'waiting');
  const saved=rememberMatch(ticket,null,state.wallet);assert.equal(saved.joined,true);assert.equal(saved.signature,undefined);
  assert.equal(searchTicket().wallet,player.wallet);
});
test('an unsigned waiting seat from a previous release cannot enter a new paid duel',async t=>{
  const f=fixture(t),a=user(),b=user(),db=new DatabaseSync(path.join(f.directory,'multiplayer.sqlite'));
  const hash=text=>createHash('sha256').update(text).digest('hex');
  db.prepare('INSERT INTO seats(id,profile,amount,ability,joined,seen,currency) VALUES (?,?,?,?,?,?,?)')
    .run(hash(a.token),hash(a.profile),a.amount,a.ability,Date.now(),Date.now(),COIN);
  db.close();f.reopen();
  assert.throws(()=>f.s.state(a),{status:410});
  assert.equal((await enter(f.s,b)).phase,'waiting');
});
test('two authenticated seats share a Devnet deal, control only their side and replay a published transcript',async t=>{
  const f=fixture(t), a=user('seal'), b=user(), outsider=user();
  await enter(f.s,a); const paired=await enter(f.s,b,a);
  assert.equal(paired.phase,'funding');assert.equal(paired.wallet,b.wallet);assert.equal(paired.opponentWallet,a.wallet);
  assert.equal(paired.view,undefined);assert.equal(paired.round,undefined);
  assert.throws(()=>f.s.wallet({...b,matchId:paired.matchId,wallet:a.wallet}),{status:409});
  assert.equal(f.s.leave({...a,waitingOnly:true}).phase,'funding');
  const start=await fund(f,a,b,paired), id=start.round.id, room=start.matchId;
  assert.equal(start.round.signer,a.wallet);
  const fields={matchId:room,roundId:id,opening:a.wallet};
  await assert.rejects(f.s.bind({...b,...fields}),{status:403});
  const bound=await f.s.bind({...a,...fields}), second=f.s.state(b);
  const {view}=bound;
  assert.equal(second.view.turn,'bot'); assert.equal(view.turn,'player');
  assert.equal(second.view.bot.hand.every(card=>card===null),true);
  assert.deepEqual(view.observed,view.player.hand);
  assert.deepEqual(second.view.observed,second.view.player.hand);
  assert.throws(()=>f.s.state(outsider),{status:410});
  assert.throws(()=>f.s.proof(id),{status:404});
  const act=(p,revision,action,extra={})=>f.s.act({...p,...fields,revision,action,...extra});
  assert.throws(()=>act(b,0,'stand'),{status:409});
  assert.throws(()=>act(a,0,'auto'),{status:400});
  assert.throws(()=>act(a,0,'stand',{who:'bot'}),{status:400});
  const v=act(a,0,'play',{index:0});
  assert.equal(act(a,0,'play',{index:0}).view.revision,1);
  assert.throws(()=>act(a,0,'play',{index:1}),{status:409});
  assert.deepEqual(f.s.state(b).view.bot.table,v.view.player.table);
  const eye=act(b,1,'ability',{ability:'eye'});
  assert.equal(eye.view.bot.hand.every(Boolean),true);
  assert.equal(f.s.state(a).view.bot.hand.every(c=>c===null),true);
  assert.equal(act(b,2,'stand').view.turn,'bot');
  const done=act(a,3,'stand');
  assert.equal(done.phase,'between'); assert.deepEqual(done.wins,{player:1,bot:0});
  const proof=f.s.proof(id);
  assert.equal(verifyRoundTranscript(proof,eye.view.observed),true);
  for (const field of ['secondWallet','amount','number','matchId','playerAbility','botAbility']) {
    const copy=structuredClone(proof);
    copy.duel.options[field]=({secondWallet:outsider.wallet,amount:222,number:2,matchId:random(),playerAbility:'stake',botAbility:'rewind'})[field];
    assert.equal(verifyRoundTranscript(copy),false,field);
  }
  const altered=structuredClone(proof); altered.duel.actions[2].action='auto';
  assert.equal(verifyRoundTranscript(altered),false);
  f.reopen();
  assert.equal(f.s.state(b).view.winner,'bot');
  assert.equal(f.s.ready({...b,...fields}).phase,'between');
  const next=f.s.ready({...a,...fields});
  assert.equal(next.number,2); assert.equal(next.round.signer,b.wallet); assert.notEqual(next.round.id,id);
  assert.deepEqual(f.s.state(b).wins,{player:0,bot:1});
  assert.equal(f.s.ready({...b,...fields}).phase,'deal');
  assert.equal(f.s.proof(id).opening,a.wallet);
  f.later(301000);
  assert.equal(f.s.state(a).phase,'ended');
  assert.deepEqual(f.s.leaderboard(),{byWins:[],byWinnings:[]});
});
test('exchanges follow each wallet across draws, alternating openers and restarts, then reset in a new duel', async t => {
  const f=fixture(t), a=user(), b=user();
  await enter(f.s,a);
  let start=await fund(f,a,b,await enter(f.s,b,a));
  const fields=()=>({matchId:start.matchId,roundId:start.round.id});
  const move=(p,revision,action)=>f.s.act({...p,...fields(),revision,action,index:0});
  const deal=p=>f.s.bind({...p,...fields(),opening:p.wallet});
  const counts=p=>{const {player,bot}=f.s.state(p).view;return [player.swaps,bot.swaps];};
  const advance=()=>{
    const round=fields();
    f.s.ready({...a,...round});
    start=f.s.ready({...b,...round});
    assert.equal(f.s.ready({...a,...round}).round.id,start.round.id);
  };
  assert.equal((await deal(a)).round.swapScope,'duel');
  move(a,0,'swap');
  move(a,0,'swap');
  assert.deepEqual(counts(a),[1,2]);
  move(b,1,'stand');
  assert.equal(move(a,2,'stand').view.winner,'draw');
  advance();
  f.reopen();
  await deal(b);
  assert.deepEqual(counts(b),[2,1]);
  move(b,0,'swap');
  move(a,1,'swap');
  move(b,2,'stand');
  f.reopen();
  assert.throws(()=>move(a,3,'swap'),{status:409});
  assert.deepEqual(counts(a),[0,1]);
  move(a,3,'play');
  move(a,4,'stand');
  const proof=f.s.proof(start.round.id);
  assert.deepEqual(proof.duel.options.swapsAtStart,[2,1]);
  assert.equal(verifyRoundTranscript(proof),true);
  for (const changed of [[1,2],[2,2],[0,0],[3,1],['2',1],undefined]) {
    const edited=structuredClone(proof);
    edited.duel.options.swapsAtStart=changed;
    assert.equal(verifyRoundTranscript(edited),false);
  }
  advance();
  await deal(a);
  assert.deepEqual(counts(a),[0,1]);
  assert.throws(()=>move(a,0,'swap'),{status:409});
  move(a,0,'stand'); move(b,1,'swap');
  assert.deepEqual(counts(b),[0,0]);
  f.s.leave(b);
  const aNext={...a,token:random()}, bNext={...b,token:random()};
  await enter(f.s,aNext);
  start=await fund(f,aNext,bNext,await enter(f.s,bNext,aNext));
  await deal(aNext);
  assert.deepEqual(counts(aNext),[2,2]);
});

test('a duel committed before match-wide exchanges keeps its original rules and verifiable receipts', async t => {
  const f=fixture(t), a=user(), b=user();
  await enter(f.s,a);
  const opening=await fund(f,a,b,await enter(f.s,b,a));
  const db=new DatabaseSync(path.join(f.directory,'multiplayer.sqlite'));
  const room=JSON.parse(db.prepare('SELECT data FROM rooms WHERE id=?').get(opening.matchId).data);
  const r=room.round, o=r.options;
  delete room.swapsPerDuel;
  delete o.swapsAtStart;
  r.commitment=createHash('sha256').update(['overdraw-round-v1','commit-pvp-devnet-sol-v1',r.id,r.secret,o.matchId,
    String(o.number),String(o.amount),o.firstWallet,o.playerAbility,o.secondWallet,o.botAbility].join('\0')).digest('hex');
  db.prepare('UPDATE rooms SET data=? WHERE id=?').run(JSON.stringify(room),room.id);
  db.close(); f.reopen();
  const fields={matchId:room.id,roundId:r.id};
  assert.equal((await f.s.bind({...a,...fields,opening:a.wallet})).round.swapScope,'round');
  f.s.act({...a,...fields,revision:0,action:'swap',index:0});
  f.s.act({...b,...fields,revision:1,action:'stand'});
  f.s.act({...a,...fields,revision:2,action:'stand'});
  assert.equal(verifyRoundTranscript(f.s.proof(r.id)),true);
  f.s.ready({...a,...fields});
  const next=f.s.ready({...b,...fields});
  const resumed=await f.s.bind({...b,matchId:room.id,roundId:next.round.id,opening:b.wallet});
  assert.equal(resumed.round.swapScope,'round');
  assert.equal(resumed.view.bot.swaps,2);
});

test('a complete match settles once after three points and both clients see the same winner',async t=>{
  const f=fixture(t), a=user(), b=user();
  await enter(f.s,a); let state=await fund(f,a,b,await enter(f.s,b,a));
  for(let i=0;i<3;i++){
    const first=i%2 ? b : a, other=i%2 ? a : b;
    const fields={matchId:state.matchId,roundId:state.round.id};
    await f.s.bind({...first,...fields,opening:first.wallet});
    if(first===a) {
      f.s.act({...a,...fields,revision:0,action:'play',index:0});
      f.s.act({...b,...fields,revision:1,action:'stand'});
      state=f.s.act({...a,...fields,revision:2,action:'stand'});
    } else {
      f.s.act({...b,...fields,revision:0,action:'stand'});
      f.s.act({...a,...fields,revision:1,action:'play',index:0});
      state=f.s.act({...a,...fields,revision:2,action:'stand'});
    }
    assert.equal(state.wins.player,i+1);
    if (i<2) {
      assert.deepEqual(f.s.leaderboard().byWins,[]);
      f.s.ready({...first,...fields}); state=f.s.ready({...other,...fields});
    } else {
      assert.equal(f.s.act({...a,...fields,revision:2,action:'stand'}).phase,'finished');
    }
  }
  assert.equal(state.phase,'finished'); assert.equal(f.s.state(b).wins.bot,3);
  assert.equal(f.s.leave(b).phase,'finished');
  assert.equal(f.s.state(a).phase,'finished');
  const winner={wallet:a.wallet,wins:1,winnings:'100',rank:1};
  const standings={currency:COIN,byWins:[winner],byWinnings:[winner]};
  assert.deepEqual(f.s.leaderboard(COIN).byWinnings,[]);
  await f.s.tick();f.reopen();await f.s.tick();
  assert.equal(f.s.publicWager(state.matchId).stage,'paid');
  assert.deepEqual(f.s.leaderboard(COIN),standings);
  f.reopen();
  f.later(8*86400000);
  await enter(f.s,user());
  assert.throws(()=>f.s.state(a),{status:410});
  f.reopen();
  assert.deepEqual(f.s.leaderboard(COIN),standings);
});

test('coin stakes preserve decimal precision and early cancellation cannot spend a single signature',async t=>{
  assert.equal(parseSol('0.000000001'),1);assert.equal(parseSol('0.010000000'),10000000);
  assert.equal(parseSol('0.0000000001'),null);assert.equal(parseSol('1e-4'),null);assert.equal(formatSol('123456789123456789'),'123456789.123456789');
  const f=fixture(t),a=user(),b=user();await enter(f.s,a);const pair=await enter(f.s,b,a);
  const p=await f.s.offer({...a,matchId:pair.matchId}),bytes=fundingTransaction(sdk,p.terms,p.offer).serializeMessage();
  await f.s.stake({...a,matchId:pair.matchId,blockhash:p.offer.blockhash,signature:a.signBytes(bytes)});
  assert.equal(f.s.leave(b).wager.stage,'void');f.reopen();await f.s.tick();
  assert.equal(f.s.publicWager(pair.matchId).fundingSignature,null);
});

test('both seats drop an expired partial signature and reject it for the next offer',async t=>{
  const f=fixture(t),a=user(),b=user();
  await enter(f.s,a);
  const {matchId}=await enter(f.s,b,a);
  const {terms,offer}=await f.s.offer({...a,matchId});
  const signature=a.signBytes(fundingTransaction(sdk,terms,offer).serializeMessage());
  const payload={...a,matchId,blockhash:offer.blockhash,signature};
  const partial=await f.s.stake(payload);
  assert.deepEqual(partial.wager.signed,[true,false]);
  f.rpc.height=async()=>offer.lastValidBlockHeight+1;
  await f.s.tick();
  for(const seat of [a,b]) {
    const {wager}=f.s.state(seat);
    assert.deepEqual(wager.signed,[false,false]);
    assert.equal(wager.offerId,null);
    assert.ok(wager.revision>partial.wager.revision);
  }
  const fresh=await f.s.offer({...b,matchId});
  assert.notEqual(fresh.offer.blockhash,offer.blockhash);
  await assert.rejects(f.s.stake(payload),{status:409});
});

test('upgrading a legacy offer preserves funded rooms, pins the new fee format and acknowledges retried approvals',async t=>{
  const f=fixture(t),a=user(),b=user();await enter(f.s,a);
  const {matchId}=await enter(f.s,b,a);
  const legacy=await f.s.offer({...a,matchId});
  const modern=await f.s.offer({...b,matchId,format:2});
  assert.equal(modern.offer.format,2);assert.notEqual(legacy.offer.blockhash,modern.offer.blockhash);
  await assert.rejects(f.s.offer({...a,matchId}),/Reload the game/);
  const same=await f.s.offer({...a,matchId,format:2});
  assert.deepEqual(same,modern);
  const message=fundingTransaction(sdk,modern.terms,modern.offer).serializeMessage();
  const stamp=p=>({...p,matchId,blockhash:modern.offer.blockhash,signature:p.signBytes(message)});
  const first=await f.s.stake(stamp(b));
  assert.deepEqual(first.wager.signed,[false,true]);
  f.rpc.height=async()=>modern.offer.lastValidBlockHeight-5;f.reopen();
  assert.deepEqual((await f.s.offer({...a,matchId,format:2})).offer,modern.offer);
  assert.equal((await f.s.stake(stamp(b))).wager.revision,first.wager.revision);
  assert.deepEqual((await f.s.stake(stamp(a))).wager.signed,[true,true]);
  await f.s.tick();
  assert.equal((await f.s.stake(stamp(b))).phase,'deal');
  assert.equal((await f.s.stake(stamp(a))).wager.stage,'locked');
});

test('an approval returned after expiry is rejected before any checkmark is stored',async t=>{
  const f=fixture(t),a=user(),b=user();await enter(f.s,a);
  const {matchId}=await enter(f.s,b,a),{terms,offer}=await f.s.offer({...b,matchId,format:2});
  const payload={...b,matchId,blockhash:offer.blockhash,signature:b.signBytes(fundingTransaction(sdk,terms,offer).serializeMessage())};
  f.rpc.height=async()=>offer.lastValidBlockHeight+1;
  await assert.rejects(f.s.stake(payload),{status:409});
  assert.deepEqual(f.s.state(b).wager.signed,[false,false]);
});

test('a funded cancellation returns both stakes and a departure during play pays the other wallet exactly once',async t=>{
  for(const started of [false,true]){
    const f=fixture(t),a=user(),b=user();await enter(f.s,a);const s=await fund(f,a,b,await enter(f.s,b,a));
    if(started)await f.s.bind({...a,matchId:s.matchId,roundId:s.round.id,opening:a.wallet});
    assert.equal(f.s.leave(a).outcome,started?'bot':undefined);
    f.s.leave(a);await f.s.tick();f.reopen();await f.s.tick();
    assert.equal(f.s.state(b).outcome,started?'player':undefined);
    const receipt=f.s.publicWager(s.matchId);
    assert.equal(receipt.outcome,started?'second':'refund');assert.ok(receipt.settlementSignature);
    assert.equal(f.s.leaderboard(COIN).byWinnings.length,started?1:0);
  }
});

test('historical wins rank independently by victory count and exact winnings with shared places and a top-ten cutoff',t=>{
  const f=fixture(t);
  const db=new DatabaseSync(path.join(f.directory,'multiplayer.sqlite'));
  const room=db.prepare('INSERT INTO rooms VALUES (?,?,?)');
  const a=user().wallet,b=user().wallet,c=user().wallet,loser=user().wallet,internalWallet=user().wallet;
  function oldRoom(winner,amount,phase='finished') {
    const id=random();
    room.run(id,JSON.stringify({id,phase,amount,wins:[1,3],players:[{wallet:loser},{wallet:winner}]}),Date.now());
    return id;
  }
  for(let i=0;i<3;i++) oldRoom(a,10);
  for(let i=0;i<2;i++) {oldRoom(b,Number.MAX_SAFE_INTEGER);oldRoom(c,15);}
  for(let i=0;i<12;i++) oldRoom(user().wallet,10);
  oldRoom(internalWallet,Number.MAX_SAFE_INTEGER,'ended');
  const internal=oldRoom(internalWallet,999);
  db.prepare('INSERT INTO duel_results VALUES (?,?,?,?)').run(internal,internalWallet,999,'Internal verification duel');
  db.close();
  f.reopen(); f.reopen();
  const {byWins,byWinnings}=f.s.leaderboard();
  assert.equal(byWins.length,10); assert.equal(byWinnings.length,10);
  assert.deepEqual(byWins.slice(0,3).map(p=>[p.wallet,p.rank]),[[a,1],[b,2],[c,2]]);
  assert.deepEqual(byWinnings.slice(0,3).map(p=>[p.wallet,p.rank]),[[b,1],[a,2],[c,2]]);
  assert.equal(byWinnings[0].winnings,'18014398509481982');
  assert.equal(byWinnings[1].winnings,'30');
  assert.ok([...byWins,...byWinnings].every(p=>p.wallet!==loser && p.wallet!==internalWallet));
  assert.ok(byWins.slice(3).every(p=>p.rank===4));
  assert.deepEqual(byWins.slice(3).map(p=>p.wallet),byWins.slice(3).map(p=>p.wallet).sort());
});

test('expired rooms are recovered from complete saved rounds, with partial and abandoned duels left unranked',t=>{
  const f=fixture(t);
  const db=new DatabaseSync(path.join(f.directory,'multiplayer.sqlite'));
  const proof=db.prepare('INSERT INTO proofs VALUES (?,?,?)');
  const a=user().wallet,b=user().wallet;
  function round(matchId,number,winner,roundValue) {
    const [firstWallet,secondWallet]=number%2?[a,b]:[b,a];
    const options={matchId,number,amount:75,firstWallet,secondWallet};
    proof.run(random(),JSON.stringify({duel:{algorithm:'overdraw-pvp-v1',options,winner,roundValue}}),Date.now());
  }
  const complete=random(); round(complete,1,'draw',1);round(complete,2,'player',2);round(complete,3,'bot',1);
  const partial=random(); round(partial,2,'player',2); round(partial,3,'bot',1);
  const unfinished=random(); round(unfinished,1,'player',2);
  db.close(); f.reopen(); f.reopen();
  assert.deepEqual(f.s.leaderboard().byWinnings,[{wallet:b,wins:1,winnings:'75',rank:1}]);
});
