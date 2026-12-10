# Dustwipe

Dustwipe helps someone clean the tokens out of their Solana wallet: it explains each token in plain language and decides how to remove it.

## Tokens and categories

**Holding**:
One token account in the user's wallet with a non-zero balance of a fungible token.
_Avoid_: Asset, position, coin

**Empty account**:
A token account in the user's wallet with a zero balance. It never gets a card; it is only closed.
_Avoid_: Zero account, dust account

**Protected token**:
A token on Dustwipe's fixed allowlist (SOL, wrapped SOL, major stablecoins, major liquid staking tokens). It never gets a card and is always kept.
_Avoid_: Blue chip, safe token

**Frozen holding**:
A holding whose token account the token's creator has frozen. Nothing can remove it, so its only action is Keep.
_Avoid_: Locked, stuck

**Category**:
Dustwipe's verdict on a holding, which sets its default action. Exactly one of Scam, Dead, Worth keeping, Sellable or Dust, decided in that order.
_Avoid_: Classification, status, type

**Scam**:
A holding that GeckoTerminal security data or Dustwipe's own signals mark as hostile. It can only be burned.
_Avoid_: Spam, fake, honeypot (a honeypot is one kind of Scam)

**Dead**:
A holding nobody can realistically buy from the user: no pool, too little liquidity, or no recent trades.
_Avoid_: Rugged, abandoned

**Worth keeping**:
A holding whose real sale value is above the keep threshold. It gets a card that defaults to Keep.
_Avoid_: Protected (that is a different concept), valuable

**Sellable**:
A holding that would return more SOL by selling than by burning.
_Avoid_: Live (that is only the badge text), liquid

**Dust**:
A holding with a price, but selling it would cost more in fees than it returns.
_Avoid_: Small balance, crumbs

**Provisional category**:
The category shown from market data alone, before a swap quote has confirmed it. The quote can turn it into a different final category.
_Avoid_: Guess, estimate

**Real sale value**:
What a holding would actually return if sold now, according to a swap quote. It is not the market price times the balance.
_Avoid_: Value, worth, USD value

**Rent**:
The SOL locked in a token account, returned to the user when the account is closed. It is the account's actual balance, not a fixed amount.
_Avoid_: Deposit, fee

## Actions

**Action**:
What happens to a holding at the end: Sell, Burn & reclaim, Close or Keep.
_Avoid_: Operation, choice

**Sell**:
Swap the whole holding for SOL, then close its account.
_Avoid_: Swap, liquidate, sweep

**Burn & reclaim**:
Destroy the whole holding, then close its account to get the rent back.
_Avoid_: Burn (alone), incinerate, delete

**Close**:
Close an empty account to get its rent back.
_Avoid_: Reclaim (alone), clean

**Keep**:
Leave the holding untouched.
_Avoid_: Skip, ignore

**Remove**:
The user's swipe-left intent. It becomes Sell or Burn & reclaim depending on the category.
_Avoid_: Delete, discard

## The flow

**Card**:
One holding presented for a decision, with its category badge, reason line and default action.
_Avoid_: Tile, item

**Reason line**:
The one plain-language sentence on a card explaining its category, built from market data.
_Avoid_: Description, explanation, summary

**Junk pile**:
The single card shown first that groups every Scam and every zero-value Dead holding, so they can be removed in one gesture.
_Avoid_: Grouped card, bulk card, batch

**Queue**:
The list of actions built up by swiping. Nothing touches the chain until the user approves the queue on the review screen.
_Avoid_: Cart, basket, plan
