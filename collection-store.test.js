import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync,randomBytes,sign} from 'node:crypto';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {PublicKey} from '@solana/web3.js';
import {deriveCardIdentity,derivePackInstances} from './collection.js';
import {DatabaseSync} from 'node:sqlite';
import {createCollectionStore,sessionSeconds} from './collection-store.js';
import {collectionMessage} from './multiplayer-message.js';
import {createGameServer} from './server.js';

const host='halwa-games.lol';
const random=()=>randomBytes(32).toString('hex');
function identity() {
  const {privateKey,publicKey}=generateKeyPairSync('ed25519');
  const wallet=new PublicKey(publicKey.export({format:'der',type:'spki'}).subarray(-32)).toBase58();
  return {wallet,signature:(nonce,domain=host)=>sign(null,Buffer.from(collectionMessage(domain,wallet,nonce)),privateKey).toString('hex')};
}
function fixture(t,verifyOpening) {
  const directory=mkdtempSync(path.join(tmpdir(),'od-collection-'));
  let clock=Date.now(),store;
  const reopen=()=>{ store?.close();store=createCollectionStore({directory,now:()=>clock,verifyOpening}); };
  reopen();
  t.after(()=>{store.close();rmSync(directory,{recursive:true,force:true});});
  const login=(who,extra={})=>{
    const {nonce}=store.challenge(who.wallet,host);
    return store.login({wallet:who.wallet,nonce,signature:who.signature(nonce),...extra},host);
  };
  return {directory,get s(){return store;},login,reopen,advance:ms=>clock+=ms};
}
test('wallet sign-in is single use, scoped to its origin and survives a database restart on both devices', t=>{
  const f=fixture(t),a=identity(),b=identity();
  const {nonce}=f.s.challenge(a.wallet,host), wire={wallet:a.wallet,nonce,signature:a.signature(nonce)};
  assert.throws(()=>f.s.login({...wire,signature:b.signature(nonce)},host),{status:403});
  assert.throws(()=>f.s.login(wire,'elsewhere.example'),{status:403});
  const first=f.s.login(wire,host),second=f.login(a),third=f.login(b);
  assert.throws(()=>f.s.login(wire,host),{status:403});
  assert.notEqual(first.token,second.token);
  const before=f.s.state(a.wallet);
  assert.equal(before.state.instances.length,1);
  assert.deepEqual(f.s.state(a.wallet,a.wallet,before.revision),{wallet:a.wallet,revision:before.revision});
  f.reopen();
  for(const token of [first.token,second.token])assert.equal(f.s.session(token,host),a.wallet);
  assert.equal(f.s.session(third.token,host),b.wallet);
  assert.throws(()=>f.s.session(first.token,host,b.wallet),{status:409});
  assert.throws(()=>f.s.session(first.token,'elsewhere.example'),{status:401});
  assert.notEqual(f.s.state(b.wallet).state.equippedId,before.state.equippedId);
  f.s.logout(first.token,host,a.wallet);
  assert.throws(()=>f.s.session(first.token,host),{status:401});
  assert.equal(f.s.session(second.token,host),a.wallet);
  const expired=f.s.challenge(a.wallet,host).nonce;
  f.advance(300001);
  assert.throws(()=>f.s.login({wallet:a.wallet,nonce:expired,signature:a.signature(expired)},host),{status:403});
  f.advance(sessionSeconds*1000);assert.throws(()=>f.s.session(second.token,host),{status:401});
});
test('same wallet shares packs and styles across sessions; retries and simultaneous grants are idempotent',async t=>{
  const a=identity(), b=identity(), opening=identity().wallet,seed=random();
  const f=fixture(t,async()=>{
    await new Promise(ok=>setTimeout(ok,3));
    return {opening,cluster:'devnet',kind:0,wallet:a.wallet,nonce:'ab'.repeat(32),seed,commitment:'0'.repeat(64),programId:b.wallet};
  });
  f.login(a);f.login(b);
  await assert.rejects(f.s.claim(b.wallet,{opening}),{status:409});
  const [r1,r2]=await Promise.all([f.s.claim(a.wallet,{opening}),f.s.claim(a.wallet,{opening})]);
  assert.deepEqual(r1,r2);assert.equal(r1.receipt.wallet,a.wallet);assert.equal(r1.ids.length,3);
  const data=f.s.state(a.wallet).state;
  assert.equal(data.instances.length,4);
  assert.equal(data.instances.filter(c=>c.vrf?.opening===opening).length,3);
  await assert.rejects(f.s.claim(b.wallet,{opening}),{status:403});
  const card=data.instances.find(c=>c.id===r1.ids[0]);
  assert.throws(()=>f.s.equip(b.wallet,{rank:card.rank,suit:card.suit,id:card.id}),{status:403});
  f.s.equip(a.wallet,{rank:card.rank,suit:card.suit,id:null});
  assert.equal(f.s.state(a.wallet).state.equippedByCard[card.cardKey],null);
  f.s.equip(a.wallet,card);
  assert.equal(f.s.state(a.wallet).state.equippedId,card.id);
  f.reopen();
  assert.equal(f.s.state(a.wallet).state.equippedByCard[card.cardKey],card.id);
  assert.equal(f.s.state(b.wallet).state.instances.length,1);
});
test('duel skins follow each wallet from hand to table and hidden slots share one independent deck back',async t=>{
  const f=fixture(t), a=identity(), b=identity(), seeds=new Map();
  // Two players can own different patterns for the exact same rank and suit.
  let face, firstSeed, secondSeed;
  for(let i=0; i<=52; i++) {
    const seed=i.toString(16).padStart(64,'0'), candidate=deriveCardIdentity(seed);
    if(seeds.has(candidate.cardKey)) {
      face=candidate;firstSeed=seeds.get(face.cardKey);secondSeed=seed;break;
    }
    seeds.set(candidate.cardKey,seed);
  }
  f.login(a,{device:random(),starter:firstSeed}); f.login(b,{device:random(),starter:secondSeed});
  const own={hand:[face],table:[]}, hidden={hand:[null,null,null],table:[]}, played={hand:[null,null,null],table:[face]};
  for(const [player,seed] of [[a,firstSeed],[b,secondSeed]]) {
    const print={id:'od1-'+seed,skinId:'classic',seed};
    assert.deepEqual(f.s.duelStyles(player.wallet,own),{back:print,faces:{[face.cardKey]:print}});
    assert.deepEqual(f.s.duelStyles(player.wallet,hidden),{back:print,faces:{}});
    assert.deepEqual(f.s.duelStyles(player.wallet,played),f.s.duelStyles(player.wallet,own));
  }
  f.s.equip(a.wallet,{...face,id:null});
  assert.deepEqual(f.s.duelStyles(a.wallet,own),f.s.duelStyles(a.wallet,hidden));
  assert.equal(f.s.duelStyles(b.wallet,own).faces[face.cardKey].seed,secondSeed);
  assert.deepEqual(f.s.duelStyles(identity().wallet,own),{back:null,faces:{}});
});

