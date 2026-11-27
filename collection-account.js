import {cardKey, existingLocalCollection, previewCollection} from './collection.js';
import {collectionWalletProvider, connectVrfWallet, signWalletMessage} from './blitz-client.js';
import {collectionMessage} from './multiplayer-message.js';
import {sha256,toHex} from './procedural-seed.js';

const hex=()=>toHex(crypto.getRandomValues(new Uint8Array(32)));
const archiveKey='overdraw-collection-archive-device';
const archiveMark=wallet=>'overdraw-collection-imported-'+wallet;

async function request(path,body) {
  const reply=await fetch('/api/collection/'+path,{
    method:body===undefined?'GET':'POST', credentials:'same-origin', cache:'no-store',
    ...(body===undefined?{}:{headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}),
    signal:AbortSignal.timeout(45000)
  });
  const result=await reply.json();
  if (!reply.ok) throw Object.assign(new Error(result.error || 'Could not sync the collection.'),{status:reply.status});
  return result;
}

function browserArchive() {
  const state=existingLocalCollection();
  if (!state) return null;
  let device=localStorage.getItem(archiveKey);
  if (!device) { device=hex(); localStorage.setItem(archiveKey,device); }
  const fingerprint=toHex(sha256(JSON.stringify([state.instances.map(c=>[c.id,c.skinId,c.vrf?.opening]),state.equippedId,state.equippedByCard])));
  return {device,state,fingerprint,starter:state.instances.find(c=>c.source==='starter')?.seed};
}

