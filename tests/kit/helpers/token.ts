import {
  generateKeyPairSigner,
  lamports,
  type Address,
  type Instruction,
  type KeyPairSigner,
} from "@solana/kit";
import { getCreateAccountInstruction } from "@solana-program/system";
import {
  extension,
  findAssociatedTokenPda,
  getCreateAssociatedTokenInstruction,
  getInitializeMint2Instruction,
  getInitializeMintCloseAuthorityInstruction,
  getInitializeTransferFeeConfigInstruction,
  getInitializeTransferHookInstruction,
  getMintEncoder,
  getMintSize,
  getMintToInstruction,
  getTokenDecoder,
  TOKEN_2022_PROGRAM_ADDRESS,
  TOKEN_PROGRAM_ADDRESS,
} from "@solana-program/token-2022";
import type { LiteSVM } from "litesvm";
import { NATIVE_MINT } from "../../../src/kit";
import { MINT_AMOUNT, TOKEN_DECIMALS } from "./constants";
import { sendTransaction } from "./svm";

export async function createToken(
  svm: LiteSVM,
  payer: KeyPairSigner,
  decimals = TOKEN_DECIMALS,
  tokenProgram: Address = TOKEN_PROGRAM_ADDRESS,
): Promise<Address> {
  const mint = await generateKeyPairSigner();
  const space = getMintSize();
  await sendTransaction(
    svm,
    [
      getCreateAccountInstruction({
        payer,
        newAccount: mint,
        lamports: svm.minimumBalanceForRentExemption(BigInt(space)),
        space,
        programAddress: tokenProgram,
      }),
      getInitializeMint2Instruction(
        {
          mint: mint.address,
          decimals,
          mintAuthority: payer.address,
          freezeAuthority: null,
        },
        { programAddress: tokenProgram },
      ),
    ],
    payer,
  );
  return mint.address;
}

export async function createToken2022WithFreeze(
  svm: LiteSVM,
  payer: KeyPairSigner,
  decimals = TOKEN_DECIMALS,
): Promise<Address> {
  const mint = await generateKeyPairSigner();
  const space = getMintSize();
  await sendTransaction(
    svm,
    [
      getCreateAccountInstruction({
        payer,
        newAccount: mint,
        lamports: svm.minimumBalanceForRentExemption(BigInt(space)),
        space,
        programAddress: TOKEN_2022_PROGRAM_ADDRESS,
      }),
      getInitializeMint2Instruction({
        mint: mint.address,
        decimals,
        mintAuthority: payer.address,
        freezeAuthority: payer.address,
      }),
    ],
    payer,
  );
  return mint.address;
}

export type Token2022MintExtension =
  | {
      type: "TransferFeeConfig";
      transferFeeBasisPoints: number;
      maximumFee: bigint;
    }
  | { type: "MintCloseAuthority" }
  | { type: "TransferHook"; programAddress: Address };

function initializeExtension(
  mint: Address,
  authority: Address,
  mintExtension: Token2022MintExtension,
): Instruction {
  switch (mintExtension.type) {
    case "TransferFeeConfig":
      return getInitializeTransferFeeConfigInstruction({
        mint,
        transferFeeConfigAuthority: authority,
        withdrawWithheldAuthority: authority,
        transferFeeBasisPoints: mintExtension.transferFeeBasisPoints,
        maximumFee: mintExtension.maximumFee,
      });
    case "MintCloseAuthority":
      return getInitializeMintCloseAuthorityInstruction({
        mint,
        closeAuthority: authority,
      });
    case "TransferHook":
      return getInitializeTransferHookInstruction({
        mint,
        authority,
        programId: mintExtension.programAddress,
      });
  }
}

