# Contracts

`UnknownsGTDPass` is documented in the repository README, including the ApeChain deploy script.

Do not broadcast that script from here. `owner()` must be `0x3c10ff39F8E372c03e8Ed03b241655c1BB0ad2bA`.

`dailyPlayCap` of 0 means unlimited paid plays at 3.33 APE. `recordFreePlay` marks one lifetime play on an Alien token id after `ownerOf` on `0xF32Af230cB32dB30E81dcc8fc88B88DBE989cae6`. Set `alienSnapshotBlock` to the block the backend reads before it submits that call. A used token id stays used after transfer.

```bash
forge test --gas-report -vv
```

## v2 (Nov 10 2026, local only, NOT deployed)

`UnknownsGTDPass` v2 is a soulbound pass ledger, not an ERC-721: no Transfer events, no tokenURI, no approvals, and no transfer path (`transferFrom`/`approve`/`setApprovalForAll` always revert). Every issue path (`mintPass`, `batchMint`, `claimPass`) goes through `_issue`, which enforces a private lifetime limit on passes received per wallet. Burning (`consume` by the Unknowns mint contract, or owner `burn`) never lowers the received count. Constructor is now `(owner, treasury, minter)`.

The Unknowns side lives in `alienonape/unknowns_onchain_2026-10-29/contracts_levelslot/src/TheUnknowns.sol`: `setPassMode(Off|OnChain|OffChain)`, `passMint(q)` (burns q passes here, free) and `voucherMint(q, nonce, deadline, sig)` (EIP-712 voucher from the server, single-use nonce, free).
