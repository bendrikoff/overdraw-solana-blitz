import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import * as web3 from '@solana/web3.js';
import {PublicKey} from '@solana/web3.js';
import {PACKS, PACK_TREASURY, packReceipt} from './collection.js';
import {decodeOpening, encode58, requestInstruction, requestVrf, readVerifiedOpening, acknowledgeVrf, explorerUrl,prepareSharedDeal} from './blitz-client.js';
import {DEVNET_GENESIS, VRF_QUEUE, VRF_PROGRAM} from './blitz-config.js';
import {openingReport} from './chain/verify-opening.mjs';

const hash = value => createHash('sha256').update(value).digest();
const tag = value => hash(value).subarray(0, 8);
const nonce = '11'.repeat(32);
const commitment = '22'.repeat(32);
const seed = '33'.repeat(32);
const ownerBytes = Buffer.alloc(32, 7);

function accountData(kind = 2) {
  return Buffer.concat([tag('account:Opening'), ownerBytes, Buffer.from(nonce, 'hex'), Buffer.of(kind),
    Buffer.from(kind === 2 ? commitment : '00'.repeat(32), 'hex'), Buffer.of(1), Buffer.from(seed, 'hex')]);
}

class TestKey {
  constructor(id) { this.id = id instanceof Uint8Array ? Buffer.from(id).toString('hex') : id; }
  toBytes() { return Buffer.from(this.id, 'hex'); }
  toBase58() { return this.id; }
  equals(other) { return this.id === other.id; }
  static findProgramAddressSync(parts, program) {
    return [new TestKey(hash(Buffer.concat([...parts, Buffer.from(program.id)])).toString('hex')), 253];
  }
}
const sdk = {
  PublicKey: TestKey,
  SystemProgram: {programId: new TestKey('system')},
  SYSVAR_SLOT_HASHES_PUBKEY: new TestKey('slot-hashes'),
  TransactionInstruction: class { constructor(args) { Object.assign(this, args); } }
};
const owner = new TestKey(ownerBytes);
const program = new TestKey('overdraw-program');
const opening = TestKey.findProgramAddressSync([Buffer.from('opening'), ownerBytes, Buffer.from(nonce, 'hex')], program)[0];

test('read-only proof report reproduces pack identities and rejects a transcript attached to another opening', async () => {
  const proof = {cluster: 'devnet', opening: VRF_QUEUE, programId: VRF_PROGRAM, wallet: VRF_QUEUE,
    nonce, kind: 0, commitment: '00'.repeat(32), seed: '00'.repeat(32)};
  const read = async (address, expected, opts) => {
    assert.equal(address, VRF_QUEUE);
    assert.deepEqual(opts, {evidence: true});
    return {...proof};
  };
  const pack = await openingReport(VRF_QUEUE, undefined, read);
  assert.equal(pack.algorithm, 'overdraw-pack-v1');
  assert.deepEqual(pack.cards.map(c => c.rank + c.suit), ['10♣', '6♦', '4♠']);
  assert.equal(new Set(pack.cards.map(c => c.instance)).size, 3);
  await assert.rejects(openingReport(VRF_QUEUE, {}, read), /round opening/);
  proof.kind = 2;
  proof.commitment = commitment;
  const round = await openingReport(VRF_QUEUE, undefined, read);
  assert.equal(round.type, 'round');
  assert.equal(round.transcript, undefined);
  await assert.rejects(openingReport(VRF_QUEUE, {...proof, opening: VRF_PROGRAM}, read), /transcript/);
});

test('VRF wire format matches the immutable round nonce, account discriminator and seven outer metas', () => {
  const ix = requestInstruction(sdk, program, owner, nonce, 2, commitment);
  assert.deepEqual([...ix.data], [...tag('global:request_randomness'), ...Buffer.from(nonce, 'hex'), 2, ...Buffer.from(commitment, 'hex')]);
  assert.deepEqual(ix.keys.map(key => [key.pubkey.id, key.isSigner, key.isWritable]), [
    [owner.id, true, true], [opening.id, false, true], [VRF_QUEUE, false, true], ['system', false, false],
    [TestKey.findProgramAddressSync([Buffer.from('identity')], program)[0].id, false, false],
    ['slot-hashes', false, false], [VRF_PROGRAM, false, false]
  ]);
  const decoded = decodeOpening(accountData());
  assert.deepEqual({...decoded, ownerBytes: Buffer.from(decoded.ownerBytes)}, {ownerBytes, nonce, kind: 2, commitment, fulfilled: true, seed});
  for (const offset of [0, 72, 105]) {
    const damaged = accountData();
    damaged[offset] = 99;
    assert.throws(() => decodeOpening(damaged), /format/);
  }
  assert.throws(() => decodeOpening(accountData().subarray(8)), /format/);
  assert.throws(() => requestInstruction(sdk, program, owner, nonce, 1, commitment), /zero/);
  assert.throws(() => requestInstruction(sdk, program, owner, undefined, 2, commitment), /round/);
  assert.throws(() => explorerUrl('javascript:alert(1)'), /Invalid/);
});

