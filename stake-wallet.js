import {DEVNET_GENESIS} from './blitz-config.js';
import {formatSol} from './wager.js';

const devnet='solana:devnet';
const signFeature='solana:signTransaction';
export const phantomDevnetHint='In Phantom, open Settings → Developer Settings → Testnet Mode and select Solana Devnet.';

let registered;
function registeredWallets() {
  if (registered) return registered;
  registered=new Set();
  const registry=Object.freeze({register(...wallets) {
    wallets.forEach(wallet=>registered.add(wallet));
    return ()=>wallets.forEach(wallet=>registered.delete(wallet));
  }});
  // Wallet Standard uses both events so extensions can load before or after the page.
  window.addEventListener('wallet-standard:register-wallet',event=>event.detail(registry));
  window.dispatchEvent(new CustomEvent('wallet-standard:app-ready',{detail:registry}));
  return registered;
}

export function usesPhantom(provider) {
  return Boolean(provider && (provider===globalThis.window?.phantom?.solana || provider.isPhantom));
}

if (globalThis.window?.addEventListener) registeredWallets();

export async function prepareDevnetSigner(sdk,provider,owner,purpose='stake') {
  const checkOwner=()=>{
    if (provider.publicKey?.toBase58()!==owner || provider.isConnected===false) throw Error('Reconnect the wallet that started this '+purpose+'.');
  };
  checkOwner();
  if (!usesPhantom(provider)) return tx=>{checkOwner();return provider.signTransaction(tx);};
  const candidates=[...registeredWallets()].filter(w=>{
    const bridge=w.features?.['phantom:']?.phantom;
    return w.name==='Phantom' && w.features?.[signFeature] && (!bridge || bridge===provider);
  });
  if (candidates.length===1 && !candidates[0].accounts.length) {
    // Restore the authorization already granted to the injected provider, without opening a popup.
    try {await candidates[0].features['standard:connect']?.connect({silent:true});} catch {}
  }
  const matches=candidates.filter(w=>w.accounts.some(a=>a.address===owner));
  if (matches.length>1) throw Error('Multiple Phantom wallets report this account. Connect only the wallet for this '+purpose+'.');
  const wallet=matches[0];
  if (!wallet) throw Error(candidates.length?'Reconnect this account in Phantom, then retry the Devnet check.':
    'This Phantom connection cannot request a specific network. Update Phantom, reopen the game in its browser or extension, and reconnect.');
  function selectedAccount() {
    checkOwner();
    const account=wallet.accounts.find(a=>a.address===owner);
    if (!account) throw Error('Phantom changed accounts. Reconnect the wallet that started this '+purpose+'.');
    if (!wallet.chains.includes(devnet) || !account.chains.includes(devnet)) throw Error(phantomDevnetHint);
    if (!account.features.includes(signFeature)) throw Error('This Phantom account cannot sign the '+purpose+' transaction.');
    return account;
  }
  selectedAccount();
  return async tx=>{
    try {
      const [result]=await wallet.features[signFeature].signTransaction({
        account:selectedAccount(),chain:devnet,transaction:tx.serialize({requireAllSignatures:false,verifySignatures:false})
      });
      if (!result?.signedTransaction?.byteLength) throw Error('Phantom closed without signing. Check Solana Devnet in Phantom and retry.');
      return sdk.Transaction.from(result.signedTransaction);
    } catch(error) {
      if (error?.code===4001 || /user rejected|user declined/i.test(error?.message || '')) throw Error('Signature cancelled in Phantom. You can try again.');
      if (/insufficient|not enough|simulation failed|chain mismatch|unsupported chain|недостаточно|смоделировать/i.test(error?.message || ''))
        throw Error('The '+purpose+' passed simulation on Solana Devnet. '+phantomDevnetHint);
      throw error;
    }
  };
}

export const prepareStakeSigner=prepareDevnetSigner;

export async function checkDevnetStake(sdk,rpc,tx,terms,owner,rent) {
  const message=tx.compileMessage();
  const wallets=[terms.first,terms.second].map(address=>new sdk.PublicKey(address));
  const [genesis,accounts,feeQuote]=await Promise.all([
    rpc.getGenesisHash(),rpc.getMultipleAccountsInfo(wallets,'confirmed'),rpc.getFeeForMessage(message,'confirmed')
  ]);
  if (genesis!==DEVNET_GENESIS) throw Error('Stake stopped. The RPC must be connected to Solana Devnet.');
  const fee=feeQuote.value;
  if (fee===null) throw Error('The Devnet stake request expired. Close the wallet and request a fresh signature.');
  if (!Number.isSafeInteger(fee) || fee<0) throw Error('Could not verify the Devnet fee.');
  const mine=owner===terms.first?0:1, needed=[terms.amount+rent+fee,terms.amount];
  const balances=accounts.map(account=>account?.lamports ?? 0);
  for (const i of [mine,1-mine]) {
    if (!Number.isSafeInteger(balances[i]) || balances[i]<0) throw Error('Could not verify the Devnet balance.');
    if (balances[i]<needed[i]) {
      const who=i===mine?'Your wallet':'The other wallet';
      throw Error(who+' has '+formatSol(balances[i])+' Devnet SOL and needs '+formatSol(needed[i])+'. Shortfall '+formatSol(needed[i]-balances[i])+' Devnet SOL.');
    }
  }
  // Do not replace the blockhash. Both players must sign the same, still-valid Devnet message.
  const simulation=await rpc.simulateTransaction(new sdk.VersionedTransaction(message),{
    commitment:'confirmed',sigVerify:false,replaceRecentBlockhash:false
  });
  const failure=simulation.value.err;
  if (failure) {
    if (failure==='BlockhashNotFound') throw Error('The Devnet stake request expired. Return to the duel and try again.');
    if (failure.InsufficientFundsForRent) {
      const key=message.accountKeys[failure.InsufficientFundsForRent.account_index]?.toBase58();
      const who=key===owner?'Your wallet':wallets.some(w=>w.toBase58()===key)?'The other wallet':'The escrow account';
      throw Error(who+' would fall below its minimum balance on Devnet. Add test SOL or choose a smaller stake.');
    }
    throw Error('The stake failed simulation on Solana Devnet. Return to the duel and refresh the stake.');
  }
  return {balance:balances[mine],required:needed[mine],fee};
}
