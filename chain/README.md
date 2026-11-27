# Overdraw VRF program on Solana Devnet

The program stores a separate receipt for each pack opening or round. In the first transaction, the owner signs the creation of the opening account at a program-derived address (PDA) and requests randomness from the default MagicBlock VRF queue. In the second transaction, the oracle writes 32 random bytes to that account. The opening address links the two transactions.

## Build and deploy

You need Node.js 20 or later, Rust and the Solana CLI with `cargo build-sbf`. The MagicBlock example used by this project uses Solana 3.1.9, Rust 1.89 and Anchor 1.0.2. Run the following commands from the Overdraw repository root. On Windows, you can use WSL.

1. For a new deployment, create a dedicated program keypair outside the game directory. Reuse the program keypair if you already have one. Deployment also requires a separate fee payer funded with Devnet SOL.

   ```sh
   mkdir -p ~/.config/solana
   solana-keygen new --silent --no-bip39-passphrase --outfile ~/.config/solana/overdraw-program.json
   ```

2. Run `build` to execute the Rust tests and build the sBPF program. The script sets the program’s public address in `declare_id!` and `Anchor.toml`. It writes the binary to `~/.cache/overdraw-devnet/<PROGRAM_ID>/overdraw_vrf.so`.

   ```sh
   node chain/devnet.mjs build ~/.config/solana/overdraw-program.json
   ```

3. Deploy with the path to your Devnet fee payer. The script checks the cluster with `getGenesisHash`, runs the tests, builds the binary and deploys it with the Solana CLI. To upgrade an existing deployment with the same program keypair, the fee payer must hold upgrade authority.

   ```sh
   node chain/devnet.mjs deploy ~/.config/solana/overdraw-program.json ~/.config/solana/devnet-payer.json
   ```

4. Once the script confirms that the account is executable, it saves the public address to `chain/deployment.devnet.json`. To use an existing deployment, set `OVERDRAW_PROGRAM_ID` when starting the server. Set `OVERDRAW_RPC_URL` to choose another Devnet RPC endpoint. The address in the source `declare_id!` is a build-time placeholder.

## Verify a receipt

| Field | What to check |
| --- | --- |
| Address | The PDA is derived under the deployed Overdraw program ID from the seed `opening`, the owner’s public key and the 32-byte nonce. |
| Kind | `0` for Classic Pack, `1` for Atelier and `2` for a round. |
| Commitment | A pack uses 32 zero bytes. A round uses the hash committed before the oracle request. |
| Source | The default MagicBlock queue at `Cuj97ggrhhidhbu39TijNVqE74xvKJ69gDervRUXAxGh`. |
| Callback signer | The verified signer is a PDA derived under the MagicBlock VRF program from the seed `identity` and the Overdraw program ID. |
| Result | Any 32-byte value is valid randomness. The separate `fulfilled` flag indicates whether the oracle has returned a result. |

The account discriminator is the first eight bytes of the SHA-256 hash of the UTF-8 string `account:Opening`. All receipts share a 138-byte prefix. A paid pack also records the purchase amount and recipient. The byte ranges below include the start offset and exclude the end offset.

```text
8..40    owner
40..72   nonce
72       kind
73..105  commitment
105      fulfilled
106..138 randomness
138..146 paid_lamports (u64 LE, paid packs only)
146..178 treasury (Pubkey, paid packs only)
```

For packs, the wallet signs `buy_pack(nonce, kind, price_lamports)`. In one transaction, the program checks the price and treasury address, transfers SOL and requests randomness. Rounds use `request_randomness`. When a player reopens the screen, the client reads the same PDA. The program accepts one response per request and stores it for later verification.

The tests check the receipt format, the link between nonce and request, single fulfillment and the required callback authority. [MagicBlock VRF quickstart](https://docs.magicblock.gg/pages/verifiable-randomness-functions-vrfs/how-to-guide/quickstart) · [Deploying Solana programs](https://solana.com/docs/programs/deploying)
