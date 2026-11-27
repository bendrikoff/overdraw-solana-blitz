import {spawnSync} from 'node:child_process';
import {mkdir, readFile, realpath, rename, writeFile} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {fileURLToPath} from 'node:url';

const chain = path.dirname(fileURLToPath(import.meta.url));
const repo = await realpath(path.join(chain, '..'));
const manifest = path.join(chain, 'programs/overdraw-vrf/Cargo.toml');
const devnetGenesis = 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG';
const rpcUrl = process.env.OVERDRAW_RPC_URL || 'https://api.devnet.solana.com';
const templateIdPattern = '[1-9A-HJ-NP-Za-km-z]{32,44}';

function run(command, args, capture = false, env = process.env) {
  const result = spawnSync(command, args, {
    cwd: chain, env, encoding: 'utf8', stdio: capture ? ['ignore', 'pipe', 'inherit'] : 'inherit',
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${command} exited with status ${result.status}.`);
  return capture ? result.stdout.trim() : undefined;
}

async function externalKey(filename) {
  const actual = await realpath(path.resolve(filename));
  const relative = path.relative(repo, actual);
  if (relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative)) {
    throw new Error('Keep deployment keypairs outside the game project.');
  }
  return actual;
}

async function setPublicId(filename, pattern, replacement) {
  const old = await readFile(filename, 'utf8');
  if (!pattern.test(old)) throw new Error(`Missing program ID in ${filename}.`);
  const next = old.replace(pattern, replacement);
  if (old !== next) await writeFile(filename, next);
}

async function rpc(method, params) {
  const response = await fetch(rpcUrl, {
    method: 'POST', headers: {'Content-Type': 'application/json'},
    body: JSON.stringify({jsonrpc: '2.0', id: 1, method, params}),
    signal: AbortSignal.timeout(20000),
  });
  if (!response.ok) throw new Error(`Devnet RPC returned HTTP ${response.status}.`);
  const body = await response.json();
  if (body.error) throw new Error(body.error.message);
  return body.result;
}

async function confirmExecutable(programId) {
  for (let attempt = 0; attempt < 8; attempt++) {
    const info = await rpc('getAccountInfo', [programId, {
      commitment: 'confirmed', encoding: 'base64', dataSlice: {offset: 0, length: 0},
    }]);
    if (info.value?.executable) return;
    if (attempt < 7) await delay(1500);
  }
  throw new Error('Program not yet visible at confirmed commitment. Check its address in Devnet Explorer.');
}

async function main() {
  const [mode, programFile, payerFile, ...extra] = process.argv.slice(2);
  if (!['build', 'deploy'].includes(mode) || !programFile || Boolean(payerFile) !== (mode === 'deploy') || extra.length) {
    throw new Error('Usage: node chain/devnet.mjs build PROGRAM_KEYPAIR | deploy PROGRAM_KEYPAIR DEVNET_PAYER');
  }
  const programKey = await externalKey(programFile);
  const payerKey = payerFile && await externalKey(payerFile);
  if (mode === 'deploy' && await rpc('getGenesisHash', []) !== devnetGenesis) {
    throw new Error('The selected endpoint is not Solana Devnet.');
  }
  const programId = run('solana-keygen', ['pubkey', programKey], true);
  if (!new RegExp('^' + templateIdPattern + '$').test(programId)) throw new Error('Invalid program address.');
  run('cargo', ['build-sbf', '--version'], true);
  const output = path.join(os.homedir(), '.cache', 'overdraw-devnet', programId);
  await mkdir(output, {recursive: true, mode: 0o700});
  const buildEnv = {...process.env, CARGO_TARGET_DIR: path.join(output, 'target')};
  await setPublicId(path.join(chain, 'programs/overdraw-vrf/src/lib.rs'),
    new RegExp('^declare_id!\\("' + templateIdPattern + '"\\);', 'm'), `declare_id!("${programId}");`);
  await setPublicId(path.join(chain, 'Anchor.toml'),
    new RegExp('^overdraw_vrf = "' + templateIdPattern + '"', 'm'), `overdraw_vrf = "${programId}"`);
  run('cargo', ['test', '--lib', '--manifest-path', manifest], false, buildEnv);
  run('cargo', ['build-sbf', '--manifest-path', manifest, '--sbf-out-dir', output], false, buildEnv);
  const binary = path.join(output, 'overdraw_vrf.so');
  if (mode === 'build') {
    console.log(`Built ${binary}\nProgram ID ${programId}`);
    return;
  }

  run('solana', ['--url', rpcUrl, '--keypair', payerKey, '--commitment', 'confirmed',
    'program', 'deploy', '--program-id', programKey, binary]);
  await confirmExecutable(programId);
  const target = path.join(chain, 'deployment.devnet.json');
  const temporary = target + '.' + process.pid + '.tmp';
  await writeFile(temporary, JSON.stringify({programId}, null, 2) + '\n', {flag: 'wx'});
  await rename(temporary, target);
  console.log(`https://explorer.solana.com/address/${programId}?cluster=devnet`);
}

main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
