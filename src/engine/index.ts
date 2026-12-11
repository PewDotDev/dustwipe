/**
 * Dustwipe's cleanup engine: framework-free domain logic behind three stages.
 *
 *   1. wallet + market data -> cards      (buildCards)
 *   2. swipe / undo / change-how events -> the Queue  (startQueue, applyQueueEvent)
 *   review: the Queue as rows and totals               (settleRemoves, reviewQueue, reviewTotals)
 *   3. reviewed Queue -> unsigned, packed, labelled transactions (buildTransactions)
 *
 * It reads the outside world only through the ports in ./ports.
 */
import type {
  Address,
  MarketData,
  Pool,
  SellQuote,
  SwapQuoter,
  TokenAccount,
  TokenExtensions,
  TokenInfo,
  TokenPrice,
  TokenProgram,
  WalletReader,
} from "./ports";

import type { TransactionPlan } from "./transactions";
import { fromSource, taggedWith } from "./problems";
import { formatUsd, lamportsToUsd } from "./money";
import { CARD_RULES, CATEGORY_RULES, IMITATION_TARGETS, LINK_DOMAINS, PROTECTED_MINTS, SCAM_WORDS } from "./config";

export type * from "./ports";

// ---------------------------------------------------------------------------
// Stage 1: wallet + market data -> cards

export interface Card {
  mint: Address;
  /** The holding's token account. */
  account: Address;
  name: string;
  symbol: string;
  imageUrl?: string;
  /** Balance in whole tokens, as an exact decimal string. */
  balance: string;
  /** Balance in base units: the amount a Sell swaps or a burn destroys. */
  amount: bigint;
  decimals: number;
  program: TokenProgram;
  /** Token-2022 rules that change how this holding can be removed. */
  extensions: TokenExtensions;
  /** The account's actual lamport balance (its Rent). */
  rentLamports: bigint;
  /** Set when the only possible Action is Keep, with the line shown on the card. */
  keepOnly?: KeepOnly;
  /** Dustwipe's verdict; absent on Keep-only cards. */
  category?: CardCategory;
  /** One plain-language sentence explaining the verdict (or why the holding is Keep only). */
  reason: string;
  /** The market data the verdict was built from (shown on /debug). */
  market: CardMarketData;
  /** Sell vs Burn & reclaim, once a swap quote has been checked. */
  sale?: SaleComparison;
}

/** How a Remove is carried out (Glossary: Action): Sell, or Burn & reclaim. */
export type RemoveAction = "sell" | "burn-and-reclaim";

/** The honest comparison behind a final Category. Both totals include the account's Rent. */
export interface SaleComparison {
  /** The Jupiter quote the comparison was built from; null when nobody would buy the holding. */
  quote: SellQuote | null;
  /** What selling would really return, in USD (ADR 0002): the quote, never price × balance. */
  realSaleValueUsd: number;
  /** Quote out − network fees + Rent, in lamports. */
  sellTotalLamports: bigint;
  /** Rent − this holding's share of the burn transaction's fees, in lamports. */
  burnTotalLamports: bigint;
  /** The better of the two. */
  recommended: RemoveAction;
}

export interface CardMarketData {
  /** Token info and security data; null when there is none. */
  info: TokenInfo | null;
  priceUsd?: number;
  /** Price × balance in USD: a first guess, never the Real sale value (ADR 0002). */
  marketValueUsd: number;
  /** Who the price comes from: GeckoTerminal market data, or a Jupiter quote when there was none. */
  priceSource?: "coingecko" | "jupiter";
  /** The token's most liquid pool; null when it has none. */
  topPool: Pool | null;
  /** ISO 8601 time of the last trade, when one is known. */
  lastTradeAt?: string;
}

export type CategoryName = "scam" | "dead" | "worth-keeping" | "sellable" | "dust";

export interface CardCategory {
  name: CategoryName;
  /** True until a swap quote has confirmed it. */
  provisional: boolean;
}

export interface KeepOnly {
  reason: "frozen" | "token-rules";
  message: string;
}

/** A holding Dustwipe saw and leaves alone without showing a card. */
export interface KeptHolding {
  mint: Address;
  account: Address;
  /** Balance in whole tokens, as an exact decimal string. */
  balance: string;
}

/** A token account with a zero balance: never a card, only closed for its Rent. */
export interface EmptyAccount {
  account: Address;
  mint: Address;
  program: TokenProgram;
  /** Token-2022 rules on the account (a withheld transfer fee is moved to the mint before closing). */
  extensions: TokenExtensions;
  /** The account's actual lamport balance, returned when it is closed. */
  rentLamports: bigint;
}

