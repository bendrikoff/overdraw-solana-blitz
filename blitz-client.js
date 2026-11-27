import {PACKS, PACK_TREASURY} from './collection.js';
import {formatSol} from './wager.js';
import {DEVNET_GENESIS, VRF_PROGRAM, VRF_QUEUE, getBlitzConfig} from './blitz-config.js';
import {sha256, toHex} from './procedural-seed.js';
import {prepareDevnetSigner} from './stake-wallet.js';

export {getBlitzConfig};
const zero = '00'.repeat(32);
const hex32 = /^[0-9a-f]{64}$/;
const alphabet = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const prefix = new TextEncoder();
const requestTag = sha256('global:request_randomness').slice(0, 8);
const buyTag = sha256('global:buy_pack').slice(0, 8);
const fulfillTag = sha256('global:fulfill_randomness').slice(0, 8);
const openingTag = sha256('account:Opening').slice(0, 8);
const sameBytes = (first, second) => first.length === second.length && first.every((v, i) => v === second[i]);
const fromHex = str => Uint8Array.from(str.match(/../g), pair => parseInt(pair, 16));
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
let browserSdk;
const paidOpeningBytes = 178;
// Standard base-layer MagicBlock request, in lamports (normal priority).
const vrfRequestFee = 500_000;
let packFeeQuote;

export function explorerUrl(value, type = 'address') {
  if (!['address', 'tx'].includes(type)) throw new Error('Invalid Explorer link type.');
  const pattern = type === 'tx' ? /^[1-9A-HJ-NP-Za-km-z]{64,88}$/ : /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
  if (!pattern.test(value)) throw new Error('Invalid address or signature for Solana Explorer.');
  return 'https://explorer.solana.com/' + type + '/' + value + '?cluster=devnet';
}

export async function loadSdk() {
  if (typeof window === 'undefined') return import('@solana/web3.js');
  if (!browserSdk) {
    browserSdk = new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = '/vendor/solana-web3.js';
      script.onload = () => window.solanaWeb3?.PublicKey
        ? resolve(window.solanaWeb3) : reject(new Error('Could not load the Solana SDK.'));
      script.onerror = () => reject(new Error('The Solana SDK is unavailable. Install the server dependencies with npm install.'));
      document.head.append(script);
    }).catch(error => { browserSdk = undefined; throw error; });
  }
  return browserSdk;
}

export function walletProvider() {
  const provider = collectionWalletProvider();
  if (!provider?.connect || !provider.signTransaction) throw new Error('Open the game in a browser with a Solana wallet such as Phantom, and enable Devnet in the wallet.');
  return provider;
}

async function connectProvider(provider) {
  try {
    const session = await provider.connect();
    const address = (session?.publicKey || provider.publicKey)?.toBase58();
    if (!address) throw new Error('The wallet did not return an address.');
    return address;
  } catch (error) {
    if (error?.code === 4001) throw new Error('Wallet connection cancelled.');
    throw error;
  }
}

export function connectVrfWallet() { return connectProvider(walletProvider()); }

export function connectedProfileWallet() {
  const provider = collectionWalletProvider();
  return provider?.signMessage && provider.isConnected !== false ? provider.publicKey?.toBase58() || null : null;
}

export async function connectProfileWallet() {
  const owner = connectedProfileWallet();
  if (owner) return owner;
  const provider = collectionWalletProvider();
  if (!provider?.connect || !provider.signMessage) throw Error('Open the game in a Solana wallet browser to save your avatar.');
  return connectProvider(provider);
}

export async function signWalletMessage(wallet, message) {
  const provider = collectionWalletProvider();
  if (!provider?.signMessage) throw new Error('This wallet must support signing a message.');
  if (provider.publicKey?.toBase58() !== wallet) throw new Error('Your wallet changed. Connect again.');
  const signed = await provider.signMessage(new TextEncoder().encode(message), 'utf8');
  if (provider.publicKey?.toBase58() !== wallet) throw new Error('Your wallet changed. Connect again.');
  return toHex(signed.signature || signed);
}

