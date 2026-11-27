import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {generateKeyPairSync,sign} from 'node:crypto';
import {PublicKey} from '@solana/web3.js';
import {collectionMessage,roomMessage} from './multiplayer-message.js';
import {avatarMessage} from './avatars.js';
import {DatabaseSync} from 'node:sqlite';
import {Worker, parentPort, workerData} from 'node:worker_threads';
import {once} from 'node:events';
import {mkdtemp, rm} from 'node:fs/promises';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {createGameServer} from './server.js';

const programId = '11111111111111111111111111111111';
const publicRpc = 'https://public.example.invalid';
const privateRpc = 'https://private.example.invalid/private-endpoint-fixture';

async function startFixture(t) {
  const directory = await mkdtemp(path.join(tmpdir(), 'overdraw-http-test-'));
  let worker;
  t.after(async () => {
    if (worker) await worker.terminate();
    await rm(directory, {recursive:true, force:true});
  });
  // Use a private environment and an ephemeral port, even when the tests run
  // inside the same process as the game, the collection tests, or another suite.
  worker = new Worker(new URL(import.meta.url), {
    workerData:{overdrawHttpFixture:true}, execArgv:[],
    env:{OVERDRAW_PROGRAM_ID:programId, OVERDRAW_PUBLIC_RPC_URL:publicRpc,
      OVERDRAW_RPC_URL:privateRpc, OVERDRAW_ROUNDS_DIR:directory}
  });
  const [port] = await once(worker, 'message');
  return {directory,host:'127.0.0.1:'+port,request:(pathname, options) => request(port, pathname, options)};
}

function request(port, pathname, {method='GET', json, contentType, raw, headers:extraHeaders} = {}) {
  return new Promise((resolve, reject) => {
    const headers = {...extraHeaders};
    if (json !== undefined || contentType) headers['Content-Type'] = contentType || 'application/json';
    const req = http.request({hostname:'127.0.0.1', port, path:pathname, method, headers}, res => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('error', reject);
      res.on('end', () => {
        const body = Buffer.concat(chunks).toString('utf8');
        resolve({status:res.statusCode, headers:res.headers, body, json:()=>JSON.parse(body)});
      });
    });
    req.setTimeout(4000, () => req.destroy(new Error('Local HTTP fixture timed out.')));
    req.on('error', reject);
    req.end(raw ?? (json === undefined ? undefined : JSON.stringify(json)));
  });
}

