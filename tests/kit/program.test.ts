import { createSolanaRpc, generateKeyPairSigner } from "@solana/kit";
import { describe, expect, it } from "vitest";
import {
  deriveEventAuthority,
  derivePoolAuthority,
  DLMM_PRO_PROGRAM_ADDRESS,
  DlmmProClient,
  DlmmProIDL,
} from "../../src/kit";

describe("DlmmProClient", () => {
  // `lockPermanentPosition` reads no account, so the RPC is never called.
  const rpc = createSolanaRpc("http://127.0.0.1:8899");

  async function lockInstruction(client: DlmmProClient) {
    const [pool, nftMint, owner] = await Promise.all([
      generateKeyPairSigner(),
      generateKeyPairSigner(),
      generateKeyPairSigner(),
    ]);
    const { instructions } = await client.position.lockPermanentPosition({
      pool: pool.address,
      nftMint: nftMint.address,
      owner,
      bps: 10_000,
    });
    return instructions[0];
  }

  it("keeps the published program address", async () => {
    const client = new DlmmProClient(rpc);
    const instruction = await lockInstruction(client);

    expect(client.programAddress).toBe(DLMM_PRO_PROGRAM_ADDRESS);
    expect(instruction.programAddress).toBe(DLMM_PRO_PROGRAM_ADDRESS);
  });

  it("points another deployment at its own pool authority", async () => {
    const programAddress = (await generateKeyPairSigner()).address;
    const instruction = await lockInstruction(
      new DlmmProClient(rpc, programAddress),
    );
    const accounts = instruction.accounts?.map((account) => account.address);
    const publishedAuthority = await derivePoolAuthority();

    expect(instruction.programAddress).toBe(programAddress);
    expect(accounts).toContain(await derivePoolAuthority(programAddress));
    expect(accounts).toContain(await deriveEventAuthority(programAddress));
    expect(accounts).not.toContain(publishedAuthority);
    expect(DlmmProIDL.address).toBe(DLMM_PRO_PROGRAM_ADDRESS);
    expect(JSON.stringify(DlmmProIDL)).toContain(publishedAuthority);
  });
});