export const signMatchSeat = signWalletMessage;

export function collectionWalletProvider() {
  return globalThis.window?.phantom?.solana || globalThis.window?.solana;
}

export function connectedDuelWallet() {
  const provider = collectionWalletProvider();
  return provider && provider.isConnected !== false && provider.signMessage && provider.signTransaction
    ? provider.publicKey?.toBase58() || null : null;
}

function validatedArgs({kind, nonce, commitment = zero}) {
  if (![0, 1, 2].includes(kind) || !hex32.test(commitment) || (nonce !== undefined && !hex32.test(nonce))) {
    throw new Error('Invalid VRF request parameters.');
  }
  if (kind === 2 && (!nonce || commitment === zero)) throw new Error('A round requires its identifier and the server secret hash.');
  if (kind !== 2 && commitment !== zero) throw new Error('The round hash must be zero for a pack opening.');
  return {kind, commitment, nonce};
}

async function connectionForConfig() {
  const {programId, rpcUrl} = await getBlitzConfig();
  if (!programId) throw new Error('The Overdraw program is not configured for Devnet yet.');
  const sdk = await loadSdk();
  const program = new sdk.PublicKey(programId);
  const rpc = new sdk.Connection(rpcUrl, {commitment: 'finalized', disableRetryOnRateLimit: true,
    fetch:(url,options)=>fetch(url,{...options,signal:AbortSignal.timeout(12000)})});
  if (await rpc.getGenesisHash() !== DEVNET_GENESIS) throw new Error('The RPC is connected to a different network. Overdraw uses Solana Devnet.');
  const deployment = await rpc.getAccountInfo(program, 'finalized');
  if (!deployment?.executable) throw new Error('No executable program is deployed at the Overdraw Devnet address yet.');
  return {sdk, rpc, program};
}

export async function estimatedPackFees({rpcUrl}) {
  if (packFeeQuote?.rpcUrl === rpcUrl && Date.now() < packFeeQuote.expires) return packFeeQuote.lamports;
  const sdk = await loadSdk();
  const rpc = new sdk.Connection(rpcUrl, {commitment: 'confirmed', disableRetryOnRateLimit: true});
  const [genesis, rent, block] = await Promise.all([
    rpc.getGenesisHash(), rpc.getMinimumBalanceForRentExemption(paidOpeningBytes), rpc.getLatestBlockhash()
  ]);
  if (genesis !== DEVNET_GENESIS || !Number.isSafeInteger(rent) || rent <= 0) throw new Error('Pack fee estimate unavailable.');
  // getFeeForMessage only quotes a single-signature message. Nothing is signed or sent.
  const payer = new sdk.PublicKey(PACK_TREASURY);
  const message = new sdk.Transaction({feePayer: payer, ...block}).add(sdk.SystemProgram.transfer({
    fromPubkey: payer, toPubkey: new sdk.PublicKey(VRF_QUEUE), lamports: 0
  })).compileMessage();
  const {value: fee} = await rpc.getFeeForMessage(message);
  if (!Number.isSafeInteger(fee) || fee < 0) throw new Error('Pack fee estimate unavailable.');
  const lamports = rent + fee + vrfRequestFee;
  packFeeQuote = {rpcUrl, lamports, expires: Date.now() + 60_000};
  return lamports;
}

function openingAddress(sdk, program, wallet, nonce) {
  return sdk.PublicKey.findProgramAddressSync([prefix.encode('opening'), wallet.toBytes(), fromHex(nonce)], program)[0];
}

