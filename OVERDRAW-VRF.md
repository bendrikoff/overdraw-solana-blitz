# How to verify an Overdraw deck

For each round on Solana Devnet, the server generates a fresh secret and returns a hash that commits it to the round ID. The player signing for the deal creates an opening account that records the commitment. The Overdraw program requests 32 random bytes from the default MagicBlock VRF queue. The server secret and the finalized oracle response determine the order of all 52 cards. Both players’ opening hands, draws and swaps come from that deck.

After the round, the server reveals the secret. The game recomputes the commitment and checks the shuffled deck against the draw history. Players can repeat the check independently using the Solana Explorer link and the JSON transcript. Both players deposit their Devnet SOL stakes before the first deal. Their wallets cover the applicable account deposits and network fees.

## Card packs and reproducible artwork

Each pack purchase is a separate Solana Devnet transaction. A Classic Pack costs 0.01 SOL and an Atelier pack costs 0.025 SOL. The signed transaction specifies the exact price. The program transfers that amount to the project treasury and sends one request to the oracle. The receipt records the amount in lamports and the treasury address. Verified opening metadata uses the source `magicblock-vrf-devnet`. The on-chain record lets anyone verify where the seed came from and reproduce each card’s artwork. Exports of archived local packs use `local-unverified`.

The program creates a program-derived address (PDA) for the opening and stores its owner, nonce and pack type in the account. This version uses the `overdraw-pack-v1` rules. On callback, the program checks the oracle signer PDA specific to Overdraw and matches the nonce to the pending opening. The first accepted response fixes the `openingSeed`. A player who reconnects reads that same record. Each new pack gets its own request.

| Step | Inputs and results |
| --- | --- |
| Draw the three cards | `derivePackInstances(openingSeed, packId)` in `collection.js` takes a 32-byte `openingSeed`, serialized as 64 lowercase hexadecimal characters, and a `packId` of `classic` or `atelier`. It returns the pattern family and individual seed for slots 0, 1 and 2. |
| Identify an instance | The ID is `od1-<individual-seed>`. Both sides of the card share this ID. |
| Derive the rank, suit and artwork | `deriveCardIdentity(seed)` uses `overdraw-card-v1` to derive `rank`, `suit` and `cardKey` from the individual seed. In `overdraw-instance-v2`, `renderCollectibleFaceSvg(instance)` renders the face from the game’s pixel artwork, a procedural color layer and corner indices. `renderPatternSvg(instance, 'back')` renders the back. |
| Verify published files | For version 2, `image` contains the complete card face and the second SVG contains the back. Metadata records the pack and card identity algorithms, the pattern, face and finish versions, both seeds, slot, family, rank, suit and SHA-256 hashes of both sides. Version 1 verification uses the original card back and face overlay with their original hashes. |

In `overdraw-pack-v1`, the hash input begins with four UTF-8 strings joined by a null byte. In order, they are `overdraw-pack-v1`, `packId`, `openingHexLower` and the decimal `slot`. To derive the artwork seed, append a null byte and `art`, compute SHA-256, then set the lowest two bits of the final byte to the slot number. Pattern family selection uses a separate `family` input, a sampling-attempt counter and the weights in the shared catalog. `derivePackInstances` implements the sampling and guaranteed-rarity rules.

The minting tool creates a Metaplex Core NFT for a selected slot. For `overdraw-instance-v3`, it reads the finalized Devnet account, checks that the original NFT recipient owns the pack opening, and regenerates all three instances, their images and their hashes. Repeating the command with the same minting key, collection and instance ID uses the same asset address. After a transfer, the verifier checks the NFT against its current owner.

[Export, mint and verify an NFT](nft/README.md) · [Build and deploy the VRF program](chain/README.md)
