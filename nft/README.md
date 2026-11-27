# Overdraw collectible cards on Solana Devnet

Opening a pack gives you three playing cards. Each instance has its own rank, suit and pattern. The generator exports a complete card face with corner indices and either pips or a court portrait, a separate card back, and Metaplex JSON metadata. Both sides use the same pattern and pixel-art modules as the browser game.

## Export a pack

Use Node.js 20 or later. Take the `packId` and `openingSeed` from the local opening you want to reproduce. This version supports `classic` and `atelier`. The seed is 32 bytes encoded as 64 lowercase hexadecimal characters. The same pack ID and seed reproduce all three cards.

```powershell
cd nft
$published = "https://example.com/overdraw/drops"
$pack = "classic"
$openingSeed = "<64 lowercase hex characters from the original opening>"
npm run metadata -- $published "./export" $pack $openingSeed
```

Replace the example URL with the public HTTPS directory where you will host the files. For a trial export, generate a fresh seed with `node -p "require('node:crypto').randomBytes(32).toString('hex')"`. The export runs locally and requires neither a wallet nor the Metaplex SDK.

Publish the contents of `export` at `$published`, preserving the subdirectories and the exact SVG bytes. The directory contains `collection.json`, the collection cover and three files per slot. For the first card, `slot-0-front.svg` is the complete face and `slot-0-back.svg` is its back. The command prints the slot, card (such as Q♥), pattern family, instance ID and metadata URI. Local instance files go under `overdraw-instance-v2/`. New cards can use the original collection. Repeating the export with the same inputs reproduces the same files.

## Metadata fields

| Field in `properties.overdraw` | Value |
| --- | --- |
| `schema`, `pack_algorithm` | `overdraw-instance-v2` and `overdraw-pack-v1` for a local export. |
| `pack_id`, `opening_seed`, `slot` | Pack type, original 32-byte opening seed and slot from 0 to 2. |
| `instance_id`, `seed` | Instance ID (`od1-<seed>`) and the 32-byte seed for this card. |
| `skin_id`, `rarity`, `finish` | Pattern family, rarity and finish from the game catalog. |
| `identity_algorithm`, `rank`, `suit`, `card_key` | `overdraw-card-v1` derives the rank, suit and card key from the individual seed, for example `Q`, `♥` and `Q♥`. |
| `renderer_version`, `face_version`, `foil_version` | Versions of the pattern renderer, complete face and color finish. All three are currently `1`. |
| `back_sha256`, `front_sha256` | SHA-256 hashes of the exact UTF-8 bytes of the two SVGs. |
| `source` | `local-unverified` for a local pack or `magicblock-vrf-devnet` for a verified opening. |

The `image` field points to the complete face. `properties.files` lists both the face and the back. `deriveCardIdentity(seed)` determines the rank and suit. Minting and verification both check the NFT fields, pack slot and hashes of both sides. The face combines pixel art from `face-art.js`, the colored pattern and indices in opposite corners. Cards of the same rank can have different artwork.

The `overdraw-instance-v1` verifier uses the original card back in `image` and the original transparent face overlay in the second SVG. You can still verify those URIs, hashes and receipts with `verify-instance`. New local mints use version 2. Mints from verified Devnet openings use version 3.

## Mint a specific card

From the `nft` directory, install the SDK and set the path to a wallet keypair funded with Devnet SOL. Keep that file outside the project and the website directory. Use this key to create the collection once.

```powershell
npm install --include=dev
$env:OVERDRAW_DEVNET_KEYPAIR = "C:\keys\overdraw-devnet.json"
npm run create-collection -- "$published/collection.json"
```

Copy `skin`, `id` and the `metadata` URI from the same slot in the export output. Enter the collection address and the recipient’s wallet address.

```powershell
$family = "<skin from the export output>"
$instance = "<id from the same row>"
$metadata = "<full HTTPS metadata URI from the same row>"
$collection = "<collection address>"
$recipient = "<recipient wallet address>"
npm run mint-instance -- $family $collection $recipient $metadata $instance
```

Before sending the transaction, the CLI reproduces the pack from `opening_seed`, verifies the rank and suit from the individual card seed, and compares the downloaded SVGs with the shared renderer’s output. The Core record includes the family, individual seed, slot, rank, suit, card key, pattern version, source, original recipient and a hash of the issuance data. After confirmation, the CLI verifies the new record. Repeating the command with the same minting key, collection and instance ID uses the same NFT address.

An owner or event organizer can independently verify an NFT. This command reads public Devnet data and requires no keypair. If the NFT has been transferred, supply the current owner’s address.

```powershell
npm run verify-instance -- "<NFT address>" $collection "<current owner address>" $instance
```

## Export a verified VRF opening

After opening a pack on Solana Devnet, copy the opening account address and the public address of the wallet that bought the pack. From `nft`, install the main game’s dependencies and set `OVERDRAW_PROGRAM_ID` from your trusted deployment configuration.

```powershell
npm --prefix .. install
$env:OVERDRAW_PROGRAM_ID = "<deployed Overdraw program address>"
$opening = "<Devnet pack opening account address>"
$owner = "<wallet that opened the pack>"
npm run metadata -- $published "./export" --devnet $opening $owner
```

The export reads Devnet and writes files locally without a signing key. It reads the pack type and 32 random bytes from the finalized account and checks the program ID, opening PDA, wallet and request kind. All three records include the opening address, wallet, program ID, nonce and card slot. Both `mint-instance` and `verify-instance` repeat the Devnet checks and regenerate both sides of each card.

The original NFT recipient must be the wallet that opened the pack. After a transfer, pass the current owner to `verify-instance`. A repeat mint by the same issuer for the same collection and card uses the same Core address. Enforcing one mint per slot across different issuers and collections would require an on-chain claim instruction that marks the slot as used.

[Metaplex Core](https://www.metaplex.com/docs/smart-contracts/core/create-asset) · [Solana Devnet](https://solana.com/docs/references/clusters) · [MagicBlock VRF](https://github.com/magicblock-labs/solana-vrf)