// Anchor Opening: discriminator, payer, nonce, kind, commitment, fulfilled, randomness.
export function decodeOpening(data) {
  if (!(data instanceof Uint8Array) || ![138, paidOpeningBytes].includes(data.length) || !sameBytes(data.subarray(0, 8), openingTag) ||
      data[72] > 2 || data[105] > 1) throw new Error('The account does not match the Overdraw Opening format.');
  const sale = {};
  if (data.length === paidOpeningBytes) {
    const pack = PACKS.find(p => p.kind === data[72]);
    const amount = new DataView(data.buffer, data.byteOffset, data.byteLength).getBigUint64(138, true);
    const treasury = encode58(data.subarray(146, 178));
    if (!pack || amount !== BigInt(pack.priceLamports) || treasury !== PACK_TREASURY) throw new Error('Invalid Devnet pack payment.');
    Object.assign(sale, {paidLamports: pack.priceLamports, treasury});
  }
  return {
    ...sale, ownerBytes: data.slice(8, 40), nonce: toHex(data.subarray(40, 72)), kind: data[72],
    commitment: toHex(data.subarray(73, 105)), fulfilled: data[105] === 1, seed: toHex(data.subarray(106, 138))
  };
}

function accountProof(ctx, address, account, expected) {
  if (!account.owner.equals(ctx.program) || account.executable) throw new Error('The opening account owner does not match the Overdraw program.');
  const state = decodeOpening(account.data);
  const owner = new ctx.sdk.PublicKey(state.ownerBytes);
  const canonical = openingAddress(ctx.sdk, ctx.program, owner, state.nonce);
  if (!address.equals(canonical)) throw new Error('The opening PDA does not match the owner and request identifier.');
  const proof = {
    programId: ctx.program.toBase58(), opening: address.toBase58(), wallet: owner.toBase58(), cluster: 'devnet',
    nonce: state.nonce, kind: state.kind, commitment: state.commitment, seed: state.seed
  };
  if (state.paidLamports !== undefined) Object.assign(proof, {paidLamports: state.paidLamports, treasury: state.treasury});
  validatedArgs(proof);
  for (const field of ['programId','opening','wallet','cluster','nonce','kind','commitment','seed','paidLamports','treasury']) {
    if (expected[field] !== undefined && expected[field] !== proof[field]) throw new Error('Opening data does not match: ' + field + '.');
  }
  return {proof, fulfilled: state.fulfilled};
}

export async function readVerifiedOpening(opening, expected = {}, {evidence = false} = {}) {
  const ctx = await connectionForConfig();
  const address = new ctx.sdk.PublicKey(opening);
  const account = await ctx.rpc.getAccountInfo(address, 'finalized');
  if (!account) throw new Error('The opening account has not been found on Devnet yet.');
  const {proof, fulfilled} = accountProof(ctx, address, account, expected);
  if (!fulfilled) throw new Error('The oracle has not recorded a finalized VRF response yet.');
  return evidence ? attachEvidence(ctx, proof) : proof;
}

// Read the canonical accounts for active rounds in one RPC batch per commitment.
// A confirmed request can be displayed immediately. Only finalized randomness can start play.
export function createDealReader() {
  let context, expires=0;
  return async function readDeals(rounds) {
    if (!context || Date.now()>=expires) {
      expires=Date.now()+60000;
      context=connectionForConfig().catch(error=>{context=null;throw error;});
    }
    const ctx=await context;
    const addresses=rounds.map(r=>openingAddress(ctx.sdk,ctx.program,new ctx.sdk.PublicKey(r.wallet),r.nonce));
    const settled=await ctx.rpc.getMultipleAccountsInfo(addresses,'finalized');
    const missing=addresses.flatMap((address,i)=>settled[i]?[]:[i]);
    const recent=missing.length?await ctx.rpc.getMultipleAccountsInfo(missing.map(i=>addresses[i]),'confirmed'):[];
    const accounts=settled.slice();
    missing.forEach((index,i)=>{accounts[index]=recent[i];});
    return accounts.map((account,i)=>{
      if (!account) return null;
      try {
        const {proof,fulfilled}=accountProof(ctx,addresses[i],account,rounds[i]);
        return {opening:proof.opening,proof:settled[i] && fulfilled?proof:null};
      } catch {return null;} // An unrelated account must not interrupt the other rooms in this batch.
    });
  };
}