export interface CleanupView {
  cards: Card[];
  /** Protected tokens: no card, counted under "Keep N". */
  protectedTokens: KeptHolding[];
  /** Empty accounts, for "Close N empty accounts". */
  emptyAccounts: EmptyAccount[];
  /** SOL's price in USD, for showing values in money people know. */
  solUsd: number;
  /**
   * The Junk pile, shown first, when there are at least the configured minimum of Scam and
   * zero-value Dead holdings. Its holdings lead `cards`, in the pile's order.
   */
  junkPile?: JunkPile;
}

/** One card grouping every Scam and zero-value Dead holding, removed in one gesture. */
export interface JunkPile {
  /** The token accounts in the pile, in card order. */
  accounts: Address[];
  dead: number;
  scam: number;
  /** What burning them all gets back, rent included, in lamports. */
  burnTotalLamports: bigint;
}

export interface BuildCardsInput {
  owner: Address;
  wallet: WalletReader;
  market: MarketData;
  quoter?: SwapQuoter;
  /** The current time, for "no trades in N days". Defaults to now. */
  now?: Date;
}

export async function buildCards({ owner, wallet, market: untagged, now = new Date() }: BuildCardsInput): Promise<CleanupView> {
  const market = taggedWith("market-data", untagged);
  const protectedTokens: KeptHolding[] = [];
  const emptyAccounts: EmptyAccount[] = [];
  const cardHoldings: TokenAccount[] = [];
  for (const account of await fromSource("wallet", () => wallet.getTokenAccounts(owner))) {
    if (account.amount === 0n && !account.extensions.closeBlockers?.length) {
      emptyAccounts.push({
        account: account.address,
        mint: account.mint,
        program: account.program,
        extensions: account.extensions,
        rentLamports: account.rentLamports,
      });
      continue;
    }
    if (looksLikeNft(account)) continue;
    if (Object.hasOwn(PROTECTED_MINTS, account.mint)) {
      protectedTokens.push({
        mint: account.mint,
        account: account.address,
        balance: formatUnits(account.amount, account.decimals),
      });
      continue;
    }
    cardHoldings.push(account);
  }

  const mints = [...new Set(cardHoldings.map((account) => account.mint))];
  const [prices, topPools, solUsd] = await Promise.all([
    market.getTokenPrices(mints),
    market.getTopPools(mints),
    market.getSolUsdPrice(),
  ]);

  const cards = await Promise.all(
    cardHoldings.map(async (account): Promise<Card> => {
      const info = await market.getTokenInfo(account.mint);
      const price = prices[account.mint] ?? null;
      const topPool = topPools[account.mint] ?? null;
      const lastTradeAt =
        price?.lastTradeAt ??
        topPool?.lastTradeAt ??
        (topPool ? (await market.getRecentTrades(account.mint))[0]?.at : undefined);
      const marketValueUsd = price ? price.priceUsd * Number(formatUnits(account.amount, account.decimals)) : 0;
      const unsellable = Boolean(account.extensions.transferHook || account.extensions.nonTransferable);
      const facts: MarketFacts = { info, price, topPool, lastTradeAt, marketValueUsd, solUsd, unsellable };
      const holdingKeepOnly = keepOnly(account);
      const verdict = holdingKeepOnly ? { reason: holdingKeepOnly.message } : judge(facts, now);
      return {
        mint: account.mint,
        account: account.address,
        name: info?.name ?? account.mint,
        symbol: info?.symbol ?? account.mint,
        imageUrl: info?.imageUrl,
        balance: formatUnits(account.amount, account.decimals),
        amount: account.amount,
        decimals: account.decimals,
        program: account.program,
        extensions: account.extensions,
        rentLamports: account.rentLamports,
        keepOnly: holdingKeepOnly,
        ...verdict,
        market: {
          info,
          ...(price && { priceUsd: price.priceUsd, priceSource: "coingecko" as const }),
          marketValueUsd,
          topPool,
          ...(lastTradeAt && { lastTradeAt }),
        },
      };
    }),
  );
  cards.sort((a, b) => estimatedSaleValueUsd(b) - estimatedSaleValueUsd(a));
  const junk = cards.filter(isJunk);
  if (junk.length < CATEGORY_RULES.junkPileMinimum) return { cards, protectedTokens, emptyAccounts, solUsd };
  const junkPile: JunkPile = {
    accounts: junk.map((card) => card.account),
    dead: junk.filter((card) => card.category?.name === "dead").length,
    scam: junk.filter((card) => card.category?.name === "scam").length,
    burnTotalLamports: junk.reduce((sum, card) => sum + removeOutcome(card).backLamports, 0n),
  };
  return {
    cards: [...junk, ...cards.filter((card) => !isJunk(card))],
    protectedTokens,
    emptyAccounts,
    solUsd,
    junkPile,
  };
}

/** What to say instead of the deck when there is nothing to decide on. */
export interface EmptyState {
  title: string;
  message: string;
}

/**
 * The empty state for a wallet with no cards and no Empty accounts to close: nothing at all, or
 * only Protected tokens. Undefined while there is anything to swipe or close.
 */
