import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {createBlitzDealer} from './blitz-dealer.js';
import {roundCommitment, shuffleRound, verifyRoundTranscript} from './blitz-shuffle.js';

const wallet = '3'.repeat(44);
const opening = '4'.repeat(44);
const programId = '5'.repeat(44);
const seed = 'a5'.repeat(32);
const zero = '00'.repeat(32);
const one = '01'.repeat(32);
const joinedHash = (...parts) => createHash('sha256').update(parts.join('\0')).digest('hex');

test('round shuffles all 52 distinct cards reproducibly under its commit and seed', () => {
  assert.equal(roundCommitment(zero, one),joinedHash('overdraw-round-v1','commit',zero,one));
  const cards = shuffleRound(zero,one,seed);
  assert.equal(new Set(cards.map(c=>c.rank+c.suit)).size,52);
  assert.deepEqual(shuffleRound(zero,one,seed),cards);
  assert.notDeepEqual(shuffleRound(zero,one,zero),cards);
  // Independently reproduce the words using the platform SHA-256 implementation.
  const streamKey = joinedHash('overdraw-round-v1','shuffle',zero,one,seed);
  const firstWord = parseInt(joinedHash('overdraw-round-v1','stream',streamKey,'0').slice(0,8),16);
  assert.ok(firstWord < 0x100000000 - 0x100000000 % 52);
  const source = ['♠','♥','♦','♣'].flatMap(suit=>['A','2','3','4','5','6','7','8','9','10','J','Q','K'].map(rank=>({rank,suit})));
  assert.deepEqual(cards[51], source[firstWord % 52]);
});

async function fixture(t, options={}) {
  const directory = await mkdtemp(path.join(tmpdir(),'overdraw-round-test-'));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  const config = {directory,
    verifyOpening:async (account,expected)=>({programId,wallet,opening:account,seed,cluster:'devnet',...expected}), ...options};
  return {dealer:createBlitzDealer(config), reopen:()=>createBlitzDealer(config)};
}

test('round transcript is private before reveal and draw retries survive competing workers and restarts', async t => {
  const {dealer,reopen} = await fixture(t);
  const {id,token,commitment} = await dealer.create({wallet});
  assert.equal(commitment.length,64);
  await assert.rejects(dealer.proof(id),{status:404});
  await assert.rejects(dealer.state(id,{token}),{status:409});
  await assert.rejects(dealer.reveal(id,{token:zero}),{status:403});
  const binding = await dealer.bind(id,{token,opening});
  assert.deepEqual(binding.view.bot.hand,[null,null,null]);
  assert.deepEqual(binding.view.observed.map(c=>c.index),[0,2,4]);
  assert.equal(binding.view.deck,undefined);
  assert.equal(binding.view.drawOwners,undefined);
  assert.equal(await dealer.proof(id).catch(e=>e.status),404);
  await assert.rejects(dealer.reveal(id,{token}),{status:409});
  assert.deepEqual(await reopen().bind(id,{token,opening}),binding);
  await assert.rejects(dealer.bind(id,{token,opening:programId}),{status:409});
  await assert.rejects(dealer.act(id,{token,revision:0,who:'bot',action:'auto'}),{status:409});
  const stand = {token,revision:0,who:'player',action:'stand'};
  const [initial,retry] = await Promise.all([dealer.act(id,stand),reopen().act(id,stand)]);
  assert.deepEqual(initial,retry);
  assert.deepEqual(initial.view.bot.hand,[null,null,null]);
  await assert.rejects(dealer.act(id,{...stand,action:'play',index:0}),{status:409});
  let result = initial;
  for (let i=0; !result.view.done && i<60; i++) {
    result=await reopen().act(id,{token,who:'bot',action:'auto',revision:result.revision});
  }
  assert.equal(result.view.done,true);
  assert.deepEqual(await reopen().act(id,stand),initial);
  const seen=result.view.observed;
  const proof = await dealer.reveal(id,{token});
  assert.deepEqual(proof,await reopen().proof(id));
  assert.deepEqual(proof,await reopen().reveal(id,{token}));
  assert.ok(proof.draws.length >= 6);
  assert.equal(proof.commitment,commitment);
  assert.equal(verifyRoundTranscript(proof,seen),true);
  assert.equal(verifyRoundTranscript({...proof,wallet:programId},seen),false);
  assert.equal(verifyRoundTranscript(proof,seen.slice(1)),true);
  assert.equal(verifyRoundTranscript(proof,[seen[0],seen[0]]),false);
  assert.equal(verifyRoundTranscript({...proof,duel:undefined}),false);
  assert.equal(verifyRoundTranscript({...proof,duel:{...proof.duel,actions:[]}}),false);
  assert.equal(verifyRoundTranscript({...proof,duel:{...proof.duel,winner:'forged'}}),false);
  const switched=structuredClone(proof);
  switched.draws[0].owner='bot';
  assert.equal(verifyRoundTranscript(switched),false);
  assert.equal(verifyRoundTranscript({...proof,secret:one},seen),false);
  assert.equal(verifyRoundTranscript({...proof,nonce:zero},seen),false);
  assert.equal(verifyRoundTranscript(proof,[{...seen[0],rank:'99'}]),false);
  await assert.rejects(dealer.act(id,{token,revision:result.revision,who:'player',action:'stand'}),{status:409});
});

test('foreign commitments and preselected wallets cannot bind; secrets expire and capacity recovers', async t => {
  let clock = 1;
  let override = {commitment:zero};
  const {dealer} = await fixture(t,{now:()=>clock,ttl:1000,maxRounds:1,
    verifyOpening:async (account,expected)=>({programId,wallet,opening:account,seed,cluster:'devnet',...expected,...override})});
  const {id,token} = await dealer.create({wallet});
  await assert.rejects(dealer.bind(id,{token,opening}),{status:409});
  override={nonce:zero};
  await assert.rejects(dealer.bind(id,{token,opening}),{status:409});
  override={wallet:opening};
  await assert.rejects(dealer.bind(id,{token,opening}),{status:409});
  override={};
  await dealer.bind(id,{token,opening});
  await assert.rejects(dealer.create({wallet}),{status:503});
  clock+=1000;
  await assert.rejects(dealer.state(id,{token}),{status:410});
  assert.notEqual((await dealer.create({wallet})).id,id);
});
