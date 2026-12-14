import {
  AccountRole,
  type Address,
  createSolanaRpc,
  generateKeyPairSigner,
} from "@solana/kit";
import { describe, expect, it } from "vitest";
import {
  deriveEventAuthority,
  derivePoolAuthority,
  DLMM_PRO_PROGRAM_ADDRESS,
  DlmmProClient,
  DlmmProIDL,
  findNftAccount,
  getInitializePoolWithStaticConfigInstruction,
  getInitializePoolWithStaticConfigInstructionAsync,
  getOpenPositionInstructionAsync,
} from "../src";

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

describe("generated instruction builders", () => {
  const addresses = async (count: number) =>
    (
      await Promise.all(Array.from({ length: count }, generateKeyPairSigner))
    ).map((signer) => signer.address);

  it("derives the position NFT account under Token 2022", async () => {
    const [pool, owner] = await addresses(2);
    const [nftMint, payer] = await Promise.all([
      generateKeyPairSigner(),
      generateKeyPairSigner(),
    ]);
    const instruction = await getOpenPositionInstructionAsync({
      pool,
      nftMint,
      owner,
      payer,
      eventAuthority: await deriveEventAuthority(),
      program: DLMM_PRO_PROGRAM_ADDRESS,
      parameters: { tickRanges: [{ tickLowerId: 0, tickUpperId: 10 }] },
    });

    expect(instruction.accounts[3].address).toBe(
      await findNftAccount(nftMint.address, owner),
    );
  });

  it("leaves an omitted bitmap extension out of an async pool initializer", async () => {
    const [
      pool,
      tokenXMint,
      tokenYMint,
      config,
      creator,
      poolCreatorAuthority,
      tokenXProgram,
      tokenYProgram,
    ] = await addresses(8);
    const instruction = await getInitializePoolWithStaticConfigInstructionAsync(
      {
        pool,
        tokenXMint,
        tokenYMint,
        config,
        creator,
        poolCreatorAuthority,
        tokenXProgram,
        tokenYProgram,
        payer: await generateKeyPairSigner(),
        eventAuthority: await deriveEventAuthority(),
        program: DLMM_PRO_PROGRAM_ADDRESS,
        initialSqrtPrice: 1n << 64n,
      },
    );

    expect(instruction.accounts[4]).toEqual({
      address: DLMM_PRO_PROGRAM_ADDRESS,
      role: AccountRole.READONLY,
    });
  });

  it("marks the pool creator authority of a static config as a signer when given its signer", async () => {
    const [
      pool,
      tokenXMint,
      tokenYMint,
      config,
      oracle,
      reserveX,
      reserveY,
      creator,
      tokenXProgram,
      tokenYProgram,
      eventAuthority,
    ] = await addresses(11);
    const [payer, authority] = await Promise.all([
      generateKeyPairSigner(),
      generateKeyPairSigner(),
    ]);
    const build = (poolCreatorAuthority: typeof authority | Address) =>
      getInitializePoolWithStaticConfigInstruction({
        pool,
        tokenXMint,
        tokenYMint,
        config,
        oracle,
        reserveX,
        reserveY,
        creator,
        payer,
        poolCreatorAuthority,
        tokenXProgram,
        tokenYProgram,
        eventAuthority,
        program: DLMM_PRO_PROGRAM_ADDRESS,
        initialSqrtPrice: 1n << 64n,
      });

    const asSigner = build(authority).accounts[13];
    const asAddress = build(authority.address).accounts[13];

    expect(asSigner.address).toBe(authority.address);
    expect(asSigner.role).toBe(AccountRole.READONLY_SIGNER);
    expect(asAddress.address).toBe(authority.address);
    expect(asAddress.role).toBe(AccountRole.READONLY);
  });
});