export function emptyState(view: CleanupView): EmptyState | undefined {
  if (view.cards.length > 0 || view.emptyAccounts.length > 0) return undefined;
  const kept = view.protectedTokens.length;
  if (kept === 0) {
    return { title: "Nothing to clean", message: "This wallet has no tokens to remove and no empty accounts to close." };
  }
  return {
    title: "Nothing to clean",
    message: `Your wallet only holds ${kept} ${kept === 1 ? "token" : "tokens"} Dustwipe always keeps (SOL, stablecoins and major staked SOL), so there is nothing to remove.`,
  };
}

/**
 * Junk pile material: Scam holdings, and Dead holdings with no Real sale value. A Dead verdict
 * still waiting for its quote (a token GeckoTerminal doesn't know) may yet sell, so it stays out.
 */
function isJunk(card: Card): boolean {
  if (card.keepOnly || !card.category || card.category.provisional) return false;
  if (card.category.name === "scam") return true;
  return card.category.name === "dead" && !card.sale?.realSaleValueUsd;
}

/**
 * The best guess at a card's Real sale value before its quote arrives, for card order:
 * nothing for holdings nobody can buy (Scam, Dead, Keep only), else price × balance.
 */
function estimatedSaleValueUsd(card: Card): number {
  if (card.sale) return card.sale.realSaleValueUsd;
  if (card.keepOnly || canNeverSell(card) || card.category?.name === "dead") return 0;
  return card.market.marketValueUsd;
}

/**
 * The cards whose quotes to fetch next, in card order: the card on screen and the `ahead`
 * cards after it (by default the configured number), leaving out any whose Category is already final. Fetching only these keeps
 * the first card from waiting for every quote in the wallet.
 */
export function cardsToConfirm(
  cards: Card[],
  { onScreen, ahead = CARD_RULES.quotesAhead }: { onScreen: number; ahead?: number },
): Card[] {
  return cards.slice(onScreen, onScreen + ahead + 1).filter((card) => card.category?.provisional);
}

export interface ConfirmCardInput {
  owner: Address;
  card: Card;
  quoter: SwapQuoter;
  solUsd: number;
}

/**
 * Turns a Provisional category into a final one with a Jupiter quote for the whole holding.
 * Cards whose Category is already final (or that are Keep only) come back unchanged.
 * Throws when the quote can't be fetched right now; the card then stays Provisional.
 */
export async function confirmCard({ owner, card, quoter, solUsd }: ConfirmCardInput): Promise<Card> {
  if (!card.category?.provisional) return card;
  const quote = await fromSource("sale-prices", () => quoter.quoteSellAll({ owner, mint: card.mint, amount: card.amount }));
  const sale = compareSale(quote, card.rentLamports, solUsd);
  // A token GeckoTerminal knows nothing about is provisionally Dead: it stays Dead unless
  // Jupiter will buy it at a profit, and then the price shown is Jupiter's.
  if (card.category.name === "dead") {
    if (!quote) return { ...card, ...dead(NO_EXCHANGE), sale };
    if (sale.recommended !== "sell") return { ...card, ...dead(SELLING_LOSES), sale };
    const priceUsd = sale.realSaleValueUsd / Number(card.balance);
    return {
      ...card,
      ...finalVerdict(sale),
      sale,
      market: { ...card.market, priceUsd, priceSource: "jupiter", marketValueUsd: sale.realSaleValueUsd },
    };
  }
  return { ...card, ...finalVerdict(sale), sale };
}

function compareSale(quote: SellQuote | null, rentLamports: bigint, solUsd: number): SaleComparison {
  const burnTotalLamports = rentLamports - burnFeeLamports();
  const sellTotalLamports = quote ? quote.outLamports - sellFeeLamports() + rentLamports : 0n;
  return {
    quote,
    realSaleValueUsd: quote ? lamportsToUsd(quote.outLamports, solUsd) : 0,
    sellTotalLamports,
    burnTotalLamports,
    recommended: quote && sellTotalLamports > burnTotalLamports ? "sell" : "burn-and-reclaim",
  };
}

/** Dead without a quote; Worth keeping above the keep threshold, then Sellable when selling nets more than burning, else Dust. */
function finalVerdict(sale: SaleComparison): Verdict {
  if (!sale.quote) return dead("Nobody is buying this token right now, so it can't be sold.");
  const usd = formatUsd(sale.realSaleValueUsd);
  if (sale.realSaleValueUsd > CATEGORY_RULES.keepAboveUsd) {
    return {
      category: { name: "worth-keeping", provisional: false },
      reason: `It would sell for about ${usd} right now. Worth keeping unless you want the SOL.`,
    };
  }
  if (sale.recommended === "sell") {
    const impact = sale.quote?.priceImpact ?? 0;
    if (impact >= CATEGORY_RULES.priceImpactNoteFrom) {
      return {
        category: { name: "sellable", provisional: false },
        reason: `You'd get ${Math.round(impact * 100)}% less than the market price because few people trade it.`,
      };
    }
    return {
      category: { name: "sellable", provisional: false },
      reason: `Someone will buy this from you for about ${usd} right now.`,
    };
  }
  return { category: { name: "dust", provisional: false }, reason: SELLING_LOSES };
}

