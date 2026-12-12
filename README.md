# Dustwipe

Dustwipe cleans the junk out of a Solana wallet, one card per token. Swipe left to remove, right to keep; every card says in one plain sentence why Dustwipe thinks a token is a scam, dead, dust, worth selling or worth keeping, using Coingecko onchain (GeckoTerminal) market data and a real Jupiter sale quote. At the end you approve everything in one wallet prompt: sellable tokens are sold for SOL, the rest are burned and their accounts closed to get the rent back.

**Live app:** https://dustwipe.pew.dev · **Try it without a wallet:** [dustwipe.pew.dev/?demo=1](https://dustwipe.pew.dev/?demo=1)

Built for the Coingecko API × Superteam "Long Tail" hackathon (Consumer Apps). All work in this repository was built from 1 December 2026 onwards.

| The Junk pile (375 px) | Dragging a card shows the outcome | Review: one approval for everything |
|---|---|---|
| ![Junk pile card on a phone](docs/screenshots/mobile-junk-pile.png) | ![A Live card dragged left with its SELL stamp](docs/screenshots/mobile-sell-stamp.png) | ![Review screen on a phone](docs/screenshots/mobile-review.png) |

![Desktop: card stack with the running totals beside it](docs/screenshots/desktop-deck.png)

More in [`docs/screenshots/`](docs/screenshots/): results, the no-wallet screen, a sale price that couldn't be fetched (with Try again), and the desktop review screen. All are from demo mode.

## Run it

Requirements: Node.js 20.9 or later (Next.js 16), pnpm.

```bash
git clone https://github.com/PewDotDev/dustwipe.git
cd dustwipe
cp .env.example .env.local   # then fill in the values below
pnpm install
pnpm run dev                 # http://localhost:3000
```

| Variable | Needed for | Notes |
|---|---|---|
| `COINGECKO_API_KEY` | real wallets | Coingecko Pro API key (Analyst plan or above: the batch token price, `tokens/multi` and trades endpoints need it). Server-only: read in API routes and never sent to the browser. Never prefix it with `NEXT_PUBLIC_`. |
| `SOLANA_RPC_URL` | real wallets | Solana mainnet RPC used to read the wallet, simulate and send. Server-only: the browser calls `/api/rpc`, which forwards only the methods Dustwipe uses, so a provider key in the URL never reaches the client. Defaults to `https://api.mainnet-beta.solana.com`, which refuses browsers (hence the proxy) and rate-limits quickly; use a provider URL in production. |
| `JUPITER_API_KEY` | optional | Jupiter API key (developers.jup.ag). Keyless works but is limited to about 0.5 requests a second, so big wallets load their sale prices slowly. Server-only. |

Those three are the only environment variables the app reads. `pnpm run build` succeeds with none of them set (demo mode still works fully).

Other scripts: `pnpm test` (Vitest, engine tests), `pnpm run lint`, `pnpm run build`, `pnpm run record:demo` (see below).

## Demo mode

Open `/?demo=1`. No wallet and no API key are needed. The page is labelled **Demo data**.

- The wallet is synthetic (a made-up owner address), holding **real Solana mints** chosen so every case shows up: every Category, a Junk pile, Empty accounts, Protected tokens, a Frozen holding, a Token-2022 holding whose rules block closing, and a sale price that arrives late and fails twice (so the error state and Try again can be seen).
- Market data and Jupiter quotes are **real recorded responses** (`src/fixtures/demo/*.json`), judged as of the recording time so the demo never goes stale.
- Nothing is signed or sent: the approve step pretends to sign, shows one plausible failed sale, and "Retry failed" succeeds.
- The same fixtures drive the engine tests.

Refresh the recording with `pnpm run record:demo`. With `COINGECKO_API_KEY` set it records from the Coingecko Pro API, exactly as the app calls it. **Without a key it falls back to the public, keyless GeckoTerminal API** (`api.geckoterminal.com/api/v2`, same paths after `/onchain` and same response shapes, about 30 calls a minute, no trades or top holders) plus the public Coingecko API for SOL→USD; the fixtures in this repo were recorded that way and say so in `market.json`'s `source`. Jupiter is called keyless unless `JUPITER_API_KEY` is set. No key is ever written to the fixtures (a test checks).

## How Coingecko API is used

Every call goes through Dustwipe's own server routes (`src/app/api/coingecko/*`), which add the `x-cg-pro-api-key` header to `pro-api.coingecko.com` and cache answers for 60 s. The browser never sees the key. All onchain data is for the `solana` network.