test('migration keeps stored card identities and styles without issuing unpaid cards from browser seeds',async t=>{
  const a=identity(),b=identity(),f=fixture(t);
  const device=random(),starter=random(),seed=random();
  f.login(a,{device,starter});f.login(b,{device,starter});
  assert.equal(f.s.state(a.wallet).state.equippedId,'od1-'+starter);
  const [savedCard]=await derivePackInstances(seed,'atelier');
  const archived={type:'pack-card',pack:savedCard.packId,openingSeed:seed,slot:savedCard.slot,seed:savedCard.seed};
  const items=[{type:'starter',skin:'classic',seed:starter},archived,
    {type:'legacy',skin:'tide',seed:random()}];
  assert.equal((await f.s.importLocal(b.wallet,{device,items})).ownsArchive,false);
  const previous=new DatabaseSync(path.join(f.directory,'collections.sqlite'));
  previous.prepare('INSERT INTO cards VALUES (?,?,?,?)').run(a.wallet,savedCard.id,savedCard.cardKey,JSON.stringify(savedCard));
  previous.close();
  const before=f.s.state(a.wallet);
  await assert.rejects(f.s.importLocal(a.wallet,{device,items:[{type:'practice',pack:'atelier',seed}]}),{status:400});
  await assert.rejects(f.s.importLocal(a.wallet,{device,items:[{...archived,slot:1}]}),{status:400});
  const [otherCard]=await derivePackInstances(random(),'atelier');
  const unpaid={type:'pack-card',pack:otherCard.packId,openingSeed:otherCard.openingSeed,slot:0,seed:otherCard.seed};
  assert.equal((await f.s.importLocal(a.wallet,{device,items:[...items,unpaid]})).browserOnly,2);
  await f.s.importLocal(a.wallet,{device,items});
  const migrated=f.s.state(a.wallet);
  assert.equal(migrated.state.instances.length,2);assert.equal(migrated.revision,before.revision);
  assert.ok(migrated.state.instances.every(c=>!c.vrf));
  const style=migrated.state.instances.find(c=>c.openingSeed===seed);
  assert.deepEqual(style,savedCard);
  f.s.importStyles(a.wallet,{device,styles:[{...style,id:null}],equipped:style.id});
  assert.equal(f.s.state(a.wallet).state.equippedByCard[style.cardKey],null);
  f.s.equip(a.wallet,style);
  f.s.importStyles(a.wallet,{device,styles:[{...style,id:null}],equipped:'od1-'+starter});
  assert.equal(f.s.state(a.wallet).state.equippedId,style.id);
  assert.equal(f.s.state(a.wallet).state.equippedByCard[style.cardKey],style.id);
  assert.equal(f.s.state(b.wallet).state.instances.length,1);
});
test('collection HTTP signs in two independent clients, isolates other wallets and keeps the database private',async t=>{
  const directory=mkdtempSync(path.join(tmpdir(),'od-collection-http-'));
  const a=identity(),b=identity(),opening=identity().wallet;
  const receipt={wallet:a.wallet,opening,cluster:'devnet',programId:b.wallet,kind:0,nonce:random(),seed:random(),commitment:'0'.repeat(64)};
  const server=createGameServer({directory,verifyOpening:async address=>{
    if (address!==opening) throw Error('Unknown test opening.');
    return receipt;
  }});
  await new Promise(ok=>server.listen(0,'127.0.0.1',ok));
  t.after(async()=>{await new Promise(ok=>server.close(ok));rmSync(directory,{recursive:true,force:true});});
  const domain='127.0.0.1:'+server.address().port,root='http://'+domain;
  const req=async(action,data,cookie,origin=root)=>fetch(root+'/api/collection/'+action,{
    method:data?'POST':'GET',headers:{Origin:origin,...(cookie?{Cookie:cookie}:{}),...(data?{'Content-Type':'application/json'}:{})},
    body:data?JSON.stringify(data):undefined});
  const login=async who=>{
    const {nonce}=await (await req('challenge',{wallet:who.wallet})).json();
    const reply=await req('login',{wallet:who.wallet,nonce,signature:who.signature(nonce,domain)});
    assert.equal(reply.status,200);const cookie=reply.headers.get('set-cookie');assert.match(cookie,/HttpOnly/);assert.match(cookie,/SameSite=Strict/);
    return cookie.split(';')[0];
  };
  const first=await login(a),second=await login(a),foreign=await login(b);
  assert.equal((await req('state')).status,401);
  const retiredRequest={wallet:a.wallet,pack:'classic',request:random()};
  assert.equal((await req('practice',retiredRequest,first)).status,404);
  assert.equal((await req('practice',retiredRequest)).status,404);
  assert.equal((await (await req('state',null,second)).json()).state.instances.length,1);
  assert.equal((await req('claim',{wallet:a.wallet,opening:identity().wallet},first)).status,409);
  const pack=await (await req('claim',{wallet:a.wallet,opening},first)).json();
  assert.equal(pack.state.instances.length,4);
  assert.deepEqual((await (await req('state',null,second)).json()).state.instances,pack.state.instances);
  assert.equal((await req('claim',{wallet:a.wallet,opening},foreign)).status,409);
  assert.equal((await req('equip',{wallet:a.wallet},first,'https://other.example')).status,403);
  assert.equal((await fetch(root+'/collections.sqlite')).status,404);
  assert.equal((await fetch(root+'/collection-store.js')).status,404);
});