/** Estimated fees of one sell transaction: the base fee plus the capped priority fee. */
function sellFeeLamports(): bigint {
  return CATEGORY_RULES.baseFeeLamports + CATEGORY_RULES.priorityFeeCapLamports;
}

/** Estimated share of a batched burn transaction's fees for one holding. */
function burnFeeLamports(): bigint {
  return sellFeeLamports() / CATEGORY_RULES.burnsPerTransactionEstimate;
}

interface Verdict {
  category: CardCategory;
  reason: string;
}

/** What GeckoTerminal knows about a holding's token. */
interface MarketFacts {
  info: TokenInfo | null;
  price: TokenPrice | null;
  topPool: Pool | null;
  /** ISO 8601 time of the last trade; undefined when none happened in the last 30 days or it is unknown. */
  lastTradeAt?: string;
  /** Price × balance in USD: only a first guess, never the Real sale value (ADR 0002). */
  marketValueUsd: number;
  solUsd: number;
  /** Token-2022 rules (a transfer hook, or non-transferable) mean the holding can never be sold. */
  unsellable: boolean;
}

/** Decides a holding's Category, in the order Scam, Dead, then a Provisional one from market data. */
function judge(
  { info, price, topPool, lastTradeAt, marketValueUsd, solUsd, unsellable }: MarketFacts,
  now: Date,
): Verdict {
  if (info?.isHoneypot === true || info?.isHoneypot === "yes") {
    return scam("This token is built so nobody can ever sell it. It's a trap.");
  }
  const imitated = info && imitatedToken(info);
  if (imitated) return scam(`This pretends to be ${imitated}, but it isn't the real one.`);
  if (info && [info.name, info.symbol].some(hasLink)) {
    return scam("Its name sends you to a website. That's a common trick to empty wallets.");
  }
  if (info && [info.name, info.symbol].some(hasScamWord)) {
    return scam("It says you can claim a prize. That's a common trick to empty wallets.");
  }
  if (info?.freezeAuthority) {
    if (!topPool) {
      return scam("Its creator can freeze it in your wallet, and nobody trades it. That's typical of scam airdrops.");
    }
    if (info.gtScore !== undefined && info.gtScore < CATEGORY_RULES.scamGtScoreBelow) {
      return scam(
        "Its creator can freeze it in your wallet, and it shows many warning signs. That's typical of scam airdrops.",
      );
    }
  }

  if (unsellable) return dead("This token's rules stop anyone from selling it, so it can only be burned.");
  if (!info && !price && !topPool) return dead(NO_EXCHANGE, { provisional: true });
  if (!topPool) return dead(NO_EXCHANGE);
  if (topPool.liquidityUsd < CATEGORY_RULES.deadLiquidityBelowUsd) {
    const onOffer = topPool.liquidityUsd < 1 ? `Less than ${formatUsd(1)}` : `Only ${formatUsd(topPool.liquidityUsd)}`;
    return dead(`${onOffer} is on offer for this token anywhere. That's too little for anyone to buy yours.`);
  }
  if (!lastTradeAt) return dead(`Nobody has traded this token in over ${CATEGORY_RULES.deadNoTradeDays} days.`);
  const idleDays = Math.floor((now.getTime() - Date.parse(lastTradeAt)) / DAY_MS);
  if (idleDays > CATEGORY_RULES.deadNoTradeDays) return dead(`Nobody has traded this token in ${idleDays} days.`);

  return provisional(marketValueUsd, solUsd);
}

/**
 * A first guess from market price alone, shown until the swap quote arrives:
 * Worth keeping above the keep threshold, Dust when selling would likely cost more in
 * fees than it returns, Sellable otherwise.
 */
function provisional(marketValueUsd: number, solUsd: number): Verdict {
  // Rent comes back either way, so selling wins when the value beats the extra fees of selling.
  const extraSellFeeUsd = lamportsToUsd(sellFeeLamports() - burnFeeLamports(), solUsd);
  const name: CategoryName =
    marketValueUsd > CATEGORY_RULES.keepAboveUsd
      ? "worth-keeping"
      : marketValueUsd > extraSellFeeUsd
        ? "sellable"
        : "dust";
  const amount =
    marketValueUsd < CARD_RULES.smallestUsdShown ? `Less than ${formatUsd(CARD_RULES.smallestUsdShown)}` : `About ${formatUsd(marketValueUsd)}`;
  return { category: { name, provisional: true }, reason: `${amount} at today's market price. Checking sale price…` };
}