function toExtension(
  authority: Address,
  mintExtension: Token2022MintExtension,
) {
  switch (mintExtension.type) {
    case "TransferFeeConfig": {
      const fee = {
        epoch: 0n,
        maximumFee: mintExtension.maximumFee,
        transferFeeBasisPoints: mintExtension.transferFeeBasisPoints,
      };
      return extension("TransferFeeConfig", {
        transferFeeConfigAuthority: authority,
        withdrawWithheldAuthority: authority,
        withheldAmount: 0n,
        olderTransferFee: fee,
        newerTransferFee: fee,
      });
    }
    case "MintCloseAuthority":
      return extension("MintCloseAuthority", { closeAuthority: authority });
    case "TransferHook":
      return extension("TransferHook", {
        authority,
        programId: mintExtension.programAddress,
      });
  }
}

/** A Token-2022 mint with `payer` as the mint authority and every extension authority. */
export async function createToken2022Mint(
  svm: LiteSVM,
  payer: KeyPairSigner,
  extensions: Token2022MintExtension[],
): Promise<Address> {
  const mint = await generateKeyPairSigner();
  const space = getMintSize(
    extensions.map((item) => toExtension(payer.address, item)),
  );
  await sendTransaction(
    svm,
    [
      getCreateAccountInstruction({
        payer,
        newAccount: mint,
        lamports: svm.minimumBalanceForRentExemption(BigInt(space)),
        space,
        programAddress: TOKEN_2022_PROGRAM_ADDRESS,
      }),
      ...extensions.map((item) =>
        initializeExtension(mint.address, payer.address, item),
      ),
      getInitializeMint2Instruction({
        mint: mint.address,
        decimals: TOKEN_DECIMALS,
        mintAuthority: payer.address,
        freezeAuthority: null,
      }),
    ],
    payer,
  );
  return mint.address;
}

/** Puts the native mint in place; LiteSVM does not ship it. */
export function createNativeMint(svm: LiteSVM): void {
  const data = new Uint8Array(
    getMintEncoder().encode({
      mintAuthority: null,
      supply: 0n,
      decimals: 9,
      isInitialized: true,
      freezeAuthority: null,
      extensions: null,
    }),
  );
  svm.setAccount({
    address: NATIVE_MINT,
    lamports: lamports(svm.minimumBalanceForRentExemption(BigInt(data.length))),
    data,
    programAddress: TOKEN_PROGRAM_ADDRESS,
    executable: false,
    space: BigInt(data.length),
  });
}

export async function associatedTokenAddress(
  mint: Address,
  owner: Address,
  tokenProgram: Address = TOKEN_PROGRAM_ADDRESS,
): Promise<Address> {
  const [ata] = await findAssociatedTokenPda({ mint, owner, tokenProgram });
  return ata;
}

export async function getOrCreateAssociatedTokenAccount(
  svm: LiteSVM,
  payer: KeyPairSigner,
  mint: Address,
  owner: Address,
  tokenProgram: Address = TOKEN_PROGRAM_ADDRESS,
): Promise<Address> {
  const ata = await associatedTokenAddress(mint, owner, tokenProgram);
  if (svm.getAccount(ata).exists) {
    return ata;
  }

  await sendTransaction(
    svm,
    [
      getCreateAssociatedTokenInstruction({
        payer,
        ata,
        owner,
        mint,
        tokenProgram,
      }),
    ],
    payer,
  );
  return ata;
}

export async function mintSplTokenTo(
  svm: LiteSVM,
  payer: KeyPairSigner,
  mint: Address,
  recipient: Address,
  tokenProgram: Address = TOKEN_PROGRAM_ADDRESS,
  amount: bigint = MINT_AMOUNT,
): Promise<Address> {
  const ata = await getOrCreateAssociatedTokenAccount(
    svm,
    payer,
    mint,
    recipient,
    tokenProgram,
  );
  await sendTransaction(
    svm,
    [
      getMintToInstruction(
        { mint, token: ata, mintAuthority: payer, amount },
        { programAddress: tokenProgram },
      ),
    ],
    payer,
  );
  return ata;
}

export function getTokenAmount(svm: LiteSVM, ata: Address): bigint {
  const info = svm.getAccount(ata);
  if (!info.exists || info.data.length === 0) {
    return 0n;
  }
  return getTokenDecoder().decode(info.data).amount;
}