if (workerData?.overdrawHttpFixture) {
  const server = createGameServer({wagerRpc:{referee:programId,balance:async()=>1000}});
  server.listen(0, '127.0.0.1', () => parentPort.postMessage(server.address().port));
} else {
  test('the avatar button saves before matchmaking, reuses verified sessions and syncs to a fresh device', async t => {
    const {request, host, directory} = await startFixture(t);
    const {publicKey, privateKey} = generateKeyPairSync('ed25519');
    const wallet = new PublicKey(publicKey.export({format:'der', type:'spki'}).subarray(-32)).toBase58();
    const signature = message => sign(null, Buffer.from(message), privateKey).toString('hex');
    const post = (path, json, cookie) => request('/api/collection/' + path, {method:'POST', json, headers: cookie ? {Cookie:cookie} : {}});
    const read = async () => (await request('/api/matches/avatar?wallet=' + wallet)).json().avatar;
    const cookie = response => response.headers['set-cookie'][0].split(';')[0];
    const choice = {wallet, avatar:'rook'};
    const {nonce} = (await post('avatar', choice)).json();
    assert.match(nonce, /^[0-9a-f]{64}$/);
    assert.equal(await read(), null);
    const proof = {nonce, signature:signature(avatarMessage(host,wallet,nonce,'rook'))};
    const saved = await post('avatar', {...choice,...proof});
    assert.equal(saved.status, 200);
    assert.deepEqual(saved.json(), choice);
    assert.match(saved.headers['set-cookie'][0], /HttpOnly; SameSite=Strict/);
    assert.equal(await read(), 'rook');
    const session = cookie(saved);
    assert.deepEqual((await post('avatar', {wallet,avatar:'brass'}, session)).json(), {wallet,avatar:'brass'});
    assert.equal((await post('avatar', {...choice,...proof})).status, 403);
    assert.equal((await request('/api/collection/state', {headers:{Cookie:session}})).status, 401);
    assert.equal(await read(), 'brass');
    const {nonce:loginNonce} = (await post('challenge', {wallet})).json();
    const login = await post('login', {wallet,nonce:loginNonce,signature:signature(collectionMessage(host,wallet,loginNonce))});
    assert.deepEqual((await post('avatar', {wallet,avatar:'sage'}, cookie(login))).json(), {wallet,avatar:'sage'});
    assert.equal(await read(), 'sage');
    assert.equal((await post('avatar', {wallet,avatar:'no-such-avatar'}, session)).status, 400);
    const db = new DatabaseSync(path.join(directory,'multiplayer.sqlite'), {readOnly:true});
    try {
      for (const table of ['seats','rooms','queue_challenges','coin_escrows']) {
        assert.equal(db.prepare('SELECT count(*) AS count FROM '+table).get().count, 0, table);
      }
    } finally { db.close(); }
  });
  test('HTTP serves the existing game and publishes only public devnet configuration', async t => {
    const {request} = await startFixture(t);
    const home = await request('/');
    assert.equal(home.status,200);
    assert.match(home.headers['content-type'], /text\/html/);
    assert.match(home.body, /<title>OVERDRAW/);
    for (const route of ['/app.js','/blitz-client.js','/blitz-shuffle.js','/deck-collection.css','/leaderboard-ui.js','/leaderboard.css']) {
      const source = await request(route);
      assert.equal(source.status,200,route);
      assert.equal(source.headers['x-content-type-options'],'nosniff');
      const head = await request(route,{method:'HEAD'});
      assert.equal(head.status,200);
      assert.equal(head.body,'');
      assert.equal(head.headers['content-length'],source.headers['content-length']);
    }
    assert.equal((await request('/index.html',{method:'POST',json:{}})).status,405);
    const config = await request('/api/blitz/config');
    assert.equal(config.status,200);
    assert.equal(config.headers['cache-control'],'no-store');
    assert.deepEqual(config.json(),{cluster:'devnet',programId,rpcUrl:publicRpc});
    assert.ok(!config.body.includes(privateRpc));
    assert.equal((await request('/api/unknown')).status,404);
  });

  test('matchmaking HTTP requires live seats and keeps session data out of public files', async t => {
    const {request,host}=await startFixture(t);
    const join='/api/matches/join';
    const ticket={token:'1'.repeat(64),profile:'2'.repeat(64),amount:100,ability:'eye',currency:'devnet-sol',mode:'create'};
    assert.equal((await request(join,{method:'POST',contentType:'text/plain',raw:'{}'})).status,415);
    assert.equal((await request(join,{method:'POST',contentType:'application/json',raw:'{'})).status,400);
    assert.equal((await request(join,{method:'POST',json:{}})).status,400);
    assert.equal((await request(join,{method:'POST',json:ticket})).status,403);
    const {privateKey,publicKey}=generateKeyPairSync('ed25519');
    ticket.wallet=new PublicKey(publicKey.export({format:'der',type:'spki'}).subarray(-32)).toBase58();
    const challenge=await request('/api/matches/challenge',{method:'POST',json:{wallet:ticket.wallet,token:ticket.token}});
    assert.equal(challenge.status,200);ticket.nonce=challenge.json().nonce;
    ticket.signature=sign(null,Buffer.from(roomMessage(host,ticket.wallet,ticket.nonce,ticket.amount,ticket.ability,ticket.mode)),privateKey).toString('hex');
    const created=await request(join,{method:'POST',json:ticket});
    assert.equal(created.status,200);
    assert.equal(created.headers['cache-control'],'no-store');
    const roomCode=created.json().roomCode;
    assert.match(roomCode,/^[A-Z2-9]{6}$/);
    const publicRooms=await request('/api/matches/rooms?code='+roomCode);
    assert.equal(publicRooms.status,200);assert.equal(publicRooms.headers['cache-control'],'no-store');
    assert.deepEqual(publicRooms.json(),{rooms:[{code:roomCode,amount:100,currency:'devnet-sol',avatar:'fox'}]});
    assert.deepEqual(created.json(),{phase:'waiting',roomCode,amount:100,ability:'eye',currency:'devnet-sol',wallet:ticket.wallet,avatar:'fox'});
    assert.deepEqual((await request('/api/matches/avatar?wallet='+ticket.wallet)).json(),{avatar:null});
    for (const id of ['fox','velvet','rook','jester','brass','sage']) {
      const image=await request('/assets/avatars/'+id+'.webp');
      assert.equal(image.status,200);
      assert.equal(image.headers['content-type'],'image/webp');
    }
    assert.equal((await request('/api/matches/state',{method:'POST',json:{token:'bad'}})).status,403);
    assert.equal((await request('/api/matches/state',{method:'POST',json:{token:ticket.token}})).json().phase,'waiting');
    assert.equal((await request('/api/matches/leave',{method:'POST',json:ticket})).json().phase,'ended');
    const standings=await request('/api/matches/leaderboard');
    assert.equal(standings.status,200);
    assert.deepEqual(standings.json(),{byWins:[],byWinnings:[]});
    assert.deepEqual((await request('/api/matches/leaderboard?currency=devnet-sol')).json(),{currency:'devnet-sol',byWins:[],byWinnings:[]});
    assert.equal((await request('/api/matches/wager-config')).json().cluster,'devnet');
    assert.equal((await request('/api/matches/leaderboard',{method:'POST',json:{wins:100}})).status,405);
    assert.equal((await request('/api/blitz/rounds',{method:'POST',json:{wallet:programId}})).status,410);
    const legacy='/api/blitz/rounds/'+'0'.repeat(64);
    assert.equal((await request(legacy+'/act',{method:'POST',json:{action:'auto'}})).status,410);
    assert.equal((await request(legacy+'/proof')).status,404);
    for (const location of ['/server.js','/blitz-dealer.js','/multiplayer.js','/multiplayer.sqlite','/leaderboard-store.js','/blitz-server-config.js','/coin-referee.json','/wager-rpc.js','/wager-store.js',
      '/chain/deployment.devnet.json','/.env','/node_modules/@solana/web3.js/package.json',
      '/assets/../blitz-dealer.js','/assets/%2e%2e/blitz-server-config.js','/assets/%2e%2e%2fserver.js','/assets/..%5cblitz-dealer.js']) {
      assert.equal((await request(location)).status,404,location);
    }
  });
}