const DAY_MS = 24 * 60 * 60 * 1000;
const NO_EXCHANGE = "No exchange lists this token. Nobody can buy it from you.";
const SELLING_LOSES = "Selling it would cost more in fees than it brings in. Burning it gets you more back.";

function dead(reason: string, { provisional = false } = {}): Verdict {
  return { category: { name: "dead", provisional }, reason };
}

/** The Protected token whose name or symbol this token copies, if any. (Protected mints never reach here.) */
function imitatedToken({ name, symbol }: TokenInfo): string | undefined {
  const symbolKey = normalise(symbol);
  const nameKey = normalise(name);
  const nameWords = name.split(/[^\p{L}\p{N}]+/u).map(normalise).filter(Boolean);
  const nameRuns = new Set<string>();
  for (let start = 0; start < nameWords.length; start++) {
    for (let end = start + 1; end <= nameWords.length; end++) nameRuns.add(nameWords.slice(start, end).join(""));
  }
  for (const { shownAs, terms, exactOnly } of IMITATION_TARGETS) {
    for (const term of terms.map(normalise)) {
      if (term === symbolKey || term === nameKey) return shownAs;
      if (!exactOnly && term.length >= 4 && nameRuns.has(term)) return shownAs;
    }
  }
  return undefined;
}

const LINK_PATTERN = new RegExp(
  `https?://|www\\.|\\b[a-z0-9-]+\\.(?:${LINK_DOMAINS.join("|")})\\b`,
  "i",
);
const SCAM_WORD_PATTERN = new RegExp(`\\b(?:${SCAM_WORDS.join("|")})`, "i");

function hasLink(text: string): boolean {
  return LINK_PATTERN.test(text);
}

function hasScamWord(text: string): boolean {
  return SCAM_WORD_PATTERN.test(text);
}

function normalise(text: string): string {
  return text.toUpperCase().replace(/[^\p{L}\p{N}]/gu, "");
}

function scam(reason: string): Verdict {
  return { category: { name: "scam", provisional: false }, reason };
}

const FROZEN_MESSAGE =
  "The token's creator froze this in your wallet. Nothing can remove it, but it can't harm you.";

const TOKEN_RULES_MESSAGE = "This token's rules prevent closing its account";

/** Holdings with a balance that can't be burned and closed. (An empty account only needs closing.) */
function keepOnly({ frozen, extensions }: TokenAccount): KeepOnly | undefined {
  if (frozen) return { reason: "frozen", message: FROZEN_MESSAGE };
  if (extensions.closeBlockers?.length || extensions.burnBlockers?.length) {
    return { reason: "token-rules", message: TOKEN_RULES_MESSAGE };
  }
  return undefined;
}

/** NFTs never get a card (decimals 0 with supply of at most 1, collection/edition metadata, or a lone indivisible token). */
function looksLikeNft({ decimals, amount, nft }: TokenAccount): boolean {
  if (nft.hasCollectionOrEditionMetadata) return true;
  if (decimals !== 0) return false;
  return nft.supply === undefined ? amount === 1n : nft.supply <= 1n;
}

function formatUnits(amount: bigint, decimals: number): string {
  const digits = amount.toString().padStart(decimals + 1, "0");
  const whole = digits.slice(0, digits.length - decimals);
  const fraction = digits.slice(digits.length - decimals).replace(/0+$/, "");
  return fraction ? `${whole}.${fraction}` : whole;
}

// ---------------------------------------------------------------------------
// Stage 2: swipe / undo / change-how events -> the Queue and running totals

/**
 * Events on the Queue. Cards are named by their token account, since one mint can have several.
 * Nothing here touches the chain: the Queue is only settled into transactions at review.
 */
export type QueueEvent =
  | { type: "remove"; account: Address }
  | { type: "keep"; account: Address }
  | { type: "undo" }
  | { type: "change-how"; account: Address; action: RemoveAction | "keep" }
  /** Swiping the Junk pile left: Burn & reclaim for every holding in it. */
  | { type: "remove-junk-pile" }
  /** Swiping the Junk pile right, or "Review one by one": its holdings become individual cards. */
  | { type: "split-junk-pile" };

/** One swipe (or change-how edit), in the order the user made them. */
export type Swipe = CardSwipe | JunkPileSwipe;

export interface CardSwipe {
  account: Address;
  intent: "remove" | "keep";
  /** Set by a change-how edit: how the Remove is carried out, overriding the card's default. */
  how?: RemoveAction;
}

export interface JunkPileSwipe {
  junkPile: "remove" | "split";
}