test('each pack signs its displayed price and treasury and preserves the finalized payment on every card', () => {
  for (const pack of PACKS) {
    const ix = requestInstruction(sdk, program, owner, nonce, pack.kind, '00'.repeat(32));
    assert.deepEqual(Buffer.from(ix.data.subarray(0, 8)), tag('global:buy_pack'));
    assert.equal(ix.data.length, 49);
    assert.equal(ix.data[40], pack.kind);
    assert.equal(Buffer.from(ix.data).readBigUInt64LE(41), BigInt(pack.priceLamports));
    assert.deepEqual(ix.keys.at(-1), {pubkey:new TestKey(PACK_TREASURY), isSigner:false, isWritable:true});
    const price = Buffer.alloc(8);
    price.writeBigUInt64LE(BigInt(pack.priceLamports));
    const paid = Buffer.concat([accountData(pack.kind), price, new PublicKey(PACK_TREASURY).toBuffer()]);
    const proof = {...decodeOpening(paid), cluster:'devnet', wallet:VRF_QUEUE, opening:VRF_QUEUE, programId:VRF_PROGRAM};
    const receipt = packReceipt(pack.id, proof);
    assert.equal(receipt.paidLamports, pack.priceLamports);
    assert.equal(receipt.treasury, PACK_TREASURY);
    assert.equal(decodeOpening(accountData(pack.kind)).paidLamports, undefined);
    for (const i of [138,146]) {
      const wrong = Buffer.from(paid);
      wrong[i] ^= 1;
      assert.throws(() => decodeOpening(wrong), /payment/);
    }
    assert.throws(() => packReceipt(pack.id, {...proof, paidLamports:0}), /payment/);
  }
});

