import {createCollectionStore,sessionSeconds} from './collection-store.js';
import {readJsonBody} from './blitz-dealer.js';
import {avatarSessionDays} from './avatars.js';

const cookieName='overdraw_collection';
const actions=new Set(['state','challenge','login','logout','claim','equip','importLocal','importStyles','avatar']);
function fail(status,message) { throw Object.assign(new Error(message),{status}); }

export function collectionRoutes(options,saveAvatar) {
  let store;
  const getStore = () => store ??= createCollectionStore(options);
  function duelStyles({wallet, opponentWallet, view}) {
    const collection = getStore();
    return {player: collection.duelStyles(wallet, view.player), bot: collection.duelStyles(opponentWallet, view.bot)};
  }
  async function handle(req,res,url) {
    const action=url.pathname.slice('/api/collection/'.length);
    res.setHeader('Content-Type','application/json; charset=utf-8');
    res.setHeader('Cache-Control','private, no-store');
    const host=(req.headers.host || '').toLowerCase();
    try {
      if (!actions.has(action)) fail(404,'Unknown collection route.');
      if (req.method!==(action==='state'?'GET':'POST')) fail(405,'Unsupported collection method.');
      if (!/^[a-z0-9.:[\]-]+$/.test(host)) fail(400,'Invalid collection host.');
      if (req.headers.origin && (req.headers.origin==='null' || new URL(req.headers.origin).host!==host)) fail(403,'Use the same site to update your collection.');
      const secure=!/^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/.test(host) || req.socket.encrypted;
      const token=(req.headers.cookie || '').match(/(?:^|;\s*)overdraw_collection=([a-f0-9]{64})(?:;|$)/)?.[1];
      const cookie=(value,age)=>res.setHeader('Set-Cookie',cookieName+'='+value+'; Path=/api/collection/; HttpOnly; SameSite=Strict; Max-Age='+age+(secure?'; Secure':''));
      const data=action==='state'?{}:await readJsonBody(req,action.startsWith('import')?24000:2048);
      getStore();
      let result;
      if (action==='avatar') {
        let collectionWallet;
        if (token) {
          try { collectionWallet=store.session(token,host); }
          catch (error) { if (error.status!==401) throw error; }
        }
        const avatarToken=(req.headers.cookie || '').match(/(?:^|;\s*)overdraw_avatar=([a-f0-9]{64})(?:;|$)/)?.[1];
        const {session,...profile}=saveAvatar(data,{host,token:avatarToken,collectionWallet});
        if (session) res.setHeader('Set-Cookie','overdraw_avatar='+session+'; Path=/api/collection/avatar; HttpOnly; SameSite=Strict; Max-Age='+avatarSessionDays*86400+(secure?'; Secure':''));
        result=profile;
      } else if (action==='challenge') result=store.challenge(data.wallet,host);
      else if (action==='login') {
        const signed=store.login(data,host,token); cookie(signed.token,sessionSeconds);
        result=store.state(signed.wallet);
      } else {
        const wallet=store.session(token,host,data.wallet);
        if (action==='state') result=store.state(wallet,url.searchParams.get('wallet'),Number(url.searchParams.get('revision')));
        else {
          if (data.wallet!==wallet) fail(409,'Your wallet session changed. Connect your wallet again.');
          if (action==='logout') { store.logout(token,host,wallet); cookie('',0); result={}; }
          else {
            result=await store[action](wallet,data);
            if (!action.startsWith('import') && data.returnState!==false) Object.assign(result,store.state(wallet));
          }
        }
      }
      res.end(JSON.stringify(result));
    } catch(error) {
      res.writeHead(error.status || 500).end(JSON.stringify({error:error.status?error.message:'Could not load the wallet collection.'}));
    }
  }
  return {handle,duelStyles,close:()=>store?.close()};
}