export interface QueueState {
  /** The deck's cards, by token account, in the order they are shown. */
  readonly deck: readonly Address[];
  /** Cards whose only Action is Keep (Frozen holdings, blocking token rules). */
  readonly keepOnly: readonly Address[];
  /** Cards that can never be sold: Scam holdings, and holdings whose token rules block transfers. */
  readonly sellBlocked: readonly Address[];
  /** The Junk pile's token accounts; empty when there is no pile. */
  readonly junkPile: readonly Address[];
  /** Every swipe so far, oldest first; undo takes back the newest. */
  readonly swipes: readonly Swipe[];
}

export function startQueue(view: CleanupView): QueueState {
  return {
    deck: view.cards.map((card) => card.account),
    keepOnly: view.cards.filter((card) => card.keepOnly).map((card) => card.account),
    sellBlocked: view.cards.filter(canNeverSell).map((card) => card.account),
    junkPile: view.junkPile?.accounts ?? [],
    swipes: [],
  };
}

export function applyQueueEvent(state: QueueState, event: QueueEvent): QueueState {
  const pile = junkPileState(state);
  const add = (swipe: Swipe) => ({ ...state, swipes: [...state.swipes, swipe] });
  switch (event.type) {
    case "remove":
    case "keep": {
      const decidable = isOnDeck(state, event.account) && !decisions(state).has(event.account);
      if (!decidable || (event.type === "remove" && state.keepOnly.includes(event.account))) return state;
      return add({ account: event.account, intent: event.type });
    }
    case "undo":
      return { ...state, swipes: state.swipes.slice(0, -1) };
    case "remove-junk-pile":
      return pile === "pending" ? add({ junkPile: "remove" }) : state;
    case "split-junk-pile":
      return pile === "pending" ? add({ junkPile: "split" }) : state;
    case "change-how": {
      // Decides the card if it isn't yet, or replaces its decision (from the review screen);
      // undo takes the edit back like any swipe.
      const { account, action } = event;
      if (!isOnDeck(state, account)) return state;
      if (action === "keep") return add({ account, intent: "keep" });
      if (state.keepOnly.includes(account)) return state;
      if (action === "sell" && state.sellBlocked.includes(account)) return state;
      return add({ account, intent: "remove", how: action });
    }
  }
}

/** Why a holding is never sold, in plain language. */
export interface NeverSold {
  message: string;
  /** True for Scam holdings: Dustwipe refuses for the user's safety (the screens warn). */
  forSafety: boolean;
}

/**
 * Scam holdings are never sold; nor are holdings whose token rules block transfers. The one
 * place that decides it: the Queue, the change-how sheet, the cards and the transactions ask here.
 */
export function whyNeverSold(card: Pick<Card, "category" | "extensions">): NeverSold | undefined {
  if (card.category?.name === "scam") return { message: "Selling disabled for your safety.", forSafety: true };
  if (card.extensions.transferHook || card.extensions.nonTransferable) {
    return { message: "This token's rules stop anyone from selling it, so it can only be burned.", forSafety: false };
  }
  return undefined;
}

function canNeverSell(card: Card): boolean {
  return whyNeverSold(card) !== undefined;
}

/** Whether a card can be swiped on its own: it is in the deck and not hidden in a pending Junk pile. */
function isOnDeck(state: QueueState, account: Address): boolean {
  if (!state.deck.includes(account)) return false;
  return junkPileState(state) !== "pending" || !state.junkPile.includes(account);
}

function junkPileState(state: QueueState): "none" | "pending" | JunkPileSwipe["junkPile"] {
  if (state.junkPile.length === 0) return "none";
  const swipe = state.swipes.find((s): s is JunkPileSwipe => "junkPile" in s);
  return swipe?.junkPile ?? "pending";
}

/** Each decided card's current decision, in the order the cards were first decided. */
function decisions(state: QueueState): Map<Address, CardSwipe> {
  const decided = new Map<Address, CardSwipe>();
  for (const swipe of state.swipes) {
    if (!("junkPile" in swipe)) decided.set(swipe.account, swipe);
    else if (swipe.junkPile === "remove") {
      for (const account of state.junkPile) decided.set(account, { account, intent: "remove", how: "burn-and-reclaim" });
    }
  }
  return decided;
}

/**
 * What a Remove does to a card, and the SOL it brings back (rent included). A Remove on a card
 * still waiting for its quote is "undecided": it is settled to Sell or Burn & reclaim once the
 * quote arrives, and until then counts only what burning would surely bring back.
 */
export interface RemoveOutcome {
  action: RemoveAction | "undecided";
  backLamports: bigint;
}

/**
 * How a Remove on this card is carried out: Scam, Dead and Dust holdings are burned and their
 * account closed; others go whichever way the quote says returns more. `how` is the user's
 * change-how choice; Sell is only honoured when there is a quote, and never for Scam.
 */