test('pack approval preserves the simulated message, rejects altered payments, and recovers both signed formats', async t => {
  const payer = web3.Keypair.generate();
  const program = web3.Keypair.generate().publicKey;
  const blockhash = web3.Keypair.generate().publicKey.toBase58();
  const values = new Map(), sent = [];
  let pack, simulated, response = 'approved', signatures = 0, insufficient = false;
  class Connection {
    async getGenesisHash() { return DEVNET_GENESIS; }
    async getAccountInfo(address) { return address.equals(program) ? {executable: true} : null; }
    async getLatestBlockhash() { return {blockhash, lastValidBlockHeight: 100}; }
    async getBlockHeight() { return 50; }
    async getSignatureStatuses() { return {value: [null]}; }
    async getBalance() { return 0; }
    async getMinimumBalanceForRentExemption(size) { assert.equal(size, 178); return 2000000; }
    async getFeeForMessage() { return {value: 5000}; }
    async simulateTransaction(tx, options) {
      assert.deepEqual(options, {commitment: 'confirmed', sigVerify: false, replaceRecentBlockhash: false});
      simulated = Buffer.from(tx.message.serialize());
      return {value: {err: insufficient ? 'InsufficientFundsForFee' : null}};
    }
    async sendRawTransaction(wire) { sent.push(Buffer.from(wire)); throw Error('Lost submission response'); }
  }
  const wallet = {
    publicKey: payer.publicKey, isConnected: true, connect: () => assert.fail('already connected'),
    signTransaction(tx) {
      signatures++;
      assert.deepEqual(tx.serializeMessage(), simulated);
      // An unsigned message without a budget is eligible for Phantom's automatic priority fee.
      if (!tx.instructions.some(ix => ix.programId.equals(web3.ComputeBudgetProgram.programId))) {
        tx.add(web3.ComputeBudgetProgram.setComputeUnitPrice({microLamports: 400000}));
      }
      if (response === 'unsigned') return tx;
      if (response === 'changed') tx.instructions.at(-1).keys.at(-1).pubkey = web3.Keypair.generate().publicKey;
      tx.sign(payer);
      if (response === 'invalid') tx.signature[0] ^= 1;
      return tx;
    }
  };
  const globals = {
    window: {solana: wallet, solanaWeb3: {...web3, Connection}},
    document: {createElement: () => ({}), head: {append: tag => tag.onload()}},
    localStorage: {getItem: k => values.get(k) ?? null, setItem: (k,v) => values.set(k,v)},
    navigator: {locks: {request: (_key, action) => action()}},
    fetch: async () => Response.json({programId: program.toBase58()})
  };
  for (const [name, value] of Object.entries(globals)) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, {value, configurable: true});
    t.after(() => previous ? Object.defineProperty(globalThis, name, previous) : delete globalThis[name]);
  }
  // Each browser document caches its own loaded SDK.
  const browser = await import('./blitz-client.js?pack-approval-test');
  const buy = () => browser.requestVrf({kind: pack.kind, nonce, expectedWallet: payer.publicKey.toBase58()});
  for (pack of PACKS) {
    values.clear();
    const before = signatures;
    await assert.rejects(buy(), /did not confirm submission/);
    const wire = sent.at(-1), tx = web3.Transaction.from(wire);
    assert.deepEqual(tx.serializeMessage(), simulated);
    assert.ok(tx.verifySignatures());
    const [limit, price, instruction] = tx.instructions;
    assert.equal(tx.instructions.length, 3);
    assert.equal(web3.ComputeBudgetInstruction.decodeSetComputeUnitLimit(limit).units, 200000);
    assert.equal(web3.ComputeBudgetInstruction.decodeSetComputeUnitPrice(price).microLamports, 0n);
    assert.deepEqual(instruction.data, Buffer.from(requestInstruction(web3, program, payer.publicKey, nonce, pack.kind, '00'.repeat(32)).data));
    assert.ok(instruction.keys.at(-1).pubkey.equals(new PublicKey(PACK_TREASURY)));
    await assert.rejects(buy(), /did not confirm submission/);
    assert.deepEqual(sent.at(-1), wire);
    const legacy = new web3.Transaction({feePayer: payer.publicKey, recentBlockhash: blockhash}).add(instruction);
    legacy.sign(payer);
    const [key, record] = [...values.entries()][0];
    values.set(key, JSON.stringify({...JSON.parse(record), signature: encode58(legacy.signature), wire: legacy.serialize().toString('base64')}));
    await assert.rejects(buy(), /did not confirm submission/);
    assert.deepEqual(sent.at(-1), legacy.serialize());
    assert.equal(signatures, before + 1);
  }
  pack = PACKS[0];
  const broadcasts = sent.length;
  values.clear();
  insufficient = true;
  const approvals = signatures;
  await assert.rejects(buy(), /needs 0\.012505 Devnet SOL/);
  assert.equal(signatures, approvals);
  insufficient = false;
  for (const [answer, error] of [['changed', /changed the prepared/], ['unsigned', /without signing/], ['invalid', /could not be verified/]]) {
    response = answer;
    await assert.rejects(buy(), error);
    assert.equal(JSON.parse([...values.values()][0]).wire, undefined);
  }
  assert.equal(sent.length, broadcasts);
});

