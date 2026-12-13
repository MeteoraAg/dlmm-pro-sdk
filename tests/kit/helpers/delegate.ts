import type { Address, KeyPairSigner } from "@solana/kit";
import {
  getApproveInstruction,
  TOKEN_2022_PROGRAM_ADDRESS,
} from "@solana-program/token-2022";
import type { LiteSVM } from "litesvm";
import { sendTransaction } from "./svm";

/** The program only honours a delegate whose `delegated_amount` is zero. */
export async function approveNftDelegate(
  svm: LiteSVM,
  args: { nftAccount: Address; owner: KeyPairSigner; delegate: Address },
): Promise<void> {
  await sendTransaction(
    svm,
    [
      getApproveInstruction(
        {
          source: args.nftAccount,
          delegate: args.delegate,
          owner: args.owner,
          amount: 0n,
        },
        { programAddress: TOKEN_2022_PROGRAM_ADDRESS },
      ),
    ],
    args.owner,
  );
}
