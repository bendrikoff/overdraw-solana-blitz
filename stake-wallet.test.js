import test from 'node:test';
import assert from 'node:assert/strict';
import * as sdk from '@solana/web3.js';
import {checkDevnetStake,prepareStakeSigner} from './stake-wallet.js';
import {DEVNET_GENESIS} from './blitz-config.js';
import {fundingTransaction,escrowAddress,COIN,WAGER_PROGRAM,STAKE_FORMAT} from './wager.js';

function fixture() {
  const [a,b,c]=Array.from({length:3},()=>sdk.Keypair.generate());
  const [first,second,referee]=[a,b,c].map(k=>k.publicKey.toBase58());
  const id='12'.repeat(32), rent=1422400,fee=10000,amount=10000000;
  const terms={id,first,second,referee,amount,program:WAGER_PROGRAM,currency:COIN,
    vault:escrowAddress(sdk,first,id).toBase58(),fundBy:1800000000};
  const offer={rent,lastValidBlockHeight:500,blockhash:sdk.Keypair.generate().publicKey.toBase58()};
  return {a,b,terms,offer,tx:fundingTransaction(sdk,terms,offer),fee,rent};
}

test('Phantom automatic priority fees change a legacy unsigned stake but preserve both signatures with the quoted budget',()=>{
  const {a,b,terms,offer}=fixture();
  const budget=sdk.ComputeBudgetProgram;
  function approvedByWallet(tx,key) {
    const copy=sdk.Transaction.from(tx.serialize({requireAllSignatures:false}));
    if (copy.signatures.every(s=>!s.signature) && !copy.instructions.some(i=>i.programId.equals(budget.programId))) {
      copy.add(budget.setComputeUnitLimit({units:200000}),budget.setComputeUnitPrice({microLamports:400000}));
    }
    copy.partialSign(key);return copy;
  }
  const legacy=fundingTransaction(sdk,terms,offer);
  assert.notDeepEqual(approvedByWallet(legacy,b).serializeMessage(),legacy.serializeMessage());
  const fixed=fundingTransaction(sdk,terms,{...offer,format:STAKE_FORMAT});
  const [limit,price]=fixed.instructions;
  assert.equal(sdk.ComputeBudgetInstruction.decodeSetComputeUnitLimit(limit).units,50000);
  assert.equal(sdk.ComputeBudgetInstruction.decodeSetComputeUnitPrice(price).microLamports,0n);
  const message=fixed.serializeMessage();
  for (const key of [b,a]) {
    const signed=approvedByWallet(fundingTransaction(sdk,terms,{...offer,format:STAKE_FORMAT}),key);
    assert.deepEqual(signed.serializeMessage(),message);
    fixed.addSignature(key.publicKey,signed.signatures.find(s=>s.publicKey.equals(key.publicKey)).signature);
  }
  assert.ok(fixed.verifySignatures());assert.ok(fixed.serialize().length<=1232);
});

test('stake checks both funding roles and simulates the original unsigned Devnet message before asking for a signature',async()=>{
  const {terms,tx,fee,rent}=fixture();
  let balances=[terms.amount+rent+fee,terms.amount],genesis=DEVNET_GENESIS,failure=null,simulations=0;
  const rpc={getGenesisHash:async()=>genesis,getMultipleAccountsInfo:async keys=>{
    assert.deepEqual(keys.map(k=>k.toBase58()),[terms.first,terms.second]);return balances.map(lamports=>({lamports}));
  },getFeeForMessage:async()=>({value:fee}),simulateTransaction:async(message,opts)=>{
    simulations++;assert.deepEqual(opts,{commitment:'confirmed',sigVerify:false,replaceRecentBlockhash:false});
    assert.deepEqual([...message.message.serialize()],[...tx.serializeMessage()]);return {value:{err:failure}};
  }};
  const inspect=who=>checkDevnetStake(sdk,rpc,tx,terms,who,rent);
  assert.deepEqual(await inspect(terms.second),{fee,balance:terms.amount,required:terms.amount});
  assert.deepEqual(await inspect(terms.first),{fee,balance:terms.amount+rent+fee,required:terms.amount+rent+fee});
  balances[0]-=10000;
  await assert.rejects(inspect(terms.second),/other wallet.*Shortfall 0.00001/);
  await assert.rejects(inspect(terms.first),/Your wallet.*Shortfall 0.00001/);
  balances[0]+=10000;genesis='mainnet';
  await assert.rejects(inspect(terms.second),/Solana Devnet/);
  assert.equal(simulations,2);
  genesis=DEVNET_GENESIS;failure='BlockhashNotFound';
  await assert.rejects(inspect(terms.second),/expired/);
  failure={InsufficientFundsForRent:{account_index:tx.compileMessage().accountKeys.findIndex(k=>k.toBase58()===terms.second)}};
  await assert.rejects(inspect(terms.second),/Your wallet would fall below/);
});

test('Phantom receives the selected account, explicit Devnet chain and an unsigned two-player transaction',async t=>{
  const {b,terms,tx}=fixture();
  const window=new EventTarget();
  const previous=Object.getOwnPropertyDescriptor(globalThis,'window');
  Object.defineProperty(globalThis,'window',{value:window,configurable:true});
  t.after(()=>previous?Object.defineProperty(globalThis,'window',previous):delete globalThis.window);
  const chain='solana:devnet',feature='solana:signTransaction';
  const account={address:terms.second,chains:[chain],features:[feature]};
  let legacyCalls=0,signatures=0,decline=false,empty=false,unregister;
  const provider={isPhantom:true,publicKey:b.publicKey,signTransaction:async original=>{legacyCalls++;return original;}};
  const wallet={name:'Phantom',accounts:[account],chains:[chain],features:{
    'phantom:':{phantom:provider},
    [feature]:{signTransaction:async input=>{
      signatures++;assert.equal(input.chain,chain);assert.equal(input.account,account);
      const received=sdk.Transaction.from(input.transaction);
      assert.deepEqual(received.serializeMessage(),tx.serializeMessage());
      assert.ok(received.signatures.every(s=>s.signature===null));
      if(decline) throw Object.assign(Error('Declined'),{code:4001});
      if(empty) return [];
      received.partialSign(b);
      return [{signedTransaction:received.serialize({requireAllSignatures:false})}];
    }}
  }};
  const other={...wallet,features:{...wallet.features,'phantom:':{phantom:{}}}};
  window.addEventListener('wallet-standard:app-ready',e=>{unregister=e.detail.register(other,wallet);});
  const sign=await prepareStakeSigner(sdk,provider,terms.second);
  const pending=sign(tx);assert.equal(signatures,1,'wallet opens in the same click');
  const signed=await pending;
  assert.ok(signed.verifySignatures(false));assert.equal(signed.signatures[0].signature,null);
  assert.ok(signed.signatures[1].signature);assert.equal(legacyCalls,0);
  decline=true;await assert.rejects(sign(tx),/cancelled in Phantom/);
  decline=false;empty=true;await assert.rejects(sign(tx),/closed without signing/);
  account.chains=['solana:mainnet'];
  await assert.rejects(sign(tx),/Testnet Mode/);
  assert.equal(signatures,3);assert.equal(legacyCalls,0);
  unregister();
  await assert.rejects(prepareStakeSigner(sdk,provider,terms.second),/specific network/);
  assert.equal(legacyCalls,0);
});