function requestData(nonce, kind, commitment, priceLamports) {
  const paid = priceLamports !== undefined;
  const data = new Uint8Array(paid ? 49 : 73);
  data.set(paid ? buyTag : requestTag);
  data.set(fromHex(nonce), 8);
  data[40] = kind;
  if (paid) new DataView(data.buffer).setBigUint64(41, BigInt(priceLamports), true);
  else data.set(fromHex(commitment), 41);
  return data;
}

export function requestInstruction(sdk, program, owner, nonce, kind, commitment) {
  validatedArgs({kind, nonce, commitment});
  if (!hex32.test(nonce)) throw new Error('An opening requires a request identifier.');
  const address = openingAddress(sdk, program, owner, nonce);
  const identity = sdk.PublicKey.findProgramAddressSync([prefix.encode('identity')], program)[0];
  const meta = (pubkey, isWritable = false, isSigner = false) => ({pubkey, isSigner, isWritable});
  const pack = PACKS.find(p => p.kind === kind);
  const keys = [meta(owner, true, true), meta(address, true), meta(new sdk.PublicKey(VRF_QUEUE), true),
    meta(sdk.SystemProgram.programId), meta(identity), meta(sdk.SYSVAR_SLOT_HASHES_PUBKEY), meta(new sdk.PublicKey(VRF_PROGRAM))];
  if (pack) keys.push(meta(new sdk.PublicKey(PACK_TREASURY), true));
  return new sdk.TransactionInstruction({programId: program, keys, data: requestData(nonce, kind, commitment, pack?.priceLamports)});
}

export function encode58(bytes) {
  let value = 0n;
  for (const byte of bytes) value = value * 256n + BigInt(byte);
  let result = '';
  while (value > 0n) {
    result = alphabet[Number(value % 58n)] + result;
    value /= 58n;
  }
  let zeros = 0;
  while (zeros < bytes.length && bytes[zeros] === 0) zeros++;
  return '1'.repeat(zeros) + result;
}

async function attachEvidence(ctx, proof) {
  const address = new ctx.sdk.PublicKey(proof.opening);
  // The account contents and PDA are authoritative even on RPCs without transaction history.
  try {
    const history = await ctx.rpc.getSignaturesForAddress(address, {limit: 8}, 'finalized');
    const nonce = fromHex(proof.nonce);
    const callbackData = encode58([...fulfillTag, ...fromHex(proof.seed), ...nonce]);
    const request = encode58(requestData(proof.nonce, proof.kind, proof.commitment, proof.paidLamports));
    for (const item of history.filter(item => !item.err)) {
      const tx = await ctx.rpc.getParsedTransaction(item.signature, {commitment: 'finalized', maxSupportedTransactionVersion: 0});
      if (!tx?.meta || tx.meta.err) continue;
      const instructions = [...tx.transaction.message.instructions,
        ...(tx.meta.innerInstructions || []).flatMap(group => group.instructions)];
      for (const ix of instructions) {
        if (!ix.programId.equals(ctx.program) || !ix.accounts?.[1]?.equals(address)) continue;
        if (ix.data === callbackData) proof.fulfillSignature = item.signature;
        if (ix.data === request) proof.requestSignature = item.signature;
      }
      if (proof.requestSignature && proof.fulfillSignature) break;
    }
  } catch {
    // A node can prune transaction history or throttle this optional lookup.
  }
  return proof;
}

function pendingKey(programId, wallet, kind, commitment, roundNonce) {
  return ['overdraw-vrf:devnet:v1', programId, wallet, kind, commitment, kind === 2 ? roundNonce : 'pack'].join(':');
}

export function pendingPackOpening(programId, wallet, kind) {
  if (!programId || !wallet) return null;
  try {
    const saved = JSON.parse(localStorage.getItem(pendingKey(programId, wallet, kind, zero)));
    if (saved?.wallet === wallet && saved.programId === programId && saved.kind === kind && saved.signature && saved.opening) return saved.opening;
  } catch {}
  return null;
}

function savePending(key, entry) {
  try { localStorage.setItem(key, JSON.stringify(entry)); }
  catch { throw new Error('Enable storage in this browser before submitting a VRF request.'); }
}