export function createCollectionAccount({onState,onAccount,onImport}) {
  let wallet=null, revision=-1, current=previewCollection(), generation=0;
  let connecting, migration, reading, watching;
  const channel=typeof BroadcastChannel==='function'?new BroadcastChannel('overdraw-wallet-collection'):null;
  function reset() {
    generation++; wallet=null; revision=-1; current=previewCollection(); migration=null;
    onState(current); onAccount(null); onImport('');
  }
  function active(expected) {
    const providerWallet=collectionWalletProvider()?.publicKey?.toBase58();
    if (!expected || wallet!==expected || (providerWallet && providerWallet!==wallet)) throw new Error('Your wallet changed. Connect it to view that collection.');
  }
  function receive(reply) {
    if (reply.wallet!==wallet) return;
    if (reply.state && reply.revision>=revision) {
      revision=reply.revision; current=reply.state; onState(current); onAccount(wallet,current.instances.length);
    }
  }
  async function signed(action,fields={},expected=wallet) {
    active(expected);
    const version=generation;
    let reply;
    try { reply=await request(action,{...fields,wallet:expected}); }
    catch(error) { if (version===generation && error.status===401) reset(); throw error; }
    if (generation!==version) throw new Error('The wallet session changed.');
    active(expected); receive(reply);
    return reply;
  }
  async function refresh() {
    if (reading) return reading;
    const version=generation;
    const run=async()=>{
      const query=wallet?'?wallet='+encodeURIComponent(wallet)+'&revision='+revision:'';
      try {
        const reply=await request('state'+query);
        if (version!==generation) return;
        const providerWallet=collectionWalletProvider()?.publicKey?.toBase58();
        if (providerWallet && providerWallet!==reply.wallet) { if (wallet) reset(); return; }
        const changed=wallet!==reply.wallet;
        if (changed) { generation++; revision=-1; wallet=reply.wallet; onImport(''); }
        receive(reply);
        if (changed) void migrate();
      } catch(error) {
        if (version===generation && error.status===401) { if (wallet) reset(); return; }
        throw error;
      }
    };
    reading=run().finally(()=>{reading=null;});
    return reading;
  }
  async function migrate() {
    if (!wallet || migration) return migration;
    const owner=wallet, version=generation;
    const run=async()=>{
      try {
        const archive=browserArchive();
        if (!archive || localStorage.getItem(archiveMark(owner))===archive.fingerprint) return;
        onImport('Importing earlier cards from this browser…');
        const {device,state:old}=archive;
        const items=new Map(), openings=new Set();
        for (const card of old.instances) {
          if (card.vrf) {
            if (card.vrf.wallet===owner) openings.add(card.vrf.opening);
          } else if (card.source==='pack') {
            items.set(card.id,{type:'pack-card',pack:card.packId,openingSeed:card.openingSeed,slot:card.slot,seed:card.seed});
          } else items.set(card.id,{type:card.source,skin:card.skinId,seed:card.seed});
        }
        const rows=[...items.values()];
        let browserOnly=0;
        for (let i=0;i<rows.length;i+=24) {
          const part=await signed('importLocal',{device,items:rows.slice(i,i+24)},owner);
          if (!part.ownsArchive) break;
          browserOnly+=part.browserOnly || 0;
        }
        let pending=0;
        for (const opening of openings) {
          try { await signed('claim',{opening,returnState:false},owner); }
          catch(error) { if (generation!==version || error.status===401) throw error; pending++; }
        }
        const styles=Object.entries(old.equippedByCard).map(([face,id])=>({rank:face.slice(0,-1),suit:face.slice(-1),id}));
        await signed('importStyles',{device,styles,equipped:old.equippedId},owner);
        const reply=await request('state');
        if (generation!==version || reply.wallet!==owner) return;
        receive(reply);
        if (pending) onImport(pending+' earlier Devnet pack(s) still need verification.',true);
        else {
          localStorage.setItem(archiveMark(owner),archive.fingerprint);
          onImport(browserOnly ? browserOnly+' unverified archived card(s) remain in this browser.' : '');
        }
      } catch(error) {
        if (generation===version) onImport('Earlier cards are still saved in this browser. '+error.message,true);
      }
    };
    const task=run(); migration=task;
    try { await task; } finally { if (migration===task) migration=null; }
  }
  async function connect() {
    if (connecting) return connecting;
    if (wallet) {
      const actual=collectionWalletProvider()?.publicKey?.toBase58();
      if (!actual || actual===wallet) return wallet;
      reset();
    }
    const run=async()=>{
      watch();
      const owner=await connectVrfWallet();
      const version=generation;
      const {nonce}=await request('challenge',{wallet:owner});
      const signature=await signWalletMessage(owner,collectionMessage(location.host.toLowerCase(),owner,nonce));
      if (version!==generation) throw new Error('Your wallet changed. Connect again.');
      let archive;
      // A damaged browser archive can be retried independently of wallet sign-in.
      try { archive=browserArchive(); } catch {}
      const reply=await request('login',{wallet:owner,nonce,signature,device:archive?.device,starter:archive?.starter});
      if (generation!==version || collectionWalletProvider()?.publicKey?.toBase58()!==owner) throw new Error('Your wallet changed. Connect again.');
      generation++; wallet=owner; revision=-1; receive(reply);
      channel?.postMessage('session'); await migrate();
      active(owner); return wallet;
    };
    connecting=run().finally(()=>{connecting=null;}); return connecting;
  }
  async function disconnect() {
    const owner=wallet;
    if (!owner) return;
    try { await request('logout',{wallet:owner}); }
    catch(error) { if (error.status!==401 && error.status!==409) throw error; }
    if (wallet===owner) reset();
    channel?.postMessage('session');
  }
  function watch() {
    const provider=collectionWalletProvider();
    if (!provider?.on || watching===provider) return;
    watching=provider;
    function changed(next) {
      const value=next?.toBase58?.();
      if (!wallet || value===wallet) return;
      const before=wallet;
      reset();
      void request('logout',{wallet:before}).then(()=>channel?.postMessage('session')).catch(()=>{});
    }
    provider.on('accountChanged',changed);
    provider.on('disconnect',()=>changed(null));
  }
  async function claim(opening,owner) {
    const reply=await signed('claim',{opening},owner);
    channel?.postMessage('cards'); return reply;
  }
  async function equip(card,id,owner) {
    if (!cardKey(card.rank,card.suit)) throw new Error('Invalid card.');
    await signed('equip',{rank:card.rank,suit:card.suit,id},owner);
    channel?.postMessage('cards');
  }
  if (channel) channel.onmessage=()=>{ void refresh().catch(()=>{}); };
  watch();
  return {get wallet(){return wallet;},get state(){return current;},watch,refresh,connect,disconnect,migrate,claim,equip};
}
