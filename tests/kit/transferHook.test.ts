import { generateKeyPairSigner, lamports } from "@solana/kit";
import {
  findExtraAccountMetaListPda,
  getExtraAccountMetasEncoder,
} from "@solana-program/token-2022";
import { describe, expect, it } from "vitest";
import { getExtraAccountMetasForTransferHook } from "../../src/kit";
import {
  createAndFundWallet,
  createSvmRpc,
  createToken,
  createToken2022Mint,
  initializeSVM,
} from "./helpers";

describe("transfer hook metas", () => {
  it("returns no metas for a mint without a hook", async () => {
    const svm = initializeSVM();
    const rpc = createSvmRpc(svm);
    const payer = await createAndFundWallet(svm);
    const metas = await getExtraAccountMetasForTransferHook(rpc, {
      mint: await createToken(svm, payer),
      source: payer.address,
      destination: payer.address,
      authority: payer.address,
    });
    expect(metas).toEqual([]);
  });

  it("resolves a hook mint's extra account metas", async () => {
    const svm = initializeSVM();
    const rpc = createSvmRpc(svm);
    const payer = await createAndFundWallet(svm);
    const hookProgram = (await generateKeyPairSigner()).address;
    const mint = await createToken2022Mint(svm, payer, [
      { type: "TransferHook", programAddress: hookProgram },
    ]);
    const extraAccount = (await generateKeyPairSigner()).address;
    const [validation] = await findExtraAccountMetaListPda(
      { mint },
      { programAddress: hookProgram },
    );
    // A u32 count and one meta, after the u64 discriminator and u32 length.
    const data = new Uint8Array(
      getExtraAccountMetasEncoder().encode([
        {
          config: { __kind: "Literal", address: extraAccount },
          isSigner: false,
          isWritable: false,
        },
      ]),
    );
    new DataView(data.buffer).setUint32(8, data.length - (8 + 4), true);
    svm.setAccount({
      address: validation,
      data,
      executable: false,
      lamports: lamports(
        svm.minimumBalanceForRentExemption(BigInt(data.length)),
      ),
      programAddress: hookProgram,
      space: BigInt(data.length),
    });

    const metas = await getExtraAccountMetasForTransferHook(rpc, {
      mint,
      source: payer.address,
      destination: payer.address,
      authority: payer.address,
    });
    expect(metas.map((meta) => meta.address)).toEqual([
      extraAccount,
      hookProgram,
      validation,
    ]);
  });
});