| Endpoint | What it drives in the UI |
|---|---|
| `GET /onchain/simple/networks/solana/token_price/{addresses}?include_inactive_source=true` (up to 100 mints per call) | Each token's USD price and last trade time: the market value used to order cards before quotes arrive, the "About $X at today's market price" reason lines, and the **Dead** rule "no trade in 30+ days". |
| `GET /onchain/networks/solana/tokens/multi/{addresses}?include=top_pools&include_inactive_source=true` (up to 50 per call) | Each token's top pool and its liquidity: the **Dead** rules "no pool" and "less than $500 on offer" (reason line: "…too little for anyone to buy yours"), and part of the **Scam** rule (freeze authority on and no pool). |
| `GET /onchain/networks/solana/tokens/{address}/info` (one per token) | Name, symbol and logo on the card; `gt_score`, `is_honeypot` and freeze authority for the **Scam** category ("Selling disabled for your safety"). |
| `GET /onchain/networks/solana/tokens/{address}/trades?trading_period=30d` | The last trade time when neither the price nor the pool data has one (the 30-day Dead rule). |
| `GET /onchain/networks/solana/tokens/{address}/top_holders` | Served by `/api/coingecko/tokens/{mint}/holders` for tuning; the cards don't use it yet. |
| `GET /simple/price?ids=solana&vs_currencies=usd` | SOL→USD: every "≈ US$" line (cards, "Back so far", the review screen's "You get back"), and the $50 Worth keeping threshold on Real sale value. |

Attribution follows Coingecko's attribution guide: "On-chain data provided by GeckoTerminal" (linked to geckoterminal.com) under every card and on the review screen, and "Data provided by Coingecko" (linked to coingecko.com/en/api) next to the USD figures. Sale prices come from Jupiter and are credited to Jupiter, never to Coingecko. Text credits only, no logos. Dustwipe is an independent hackathon project, not affiliated with or endorsed by Coingecko, GeckoTerminal or Jupiter.

## How Solana is used

- **Wallet connection:** Solana Wallet Adapter with Wallet Standard. Desktop extensions (Phantom, Solflare, Backpack); Mobile Wallet Adapter (`@solana-mobile/wallet-standard-mobile`) on Android Chrome; "Open in Phantom / Solflare" deep links on iOS Safari. Only the option that works in the current browser is shown.
- **Reading the wallet:** the browser reads every token account under both the Token program and Token-2022 from the RPC, with balance, decimals, actual rent lamports, frozen state and Token-2022 extensions (transfer fee with withheld amount, transfer hook, non-transferable and other close blockers). NFTs are left out. SOL, wSOL, major stablecoins and liquid staking tokens are Protected and never shown as removable.
- **Burn & reclaim and Close:** `burn` + `closeAccount` pairs (each with its own program) packed as many per transaction as fit under the size limit; withheld Token-2022 transfer fees are moved to the mint first; Empty accounts get `closeAccount` only. The rent comes back to the owner.
- **Selling:** Jupiter Swap V2 `/build` (ADR 0001) returns the swap instructions for the whole holding to SOL; Dustwipe assembles one swap per transaction, with the account's close in the same transaction when it fits.
- **Before signing:** every transaction is simulated; anything that would fail is left out with a plain reason. Compute unit limits come from simulation, priority fees from `getRecentPrioritizationFees` (75th percentile, capped).
- **Signing and sending:** one `signAllTransactions` prompt (one prompt per transaction when the wallet can't sign several), then send and confirm with Explorer links; an expired blockhash is retried once; "Retry failed" rebuilds only what failed.
- **Safety:** the engine checks every instruction sends value only to the owner's own accounts. No fee wallet, no custody.

## Errors and empty states

Every failure gets a plain-language message and a Try again: the Solana RPC not answering, refusing the request or rate-limiting, Coingecko unavailable or busy, a Jupiter sale price that couldn't be fetched (the card can still be swiped; sell or burn is settled at review), a refused wallet connection and a rejected signature. Wallets with nothing to clean, or only Protected tokens, say so instead of showing an empty deck.

## Project layout

- `src/engine/`: the framework-free cleanup engine (categories, reason lines, Queue, review totals, transaction packing, safety rule, plain-language problems). All tests live here (`*.test.ts`).
- `src/engine/config.ts`: every category cut-off and word list.
- `src/adapters/`: wallet reader (RPC), market data (Coingecko), swap quoter (Jupiter), chain (simulate/sign/send), and the demo fixtures.
- `src/app/`: the Next.js UI and the server-only API routes. `/debug` (not linked anywhere) lists every holding with its raw data and Category for a connected or typed-in address.
- `GLOSSARY.md` and `docs/adr/`: the vocabulary and decisions.

## Maintainer checklist (before submitting)

Things only the maintainer can do or verify:

- [x] Put the real Coingecko Pro key in `.env.local` (and in Vercel) as `COINGECKO_API_KEY`; never commit it. Optionally add `JUPITER_API_KEY` (strongly recommended for wallets with many tokens) and a provider `SOLANA_RPC_URL`.
- [x] Deploy to Vercel: import the repo, set the three variables above (all server-only), deploy, then replace the live URL placeholder at the top of this README.
- [x] `/debug` against a real wallet with the Pro key: check categories and reason lines look right, and tune `src/engine/config.ts` if needed.
- [ ] Real wallet connect on desktop extensions (Phantom, Solflare, Backpack). _One wallet connected in Brave; Solflare and Backpack still to try._
- [ ] Android Chrome over HTTPS: Mobile Wallet Adapter connect and signing (MWA only registers over HTTPS). _Not tested: no Android device to hand._
- [x] iOS Safari: the "Open in Phantom / Solflare" deep links, then connecting inside each wallet's in-app browser.
- [ ] In-app browsers (Phantom, Solflare, Backpack): only the working connect option shows. _Phantom and Solflare show only their own connect button; Backpack still to try._
- [ ] Real signing and sending with a wallet holding a little junk: a sale, a burn & reclaim, an Empty account close, a rejected prompt, and Retry failed. Check the Explorer links.
- [ ] Phone layout on real devices (checked at 375 px and desktop in a browser, see `docs/screenshots/`).
- [ ] Record the demo video (up to 3 minutes) and make it public.
- [ ] Make the GitHub repo public, after one last check that no key is in the history (`git log -p | grep -i "x-cg-pro-api-key\|CG-"`).