export function removeOutcome(card: Card, how?: RemoveAction): RemoveOutcome {
  const burnBack = card.rentLamports - burnFeeLamports();
  if (canNeverSell(card) || how === "burn-and-reclaim") {
    return { action: "burn-and-reclaim", backLamports: burnBack };
  }
  if (card.category?.provisional) return { action: "undecided", backLamports: burnBack };
  if (card.sale?.quote && (how === "sell" || card.sale.recommended === "sell")) {
    return { action: "sell", backLamports: card.sale.sellTotalLamports };
  }
  return { action: "burn-and-reclaim", backLamports: burnBack };
}

/** One choice in a card's change-how sheet. */
export type RemoveOption =
  | { action: RemoveAction; backLamports: bigint; recommended: boolean }
  /** Sell, while the quote that gives its total is still on its way. */
  | { action: "sell"; pending: true; recommended: false };

/**
 * The honest comparison behind the change-how sheet: Sell and Burn & reclaim with what each
 * brings back, rent included, the better one recommended. Sell is left out for Scam holdings,
 * holdings whose rules block transfers, and holdings nobody would buy; Keep-only cards get none.
 */
export function removeOptions(card: Card): RemoveOption[] {
  if (card.keepOnly) return [];
  const burnBack = card.rentLamports - burnFeeLamports();
  const sellBlocked = canNeverSell(card);
  if (!sellBlocked && card.category?.provisional) {
    return [
      { action: "sell", pending: true, recommended: false },
      { action: "burn-and-reclaim", backLamports: burnBack, recommended: false },
    ];
  }
  if (sellBlocked || !card.sale?.quote) {
    return [{ action: "burn-and-reclaim", backLamports: burnBack, recommended: true }];
  }
  const sellBest = card.sale.recommended === "sell";
  return [
    { action: "sell", backLamports: card.sale.sellTotalLamports, recommended: sellBest },
    { action: "burn-and-reclaim", backLamports: card.sale.burnTotalLamports, recommended: !sellBest },
  ];
}

export interface QueuedCard {
  account: Address;
  /** The card as it is now (it may have changed since the swipe, when its quote arrived). */
  card: Card;
  action: "keep" | RemoveOutcome["action"];
  /** SOL this card brings back, rent included; 0 for Keep. */
  backLamports: bigint;
}

export interface QueueSummary {
  /** "X of N": cards decided so far, out of all cards in the deck (a removed Junk pile counts each holding). */
  decided: number;
  total: number;
  /** "Back so far", in lamports, rent included. */
  backSoFarLamports: bigint;
  /** True while the Junk pile is waiting to be swiped; it is then in front of `onScreen`. */
  junkPileOnScreen: boolean;
  /** The token account of the next individual card; undefined once every card is decided. */
  onScreen?: Address;
  /** Every decision so far, in the order the cards were decided. */
  queue: QueuedCard[];
}

/**
 * The Queue's running totals, judged against the latest version of each card (so a Remove
 * swiped before its quote arrived counts for what the quote says once it does).
 */
export function summariseQueue(state: QueueState, cards: readonly Card[]): QueueSummary {
  const byAccount = new Map(cards.map((card) => [card.account, card]));
  const decided = decisions(state);
  const queue: QueuedCard[] = [];
  for (const { account, intent, how } of decided.values()) {
    const card = byAccount.get(account);
    if (!card) continue;
    if (intent === "keep") {
      queue.push({ account, card, action: "keep", backLamports: 0n });
    } else {
      const { action, backLamports } = removeOutcome(card, how);
      queue.push({ account, card, action, backLamports });
    }
  }
  return {
    decided: decided.size,
    total: state.deck.length,
    backSoFarLamports: queue.reduce((sum, item) => sum + item.backLamports, 0n),
    junkPileOnScreen: junkPileState(state) === "pending",
    onScreen: state.deck.find((account) => isOnDeck(state, account) && !decided.has(account)),
    queue,
  };
}

// ---------------------------------------------------------------------------
// The review screen: the whole plan, what it gets back, and the transactions to approve

/** One queued holding on the review screen. */
export interface ReviewCard {
  account: Address;
  /** The card as it is now. */
  card: Card;
  /** What this holding brings back before network fees: the sale's output plus Rent, or Rent alone. */
  backLamports: bigint;
}

export interface ReviewRow {
  items: ReviewCard[];
  /** The row's total before network fees, in lamports. */
  backLamports: bigint;
}

export interface Review {
  /** "Sell N". */
  sell: ReviewRow;
  /** "Burn & reclaim N". */
  burnAndReclaim: ReviewRow;
  /** "Close N empty accounts", with their actual Rent. */
  close: { accounts: EmptyAccount[]; backLamports: bigint };
  /** "Keep N": kept or never swiped cards, plus the Protected tokens (counted, never shown). */
  keep: { cards: Card[]; count: number };
  /** "Can't remove N": Frozen holdings and holdings whose token rules block removing them. */
  cantRemove: { cards: Card[]; count: number };
  /** Removes still waiting for the quote that settles them to Sell or Burn & reclaim. */
  unsettled: ReviewCard[];
}

