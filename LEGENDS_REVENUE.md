# LEGENDS creator revenue sharing

| Gift sent to | Recipient | Host | LEGENDS |
|---|---|---|---|
| The host's own box | 80% (the host) | – | 20% |
| A guest's box | 80% (the guest) | 20% | 0% |
| A post or Legend File (not a live) | 90% (the creator) | – | 10% (unchanged from before) |

The rules are in one place, `legends/shared/revenue.js`. The Worker calculates with them; the app only
explains them. The box is decided by who the gift was sent to, read from the live inside the gift's own
transaction. Battles, winning, layouts and who is on screen never change it.

* **Guest battles, Host vs Guests, co-hosted lives:** the live's host is the host, everyone else on stage is a guest box.
* **Host vs Host:** each host is the host of their own live, so a gift to either is 80 / 20 with LEGENDS.

## What the percentages apply to

The gift's full price in Shadow Coins. No processing fee or tax is taken out of a gift. A refund or
chargeback takes back every share of that gift, exactly as it was recorded. Anything PayPal or the
external payment Worker deducts when coins are bought or cashed out happens outside this split.

Everything is shown in Shadow Coins, never as money.

## Exact amounts

Shares are whole numbers of hundredths of a coin (price × percentage), so nothing is rounded and the
shares always add up to the price. `availableCoins`, `pendingCoins` and `lifetimeCoins` stay whole coins,
because the cash-out service reads them; the fraction is kept in `coinCarry` and added to the next gift.

## Records (written by the Worker only)

| Path | What it is |
|---|---|
| `giftTransactions/{txId}` | The gift: sender, recipient, live, box (`box`, `recipientBoxId`), host, value, each share (`split`), time, status. Never changed afterwards. |
| `giftReversals/{txId}` | Its refund or chargeback. The id is the gift's, so there can only be one. |
| `creatorEarnings/{uid}` | The balance, plus exact totals in `revenue.*`. |
| `creatorEarnings/{uid}/ledger/{id}` | One line per share earned or reversed. |
| `liveRevenue/{liveKey}`, `…/guests/{uid}` | One live's totals, and each guest's own record in it. |

The new collections have no block in `firestore-wave.rules`, so no app user can read or write them:
the dashboards ask the Worker. **No rules or index change is needed.**

## Safety

* **One transaction:** the sender's wallet, every share and every record change together or not at all.
* **No double payment:** a gift's id is made from the sender and the app's `clientTxId`. The app repeats
  a lost or "busy" request with the same id, so it is paid once.
* **Nothing from the app is trusted** except which gift, to whom, and where. Prices, percentages, box and host are read on the server.
* **A live that ends, or a guest who leaves, before the gift is saved:** the gift is refused and costs nothing.
* **TEST gifts** move no coins and never enter any of this.

## Where to find it

* **Legends:** Insights → Earnings (also Settings → Creator earnings).
* **Before earning:** on Go Live, on a stage invitation, and in the gift panel.
* **Viewers:** with guests on stage, the gift panel asks whose box the gift is for.
* **Administrators:** Control Center → Creator revenue (`wallets.view`). Reversing needs `wallets.correct`,
  a reason and a typed confirmation. Above 5,000 coins only the owner can, and nobody but the owner can
  reverse a gift they sent, received or hosted.

## Refund or chargeback

* **Refund:** the sender gets the coins back.
* **Chargeback:** the payment behind the coins was taken back, so the sender gets nothing back.

Either way the recipient, host and LEGENDS shares are taken back. A creator who already cashed out can go
below zero; later earnings fill it up again. Gifts from before revenue sharing are reversed with the
90 / 10 they were paid with.

An administrator starts every reversal. PayPal disputes arrive at the external payment Worker, which is
not in this repository, so they do not reverse gifts by themselves.

## Going live with it

Redeploy the Worker **before or together with** the site. Until then gifts keep the old 90 / 10 and the
Earnings page says it isn't available. Earlier gifts and balances are not recalculated.

## Tests

`legends/tests/api-revenue.cjs` (rules, records, battles, reconnects, duplicates, refunds, totals) and
`legends/tests/e2e-revenue.cjs` (the screens).
