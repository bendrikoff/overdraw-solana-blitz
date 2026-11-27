import http from 'node:http';
import {readFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {readBlitzServerConfig} from './blitz-server-config.js';
import {collectionRoutes} from './collection-http.js';
import {createMatchmaker} from './multiplayer.js';
import {handleBlitzRound, readJsonBody} from './blitz-dealer.js';

const root = fileURLToPath(new URL('./', import.meta.url));
const publicModules = new Set([
  'abilities', 'app', 'avatars', 'avatar-picker', 'blitz-client', 'blitz-config', 'blitz-round-engine', 'blitz-round-ui', 'blitz-shuffle',
  'collectible-face', 'collection-ui', 'collection', 'engine', 'face-art', 'gamefeel', 'outcome-art',
  'motion', 'pattern-art', 'power-icons', 'procedural-seed', 'room-lobby', 'setup', 'table-settings',
  'visuals', 'wallet', 'multiplayer-message', 'collection-account', 'leaderboard-ui', 'wager', 'wager-client', 'stake-wallet', 'stake-panel'
].map(name => '/' + name + '.js'));
const mime = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.ttf': 'font/ttf', '.woff2': 'font/woff2',
  '.png': 'image/png', '.svg': 'image/svg+xml', '.jpg': 'image/jpeg', '.webp': 'image/webp'
};

function publicFile(urlPath) {
  if (urlPath === '/' || urlPath === '/index.html') return 'index.html';
  if (urlPath === '/vendor/solana-web3.js') return 'node_modules/@solana/web3.js/lib/index.iife.min.js';
  if (publicModules.has(urlPath) || /^\/[a-z][a-z0-9-]*\.css$/.test(urlPath)) return urlPath.slice(1);
  if (/^\/assets\/(?:[a-zA-Z0-9_-]+\/)*[a-zA-Z0-9_-]+\.(?:css|js|png|svg|webp|jpg|ttf|woff2)$/.test(urlPath)) return urlPath.slice(1);
  return null;
}

export function createGameServer(options = {}) {
  let matches;
  const matchmaker=()=>matches ??= createMatchmaker(options);
  const collections=collectionRoutes(options,(data,auth)=>matchmaker().saveAvatar(data,auth));
  const server = http.createServer(async (req, res) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    try {
      const url = new URL(req.url, 'http://localhost');
      const pathname=url.pathname;
      if (pathname.startsWith('/api/')) {
        res.setHeader('Cache-Control', 'no-store');
        if (pathname === '/api/blitz/config' && req.method === 'GET') {
          const {programId} = await readBlitzServerConfig();
          const rpcUrl = process.env.OVERDRAW_PUBLIC_RPC_URL || 'https://api.devnet.solana.com';
          res.writeHead(200, {'Content-Type': 'application/json; charset=utf-8'});
          res.end(JSON.stringify({programId, rpcUrl, cluster: 'devnet'}));
          return;
        }
        if (pathname.startsWith('/api/collection/')) { await collections.handle(req,res,url); return; }
        if (pathname.startsWith('/api/matches/')) {
          const method = pathname.slice('/api/matches/'.length);
          const proofId = /^proofs\/([a-f0-9]{64})$/.exec(method)?.[1];
          const wagerId = /^escrows\/([a-f0-9]{64})$/.exec(method)?.[1];
          const known = ['challenge','join','state','wallet','offer','stake','bind','act','ready','leave'].includes(method);
          res.setHeader('Content-Type','application/json; charset=utf-8');
          const publicRead=method==='rooms' || method==='leaderboard' || method==='wager-config' || method==='avatar' || Boolean(proofId || wagerId);
          if (!publicRead && !known) { res.writeHead(404).end(); return; }
          if (req.method !== (publicRead ? 'GET' : 'POST')) { res.writeHead(405).end(); return; }
          try {
            matchmaker();
            let result;
            if (method==='rooms') result=matches.openRooms(url.searchParams.get('code'));
            else if (method==='leaderboard') result=matches.leaderboard(url.searchParams.get('currency'));
            else if (method==='avatar') result=matches.walletAvatar(url.searchParams.get('wallet'));
            else if (method==='wager-config') result=matches.wagerConfig;
            else if (wagerId) result=matches.publicWager(wagerId);
            else if (proofId) result=matches.proof(proofId);
            else if (method==='challenge' || method==='join') {
              const host=(req.headers.host || '').toLowerCase();
              if (!/^[a-z0-9.:[\]-]+$/.test(host)) throw Object.assign(Error('Invalid game host.'),{status:400});
              result=await matches[method](await readJsonBody(req),host);
            } else result=await matches[method](await readJsonBody(req));
            if (result?.view) result.cardStyles = collections.duelStyles(result);
            res.end(JSON.stringify(result));
          } catch (error) {
            res.writeHead(error.status || 500).end(JSON.stringify({error:error.status ? error.message : 'Could not load this duel.'}));
          }
          return;
        }
        if (await handleBlitzRound(req, res)) return;
        res.writeHead(404).end();
        return;
      }
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        res.writeHead(405, {Allow:'GET, HEAD'}).end();
        return;
      }
      const file = publicFile(pathname);
      if (!file) {
        res.writeHead(404).end();
        return;
      }
      const bytes = await readFile(path.join(root, file));
      if (file.endsWith('.html') || file.endsWith('.js')) res.setHeader('Cache-Control','no-cache');
      res.writeHead(200, {'Content-Type': mime[path.extname(file)], 'Content-Length': bytes.length});
      res.end(req.method === 'HEAD' ? undefined : bytes);
    } catch (error) {
      if (!res.headersSent) res.writeHead(error.code === 'ENOENT' ? 404 : 500);
      res.end();
    }
  });
  server.once('listening',matchmaker);
  server.on('close', () => { matches?.close(); collections.close(); });
  return server;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT || 3000);
  const host = process.env.HOST || '127.0.0.1';
  createGameServer().listen(port, host, () => console.log('Overdraw listening on ' + host + ':' + port));
}