function pendingRecord(key, {wallet, programId, kind, nonce, commitment}) {
  const stored = localStorage.getItem(key);
  if (stored !== null) {
    const entry = JSON.parse(stored);
    if (entry.wallet !== wallet || entry.programId !== programId || entry.kind !== kind ||
        entry.commitment !== commitment || !hex32.test(entry.nonce) || (nonce && entry.nonce !== nonce)) {
      throw new Error('The saved VRF request does not match this opening.');
    }
    return entry;
  }
  const next = {wallet, programId, kind, commitment, nonce: nonce ?? toHex(crypto.getRandomValues(new Uint8Array(32)))};
  savePending(key, next);
  return next;
}

function transactionLock(key, action) {
  if (!globalThis.navigator?.locks?.request) {
    throw new Error('To recover requests securely, open the game over HTTPS or localhost in a modern browser.');
  }
  return navigator.locks.request(key, action);
}

// Keep the fulfilled receipt pending until the consumer has durably credited all cards or bound the round.
export async function acknowledgeVrf(proof) {
  const key = pendingKey(proof.programId, proof.wallet, proof.kind, proof.commitment, proof.nonce);
  return transactionLock(key, () => {
    const entry = JSON.parse(localStorage.getItem(key));
    if (entry && entry.nonce === proof.nonce && entry.opening === proof.opening && entry.finished) localStorage.removeItem(key);
  });
}

function requestTransaction(sdk, owner, block, instruction, includeBudget = true) {
  const tx = new sdk.Transaction({feePayer: owner, ...block});
  // Quote the priority fee before signing so Phantom preserves the simulated message.
  if (includeBudget) tx.add(sdk.ComputeBudgetProgram.setComputeUnitLimit({units: 200000}),
    sdk.ComputeBudgetProgram.setComputeUnitPrice({microLamports: 0}));
  return tx.add(instruction);
}

function restoreWire(record, ctx, owner, instruction) {
  const wire = Uint8Array.from(atob(record.wire), char => char.charCodeAt(0));
  const tx = ctx.sdk.Transaction.from(wire);
  // Earlier versions saved a single-instruction request. Verify either exact message.
  const expected = requestTransaction(ctx.sdk, owner, {recentBlockhash: tx.recentBlockhash}, instruction, tx.instructions.length !== 1);
  if (!sameBytes(tx.serializeMessage(), expected.serializeMessage()) || !tx.signature || !tx.verifySignatures() ||
      encode58(tx.signature) !== record.signature) throw new Error('The signed request does not match the saved opening.');
  return wire;
}

async function prepareRequest(ctx, provider, owner, instruction, record, key, persist) {
  const {blockhash, lastValidBlockHeight} = await ctx.rpc.getLatestBlockhash('confirmed');
  const pack = PACKS.find(p => p.kind === record.kind);
  const purpose = pack ? 'pack purchase' : 'deal';
  const tx = requestTransaction(ctx.sdk, owner, {blockhash, lastValidBlockHeight}, instruction);
  const originalMessage = Uint8Array.from(tx.serializeMessage());
  const message = tx.compileMessage();
  const [sign, simulation] = await Promise.all([
    prepareDevnetSigner(ctx.sdk, provider, owner.toBase58(), purpose),
    ctx.rpc.simulateTransaction(new ctx.sdk.VersionedTransaction(message), {
      commitment: 'confirmed', sigVerify: false, replaceRecentBlockhash: false
    })
  ]);
  if (simulation.value.err) {
    const expired = 'The Devnet request expired. Try again for a fresh transaction.';
    if (simulation.value.err === 'BlockhashNotFound') throw Error(expired);
    const [balance, rent, fee] = await Promise.all([ctx.rpc.getBalance(owner, 'confirmed'),
      ctx.rpc.getMinimumBalanceForRentExemption(pack ? paidOpeningBytes : 138), ctx.rpc.getFeeForMessage(message, 'confirmed')]);
    if (fee.value === null) throw Error(expired);
    const cost = (pack?.priceLamports ?? 0) + rent + vrfRequestFee + fee.value;
    if (balance < cost) throw Error('Your wallet needs ' + formatSol(cost) + ' Devnet SOL for the ' + purpose +
      ' and has ' + formatSol(balance) + '.' + (pack ? '' : ' Your stake is already funded.'));
    throw Error('The ' + purpose + ' failed simulation on Solana Devnet. Please retry.');
  }
  return async ()=>{
    if (provider.publicKey?.toBase58() !== owner.toBase58()) throw new Error('The wallet address has changed. Connect the original wallet.');
    let signed;
    try { signed = await sign(tx); }
    catch (error) {
      if (error?.code === 4001) throw new Error('Signing cancelled. You can resume the same request later.');
      throw error;
    }
    if (!signed?.signature) throw new Error('The wallet returned without signing. Retry with the same wallet.');
    if (!sameBytes(originalMessage, signed.serializeMessage())) throw new Error('The wallet changed the prepared transaction. Nothing was sent.');
    if (!signed.verifySignatures()) throw new Error('The wallet signature could not be verified. Nothing was sent.');
    const wire=signed.serialize();
    record.signature=encode58(signed.signature);
    record.wire=btoa(String.fromCharCode(...wire));
    record.lastValidBlockHeight=lastValidBlockHeight;
    if (persist) return persist(wire);
    savePending(key,record);
    return wire;
  };
}

