import {readFile} from 'node:fs/promises';

export async function readBlitzServerConfig() {
  let programId = process.env.OVERDRAW_PROGRAM_ID?.trim() || null;
  if (!programId) {
    try {
      const file = new URL('./chain/deployment.devnet.json', import.meta.url);
      programId = JSON.parse(await readFile(file, 'utf8')).programId;
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
  if (programId && !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(programId)) {
    throw new Error('Invalid Overdraw Devnet program address.');
  }
  return {programId: programId || null, rpcUrl: process.env.OVERDRAW_RPC_URL || 'https://api.devnet.solana.com'};
}
