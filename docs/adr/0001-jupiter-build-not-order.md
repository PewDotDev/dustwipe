# Sells use Jupiter Swap V2 `/build`, not `/order` + `/execute`

Jupiter's recommended path is `/order` + `/execute`, where Jupiter assembles and sends the swap. We use `/build` instead and assemble each sell transaction ourselves, because we need to add the closeAccount instruction to the same transaction, simulate every transaction before the user signs, and have the user approve all transactions (sells, burns, closes) in one `signAllTransactions` prompt sent through our own RPC. The cost is that we set the compute unit limit ourselves by simulating.