test('finalized receipt is bound to the deployed program, PDA, round and wallet; resumption never signs twice', async t => {
  const values = new Map();
  const storage = {getItem: k => values.get(k) ?? null, setItem: (k, v) => values.set(k, v), removeItem: k => values.delete(k)};
  let genesis = DEVNET_GENESIS;
  let accountOwner = program;
  let fulfilled = 1;
  let signCalls = 0;
  let exists = true;
  let loseResponse = false;
  let lastSigned;
  const broadcasts = [];
  const depths = [];
  class Transaction {
    constructor({feePayer,blockhash,recentBlockhash}) { this.feePayer = feePayer;this.recentBlockhash=blockhash || recentBlockhash;this.instructions=[]; }
    add(...ix) { this.instructions.push(...ix); return this; }
    serializeMessage() { return Buffer.concat(this.instructions.map(ix=>ix.data)); }
    compileMessage() {return this.serializeMessage();}
    verifySignatures() { return Boolean(this.signature); }
    serialize() { return Buffer.concat([this.signature, this.serializeMessage()]); }
    static from(wire) {
      assert.deepEqual([...wire], [...lastSigned.serialize()]);
      return lastSigned;
    }
  }
  class Connection {
    async getGenesisHash() { return genesis; }
    async getAccountInfo(address, depth) {
      if (address.equals(program)) return {executable: true};
      depths.push(depth);
      if (!exists) return null;
      const data = accountData();
      data[105] = fulfilled;
      return {data, owner: accountOwner, executable: false};
    }
    async getSignaturesForAddress() { return []; }
    async getLatestBlockhash() { return {blockhash: 'recent', lastValidBlockHeight: 199}; }
    async simulateTransaction() {return {value:{err:null}};}
    async getBlockHeight() { return 101; }
    async getSignatureStatuses() { return {value: [null]}; }
    async sendRawTransaction(wire) {
      broadcasts.push(Buffer.from(wire));
      if (loseResponse) throw new Error('Connection reset');
      exists = true;
      return '1'.repeat(63) + '2';
    }
  }
  const wallet = {publicKey: owner, connect: async () => ({publicKey: owner}), signTransaction: tx => {
    signCalls++;
    tx.signature = Buffer.alloc(64);
    tx.signature[63] = 1;
    lastSigned = tx;
    return tx;
  }};
  const scope = {
    window: {solanaWeb3: {...sdk, Connection, Transaction,VersionedTransaction:class {},
      ComputeBudgetProgram:{setComputeUnitLimit:()=>({data:Buffer.of(2)}),setComputeUnitPrice:()=>({data:Buffer.of(3)})}}, solana: wallet},
    document: {head: {append(script) { script.onload(); }}, createElement() { return {}; }},
    fetch: async () => new Response(JSON.stringify({programId: program.id}), {headers: {'Content-Type': 'application/json'}}),
    localStorage: storage,
    navigator: {locks: {request: (_name, fn) => fn()}}
  };
  for (const [key, value] of Object.entries(scope)) {
    const original = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, {value, configurable: true});
    t.after(() => original ? Object.defineProperty(globalThis, key, original) : delete globalThis[key]);
  }
  const args = {kind: 2, commitment, nonce};
  await assert.rejects(requestVrf({...args, expectedWallet: 'different-wallet'}), /select this address in your wallet/);
  assert.equal(values.size, 0);
  const receipt = await requestVrf(args);
  assert.deepEqual(await requestVrf(args), receipt);
  assert.equal(signCalls, 0);
  assert.deepEqual(depths, ['confirmed', 'finalized', 'confirmed', 'finalized']);
  assert.equal(receipt.seed, seed);
  assert.equal(values.size, 1);
  assert.deepEqual(await readVerifiedOpening(opening.id, receipt), receipt);
  await assert.rejects(readVerifiedOpening('wrong-PDA'), /PDA/);
  for (const field of ['programId', 'wallet', 'nonce', 'kind', 'commitment', 'seed', 'cluster']) {
    await assert.rejects(readVerifiedOpening(opening.id, {[field]: 'wrong'}), new RegExp(field));
  }
  accountOwner = new TestKey('wrong-program');
  await assert.rejects(readVerifiedOpening(opening.id), /owner/);
  accountOwner = program;
  fulfilled = 0;
  await assert.rejects(readVerifiedOpening(opening.id), /oracle/);
  genesis = 'mainnet';
  await assert.rejects(readVerifiedOpening(opening.id), /different network/);
  await acknowledgeVrf({...receipt, opening: 'different'});
  assert.equal(values.size, 1);
  await acknowledgeVrf(receipt);
  await acknowledgeVrf(receipt);
  assert.equal(values.size, 0);

  genesis = DEVNET_GENESIS;
  fulfilled = 1;
  exists = false;
  loseResponse = true;
  await assert.rejects(requestVrf(args), /RPC/);
  assert.equal(values.size, 1);
  assert.equal(signCalls, 1);
  loseResponse = false;
  assert.deepEqual(await requestVrf(args), receipt);
  assert.equal(signCalls, 1);
  assert.equal(broadcasts.length, 2);
  assert.deepEqual(broadcasts[0], broadcasts[1]);

  await acknowledgeVrf(receipt);
  exists=false;loseResponse=true;
  const round={id:nonce,commitment,signer:owner.toBase58()};
  const prepared=await prepareSharedDeal(round);
  assert.equal(signCalls,1,'preparation never opens the wallet');
  await assert.rejects(prepared.submit(),{dealSigned:true});
  assert.equal(signCalls,2);
  wallet.publicKey=null;loseResponse=false;
  assert.equal((await prepareSharedDeal(round)).submitted,true);
  assert.equal(signCalls,2,'no second signature after returning from the wallet or reloading');
  assert.deepEqual(broadcasts[2],broadcasts[3]);
  assert.equal((await prepareSharedDeal(round)).submitted,true);
  assert.equal(broadcasts.length,4,'already confirmed requests are not rebroadcast');
});
