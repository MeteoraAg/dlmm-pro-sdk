import {
  generateKeyPairSigner,
  lamports,
  type Address,
  type KeyPairSigner,
} from "@solana/kit";
import { beforeAll, describe, it } from "vitest";
import {
  DlmmProClient,
  liquidityBitmap,
  NATIVE_MINT,
  wrapSOLInstruction,
} from "../src";
import { U64_MAX } from "../src/math";
import {
  associatedTokenAddress,
  createAndFundWallet,
  createFundedMarket,
  createNativeMint,
  createSvmRpc,
  DEFAULT_TICK_RANGES,
  getOrCreateAssociatedTokenAccount,
  initializeStaticPool,
  initializeSVM,
  lpAccounts,
  seedPoolLiquidity,
  sendTransaction,
  type Market,
} from "./helpers";

const SWAP_AMOUNT = 100_000_000n;

describe("native SOL as token Y", () => {
  const svm = initializeSVM();
  const client = new DlmmProClient(createSvmRpc(svm));

  let market: Market;
  let pool: Address;
  let nftMint: Address;

  beforeAll(async () => {
    createNativeMint(svm);
    market = await createFundedMarket({ svm });
    market = {
      ...market,
      tokenYMint: NATIVE_MINT,
      lpTokenY: await associatedTokenAddress(
        NATIVE_MINT,
        market.lpOwner.address,
      ),
    };
    pool = await initializeStaticPool(svm, client, market);
    ({ nftMint } = await seedPoolLiquidity(svm, client, market, pool));
  });

  async function swapSol(user: KeyPairSigner): Promise<void> {
    const { tickArrays } = await client.pool.quoteExactIn({
      pool,
      inputAmount: SWAP_AMOUNT,
      swapForY: false,
    });
    const { instructions } = await client.pool.swap({
      pool,
      tokenXMint: market.tokenXMint,
      tokenYMint: NATIVE_MINT,
      user,
      swapForY: false,
      parameters: { inputAmount: SWAP_AMOUNT, minimumOutputAmount: 1n },
      tickArrays,
    });
    await sendTransaction(svm, instructions, market.payer);
  }

  it("creates token accounts at addresses that only hold lamports", async () => {
    const user = await createAndFundWallet(svm);
    for (const mint of [market.tokenXMint, NATIVE_MINT]) {
      svm.airdrop(
        await associatedTokenAddress(mint, user.address),
        lamports(1_000_000n),
      );
    }
    await swapSol(user);
  });

  it.each([SWAP_AMOUNT / 2n, SWAP_AMOUNT * 2n])(
    "wraps only what a swap still needs with %s lamports already wrapped",
    async (wrapped) => {
      const user = await generateKeyPairSigner();
      // Covers half of the input and the rent of the token X account.
      svm.airdrop(user.address, lamports((SWAP_AMOUNT * 3n) / 4n));
      const wrappedSol = await getOrCreateAssociatedTokenAccount(
        svm,
        market.payer,
        NATIVE_MINT,
        user.address,
      );
      await sendTransaction(
        svm,
        wrapSOLInstruction(market.payer, wrappedSol, wrapped),
        market.payer,
      );
      await swapSol(user);
    },
  );

  it("claims twice in one transaction for a wallet with wrapped SOL", async () => {
    await getOrCreateAssociatedTokenAccount(
      svm,
      market.payer,
      NATIVE_MINT,
      market.lpOwner.address,
    );
    const { instructions } = await client.position.claimFee({
      ...lpAccounts(market, pool, nftMint),
      bitmap: liquidityBitmap([0]),
      tickRanges: DEFAULT_TICK_RANGES,
    });
    await sendTransaction(
      svm,
      [...instructions, ...instructions],
      market.lpOwner,
    );
  });

  it("wraps only what a limit order places when maxAmount is higher", async () => {
    const { instructions } = await client.limitOrder.openLimitOrder({
      pool,
      nftMint: await generateKeyPairSigner(),
      owner: market.lpOwner,
      payer: market.payer,
      tokenMint: NATIVE_MINT,
      parameters: {
        isAskSide: false,
        relativeTick: null,
        maxAmount: U64_MAX,
        ticks: [-7, -5].map((id) => ({ id, amount: SWAP_AMOUNT })),
      },
    });
    await sendTransaction(svm, instructions, market.payer);
  });
});
