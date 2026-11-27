export const DEVNET_RPC = 'https://api.devnet.solana.com';
export const DEVNET_GENESIS = 'EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG';
export const VRF_PROGRAM = 'Vrf1RNUjXmQGjmQrQLvJHs9SNkvDJEsRVFPkfSQUwGz';
export const VRF_QUEUE = 'Cuj97ggrhhidhbu39TijNVqE74xvKJ69gDervRUXAxGh';

export async function getBlitzConfig() {
  let settings;
  if (typeof window === 'undefined') {
    const {readBlitzServerConfig} = await import('./blitz-server-config.js');
    settings = await readBlitzServerConfig();
  } else {
    const response = await fetch('/api/blitz/config', {cache: 'no-store'});
    if (response.ok && response.headers.get('content-type')?.includes('application/json')) {
      settings = await response.json();
    } else if (!response.ok && response.status !== 404) {
      throw new Error('Could not load Solana Devnet settings.');
    }
  }
  return {cluster: 'devnet', programId: settings?.programId || null, rpcUrl: settings?.rpcUrl || DEVNET_RPC};
}