async function sendOpening(rpc,wire,signature) {
  const returned=await rpc.sendRawTransaction(wire,{skipPreflight:false,maxRetries:3,preflightCommitment:'confirmed'});
  if (returned!==signature) throw Error('The RPC returned a different transaction signature.');
}

async function submitOrResume(ctx, provider, owner, instruction, record, key, onStatus, approve) {
  let wire;
  if (record.wire) {
    const status = (await ctx.rpc.getSignatureStatuses([record.signature], {searchTransactionHistory: true})).value[0];
    if (status && !status.err) return;
    const height = await ctx.rpc.getBlockHeight('confirmed');
    if (!status && height <= record.lastValidBlockHeight) wire = restoreWire(record, ctx, owner, instruction);
    // A failed/expired transaction can be signed again only for this same immutable PDA.
  }
  if (!wire) {
    const pack = PACKS.find(p => p.kind === record.kind);
    const sign=await prepareRequest(ctx,provider,owner,instruction,record,key);
    onStatus(pack ? 'Confirm ' + formatSol(pack.priceLamports) + ' SOL for ' + pack.name + ' in your Devnet wallet.'
      : 'Confirm the VRF request in your Devnet wallet.', {opening: record.opening});
    wire = await approve(sign);
  }
  onStatus('Sending the signed request to Solana Devnet.', {opening: record.opening, requestSignature: record.signature});
  try {
    await sendOpening(ctx.rpc,wire,record.signature);
  } catch (error) {
    // Preflight and transport failures can race a successful prior broadcast. Keep the exact signed transaction.
    throw new Error('The RPC did not confirm submission. Retry with the same wallet. ' + (error?.message || ''));
  }
}

