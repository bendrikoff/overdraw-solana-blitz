# Overdraw

Overdraw is a head-to-head card game on Solana Devnet. Build a hand closer to 21 than your opponent’s without going bust. The first player to reach three points wins the duel and the escrowed stakes. [Play Overdraw](https://halwa-games.lol/)

## Play a duel

Two players each need a Solana wallet with Devnet SOL. One player chooses **Create a room**, sets a stake and shares the room code. The other chooses **Join a room**. Both players sign the stake transaction. They take turns signing for each round’s deal. In **Collection**, players can open card packs and equip designs saved to their wallet.

## Verify a deal

Overdraw requests randomness from MagicBlock VRF for each shuffle and pack opening. The links below follow one round from its request to the oracle callback. [VRF request](https://explorer.solana.com/tx/5MDAUpNrw1dZpJZSH4pLvkaLmugaPav6jUARmPYp3PTU33bz8U6LLQapecKE9EoqdAKrWj42bxvGmTUgHwCx1Bpo?cluster=devnet) · [Oracle callback](https://explorer.solana.com/tx/4eJSJzR9fAgMGENM4StYiZytBJtutKzonuzRmBRtS7Dok5Zt2bAsvJHtWWX7BEtMMQ5duW1JT5fN9MWVbRbiZwCh?cluster=devnet)

The Rust programs implement the VRF request and callback, and the two-player stake escrow. [Deck verification guide](OVERDRAW-VRF.md) · [VRF source](chain/programs/overdraw-vrf/src/lib.rs) · [Escrow source](chain/programs/overdraw-wager/src/lib.rs)

## Run locally

Use Node.js 22.16 or later. From the repository root, run the following commands and open [localhost on port 3000](http://localhost:3000/).

```sh
npm ci
npm test
npm start
```

To verify the Devnet receipt above, run the following command from the repository root.

```sh
npm run proof:devnet -- BKws76gMaANyKcvoARJSCCdThsonQGDz6osbjzmuGMmL
```

A local server creates its own referee wallet for escrow settlement. To play staked duels on that server, fund the public referee address returned by `/api/matches/wager-config` with Devnet SOL.

## Hosting and configuration

The Node.js server serves the game and the API that players use to verify deals. For a local run, you can also install dependencies with `npm install` and start the server with `npm start` from the repository root. For a public demo, serve the game over HTTPS, set `HOST=0.0.0.0`, and set `PORT` to the port assigned by your hosting platform.

| Server setting | Purpose |
| --- | --- |
| `OVERDRAW_PROGRAM_ID` | Public address of your deployed VRF program. Defaults to the address in `chain/deployment.devnet.json`. |
| `OVERDRAW_RPC_URL` | Devnet RPC endpoint for the server and verification commands. Defaults to Solana’s public Devnet RPC. |
| `OVERDRAW_PUBLIC_RPC_URL` | Devnet RPC endpoint for the browser. Use a public endpoint or an API key restricted to your site. |
| `OVERDRAW_ROUNDS_DIR` | Data directory outside the website directory. Use a persistent volume when hosting. SQLite stores rooms, duels and their transcripts here. |

## Solana Blitz v10 demo

1. Deploy the Overdraw VRF program to Solana Devnet. The deployment script saves its public address. For an existing deployment, set `OVERDRAW_PROGRAM_ID` to its address. The server reads the configuration when a request arrives. [Build and deploy the program](chain/README.md)
2. Open **Collection → Packs** to see both prices in Devnet SOL. **Classic Pack** costs 0.01 SOL. **Atelier** costs 0.025 SOL and guarantees at least one Rare or better. Select **Buy and open** and confirm the purchase in your wallet. Before signing, you can see the estimated total, including the opening account deposit and the MagicBlock and Solana fees. The three cards appear after the oracle responds. Use **Resume opening** to finish a paid opening.
3. Connect your wallet. In **Create a room**, set a stake in Devnet SOL and sign the message to create the room. Keep the room open and send the second player the room code or use **Copy invite link**. In **Join a room**, the second player chooses the room or enters its code, checks the stake and signs the message to join. Both wallets then sign one transaction that deposits their equal stakes into escrow. Once it finalizes, the players take turns signing for the deal and taking the first turn in each round. After a round, you have seven days to download its public transcript.
4. To verify an opening independently, run `npm run proof:devnet -- <opening-PDA>`. For a completed round, pass the path to its saved JSON transcript as the second argument. The verifier needs the public program ID and access to Devnet. Use the confirmed transaction link in the output as integration proof for the submission. [Solana Blitz submission form](https://build.magicblock.app/?stage=blitz#submit)

## Collections and pack recovery

Open **Collection → Connect wallet** and sign the message with the same Solana wallet on each device. The server stores your cards, verified pack openings and equipped designs in `collections.sqlite` on the persistent volume alongside the duel database. New pack purchases use Solana Devnet. Cards already saved in SQLite are available on any device linked to that wallet.

To recover a paid pack in another browser, connect the wallet that bought it, open **Collection → Packs → Recover a paid pack**, and enter its opening account address. Older openings with a Devnet receipt can also be recovered this way. Unverified cards from an older browser stay in that browser’s local archive. You can mint an individual card as a Metaplex Core NFT with the project’s separate export and minting tool. [Export card designs and mint NFTs](nft/README.md)

## Controls and abilities

Open **Rules** at the table for the in-game guide. Select a card with the mouse or the arrow keys. Press **1** to play it, **2** to swap it, or **3** to stand. Each player has two swaps for the entire duel. The first player to reach three points wins. Use the sound button to turn sound on.

The host sets the stake in test SOL to the nearest lamport. Each player chooses one ability when creating or joining a room. The ability lasts for the duel and refreshes at the start of each round. Overdraw adapts these effects for its own ruleset independently of Dolero’s official rules.

| Ability | Effect |
| --- | --- |
| **Third Eye** | See your opponent’s hand for the rest of the round. |
| **Double Points** | The winner of this round earns two points. |
| **Rewind** | Remove your most recently played card from the table before you stand. |
| **Seal** | Block your opponent’s swaps for the rest of the round. |

## Devnet SOL stakes and payouts

Both players sign the same transaction for equal stakes. The game deals the first round once the escrow deposit is final. The host pays the transaction fee and a refundable deposit for the escrow account. The winner receives both stakes, and the host gets the account deposit back. Round points decide who wins the duel.

The server signs the result with a separate referee key. The escrow program can pay the pot to either of the two registered wallets or refund both stakes. Leaving before the first deal refunds any funded stakes. Once play begins, leaving or taking five minutes to act forfeits the pot to the opponent. If both players disconnect, both stakes are refunded. Two hours after the signing window closes, either player can open **Last stake** and select **Refund expired stakes** to request a refund. The receipt includes links to the transactions. [Devnet escrow program](https://explorer.solana.com/address/m9WUEWeBWMevsVy9v5NCB1bx9vGLaNB6BrVzR8iMD82?cluster=devnet)

The server records signed transactions and payout decisions in `multiplayer.sqlite` before sending transactions. It resumes processing after a restart. It creates `coin-referee.json` in `OVERDRAW_ROUNDS_DIR` with file permissions `0600`. Keep this file in a secure backup of the persistent volume. The `/api/matches/wager-config` endpoint returns the referee’s public address for funding Devnet transaction fees.

In **Leaderboard**, **By wins** counts duel victories, including confirmed wins from earlier points-based games. **By winnings** totals the opponents’ stakes won in confirmed Devnet payouts. Refunds and points from earlier games are excluded from SOL winnings.

## Tests

`npm test` covers the rules, scoring, collections, the binary VRF format, transaction retries, server-side dealing and transcript verification. To test with a live oracle, use your deployed program and a Devnet transaction.