/**
 * The Queue as the review screen shows it: one row per Action, judged against the latest
 * version of each card. Every row counts what it gets back before network fees, at each
 * account's actual Rent; the fees come from the transaction plan (see `reviewTotals`).
 */
export function reviewQueue(state: QueueState, view: CleanupView, cards: readonly Card[]): Review {
  const decided = decisions(state);
  const sell: ReviewCard[] = [];
  const burnAndReclaim: ReviewCard[] = [];
  const unsettled: ReviewCard[] = [];
  const keep: Card[] = [];
  const cantRemove: Card[] = [];
  const byAccount = new Map(cards.map((card) => [card.account, card]));
  for (const { account, intent, how } of decided.values()) {
    const card = byAccount.get(account);
    if (!card || card.keepOnly || intent === "keep") continue;
    const { action } = removeOutcome(card, how);
    if (action === "sell") sell.push({ account, card, backLamports: card.sale!.quote!.outLamports + card.rentLamports });
    else if (action === "burn-and-reclaim") burnAndReclaim.push({ account, card, backLamports: card.rentLamports });
    else unsettled.push({ account, card, backLamports: card.rentLamports });
  }
  for (const card of cards) {
    if (card.keepOnly) cantRemove.push(card);
    else if (decided.get(card.account)?.intent !== "remove") keep.push(card);
  }
  const total = (items: { backLamports: bigint }[]) => items.reduce((sum, item) => sum + item.backLamports, 0n);
  return {
    sell: { items: sell, backLamports: total(sell) },
    burnAndReclaim: { items: burnAndReclaim, backLamports: total(burnAndReclaim) },
    close: {
      accounts: view.emptyAccounts,
      backLamports: view.emptyAccounts.reduce((sum, { rentLamports }) => sum + rentLamports, 0n),
    },
    keep: { cards: keep, count: keep.length + view.protectedTokens.length },
    cantRemove: { cards: cantRemove, count: cantRemove.length },
    unsettled,
  };
}

export interface SettleRemovesInput {
  owner: Address;
  state: QueueState;
  cards: readonly Card[];
  quoter: SwapQuoter;
  solUsd: number;
}

/**
 * Settles every Remove swiped before its quote arrived: fetches the quote for each and returns
 * the cards with those confirmed, so the review shows them as Sell or Burn & reclaim. Only those
 * Removes are quoted. A quote that can't be fetched leaves its card waiting (in `failed`).
 */
export async function settleRemoves({
  owner,
  state,
  cards,
  quoter,
  solUsd,
}: SettleRemovesInput): Promise<{ cards: Card[]; failed: Address[] }> {
  const decided = decisions(state);
  const waiting = (card: Card) => {
    const decision = decided.get(card.account);
    return decision?.intent === "remove" && removeOutcome(card, decision.how).action === "undecided";
  };
  const failed: Address[] = [];
  const settled = await Promise.all(
    cards.map(async (card) => {
      if (!waiting(card)) return card;
      try {
        return await confirmCard({ owner, card, quoter, solUsd });
      } catch {
        failed.push(card.account);
        return card;
      }
    }),
  );
  return { cards: settled, failed: cards.filter((card) => failed.includes(card.account)).map((card) => card.account) };
}

export interface ReviewTotals {
  /** "Network fees": what the plan's transactions are expected to cost, priority fees included. */
  networkFeesLamports: bigint;
  /** "You get back": every row's total less the network fees. */
  youGetBackLamports: bigint;
  youGetBackUsd: number;
  /** N in "Approve in wallet · N transactions". */
  transactions: number;
  /** False while a Remove still waits for its quote, or when there is nothing to approve. */
  canApprove: boolean;
}

/** The review screen's totals, with the network fees taken from the transaction plan. */
export function reviewTotals(review: Review, plan: TransactionPlan, solUsd: number): ReviewTotals {
  const networkFeesLamports = plan.transactions.reduce((sum, tx) => sum + tx.feeLamports, 0n);
  const backLamports = review.sell.backLamports + review.burnAndReclaim.backLamports + review.close.backLamports;
  const youGetBackLamports = backLamports - networkFeesLamports;
  return {
    networkFeesLamports,
    youGetBackLamports,
    youGetBackUsd: lamportsToUsd(youGetBackLamports, solUsd),
    transactions: plan.transactions.length,
    canApprove: review.unsettled.length === 0 && plan.transactions.length > 0,
  };
}

// ---------------------------------------------------------------------------
// Stage 3: the reviewed Queue -> unsigned, packed, labelled transactions (./transactions)

export * from "./transactions";
export * from "./approve";
export * from "./problems";
export * from "./money";