// The caller prepares before showing the button so Phantom opens from the player's tap.
// Reopening the page only replays previously signed bytes; a fresh signature always needs a tap.
export async function prepareSharedDeal({id:nonce,commitment,signer:wallet}) {
  validatedArgs({kind:2,nonce,commitment});
  const ctx=await connectionForConfig(),programId=ctx.program.toBase58(),owner=new ctx.sdk.PublicKey(wallet);
  const ix=requestInstruction(ctx.sdk,ctx.program,owner,nonce,2,commitment),address=ix.keys[1].pubkey;
  const key=pendingKey(programId,wallet,2,commitment,nonce);
  const fields={programId,wallet,kind:2,nonce,commitment};
  const expected={wallet,kind:2,nonce,commitment};
  return transactionLock(key,async()=>{
    const record=pendingRecord(key,fields);
    record.opening=address.toBase58();savePending(key,record);
    const account=await ctx.rpc.getAccountInfo(address,'confirmed');
    if (account) {accountProof(ctx,address,account,expected);return {submitted:true,programId};}
    async function deliver(wire) {
      try {await sendOpening(ctx.rpc,wire,record.signature);}
      catch(error) {throw Object.assign(new Error('Your deal signature was saved. Retrying submission to Devnet.'),{dealSigned:true,cause:error});}
    }
    if (record.wire) {
      const {value:[status]}=await ctx.rpc.getSignatureStatuses([record.signature],{searchTransactionHistory:true});
      if (status && !status.err) return {submitted:true,programId};
      if (!status && await ctx.rpc.getBlockHeight('confirmed')<=record.lastValidBlockHeight) {
        await deliver(restoreWire(record,ctx,owner,ix));
        return {submitted:true,programId};
      }
      delete record.signature;delete record.wire;delete record.finished;delete record.lastValidBlockHeight;
      savePending(key,record);
    }
    const refreshAt=Date.now()+35000;
    const sign=await prepareRequest(ctx,walletProvider(),owner,ix,record,key,wire=>transactionLock(key,()=>{
      // Two tabs can show a wallet prompt. Broadcast the first saved approval for this opening.
      const saved=pendingRecord(key,fields);
      if (saved.wire) {
        Object.assign(record,saved);
        return restoreWire(record,ctx,owner,ix);
      }
      savePending(key,record);
      return wire;
    }));
    return {programId,refreshAt,async submit(onSigned=()=>{}) {
      const wire=await sign();
      onSigned();
      await deliver(wire);
    }};
  });
}

export function clearDealRequest(programId,wallet,{id,commitment}) {
  if (programId) try {localStorage.removeItem(pendingKey(programId,wallet,2,commitment,id));} catch {}
}

export async function requestVrf({kind, nonce, commitment = zero, expectedWallet, onStatus = () => {}, approve = sign => sign()}) {
  const args = validatedArgs({kind, nonce, commitment});
  onStatus('Checking the network and Overdraw program.');
  const ctx = await connectionForConfig();
  const programId = ctx.program.toBase58();
  onStatus('Connect your Devnet wallet.');
  const provider = walletProvider();
  const wallet = (provider.isConnected && provider.publicKey?.toBase58()) || await connectProvider(provider);
  if (expectedWallet && wallet !== expectedWallet) throw new Error('To continue, select this address in your wallet: ' + expectedWallet + '.');
  const owner = new ctx.sdk.PublicKey(wallet);
  const key = pendingKey(programId, wallet, kind, commitment, nonce);
  return transactionLock(key, async () => {
    const record = pendingRecord(key, {wallet, programId, ...args});
    const address = openingAddress(ctx.sdk, ctx.program, owner, record.nonce);
    record.opening = address.toBase58();
    savePending(key, record);
    const expected = {wallet, kind, commitment, nonce: record.nonce};
    // Check confirmed as well so a submitted but not yet finalized request never opens another prompt.
    if (!(await ctx.rpc.getAccountInfo(address, 'confirmed'))) {
      const instruction = requestInstruction(ctx.sdk, ctx.program, owner, record.nonce, kind, commitment);
      await submitOrResume(ctx, provider, owner, instruction, record, key, onStatus, approve);
    }
    onStatus('Waiting for a finalized response from the MagicBlock oracle.', {opening: record.opening, requestSignature: record.signature});
    const deadline = Date.now() + 95_000;
    do {
      const account = await ctx.rpc.getAccountInfo(address, 'finalized');
      if (account) {
        const {proof, fulfilled} = accountProof(ctx, address, account, expected);
        if (fulfilled) {
          record.finished = true;
          savePending(key, record);
          return attachEvidence(ctx, proof);
        }
      } else if (record.signature) {
        const statuses = await ctx.rpc.getSignatureStatuses([record.signature]);
        if (statuses.value[0]?.err) throw new Error('Solana rejected the request. Check your Devnet SOL balance and retry the opening.');
      }
      await sleep(2200);
    } while (Date.now() < deadline);
    throw new Error('The response is not finalized yet. Resume with the same wallet; your opening identifier has been saved.');
  });
}
