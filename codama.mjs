import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  extractPdasVisitor,
  rootNodeFromAnchorWithoutDefaultVisitor,
} from "@codama/nodes-from-anchor";
import { renderVisitor } from "@codama/renderers-js";
import {
  createFromRoot,
  deduplicateIdenticalDefinedTypesVisitor,
  getCommonInstructionAccountDefaultRules,
  setFixedAccountSizesVisitor,
  setInstructionAccountDefaultValuesVisitor,
  transformU8ArraysToBytesVisitor,
  updateInstructionsVisitor,
} from "codama";

const root = fileURLToPath(new URL(".", import.meta.url));
const idl = JSON.parse(
  readFileSync(`${root}src/idl/dlmm-pro/dlmm_pro.json`, "utf8"),
);

// The reward vault seed of `initialize_reward` refers to the instruction's
// `index` argument by the name it has in the accounts struct.
const initializeReward = idl.instructions.find(
  (instruction) => instruction.name === "initialize_reward",
);
for (const account of initializeReward.accounts) {
  for (const seed of account.pda?.seeds ?? []) {
    if (seed.kind === "arg" && seed.path === "reward_index") {
      seed.path = "index";
    }
  }
}

// Anchor writes the legacy token program into the seeds of the position NFT
// account. The program creates it under `token_program`, which is Token 2022.
const openPosition = idl.instructions.find(
  (instruction) => instruction.name === "open_position",
);
const nftAccount = openPosition.accounts.find(
  (account) => account.name === "nft_account",
);
nftAccount.pda.seeds[1] = { kind: "account", path: "token_program" };

// An optional account that is left out is absent, in the async builders as in
// the sync ones, so none of them is derived from its seeds.
for (const instruction of idl.instructions) {
  for (const account of instruction.accounts) {
    if (account.optional) {
      delete account.pda;
    }
    // A signer the program fixes to one address is passed by the caller: as a
    // default address it would be added without its signature.
    if (account.signer) {
      delete account.address;
    }
  }
}

// Codama renders the u128 constants through a JavaScript number, which rounds
// them. src/constants.ts reads the constants from the IDL instead.
idl.constants = [];

// Codama's defaults for an Anchor IDL, without the two visitors that flatten
// each `parameters` struct into its instruction: the SDK takes those structs
// as they are named in the program.
const codama = createFromRoot(rootNodeFromAnchorWithoutDefaultVisitor(idl));
codama.update(extractPdasVisitor());
codama.update(deduplicateIdenticalDefinedTypesVisitor());
codama.update(setFixedAccountSizesVisitor());
// Codama defaults an account named `tokenProgram` to the legacy token program.
// Where the program does not fix it, it is the token program of the
// instruction's mint, so the caller passes it.
codama.update(
  setInstructionAccountDefaultValuesVisitor(
    getCommonInstructionAccountDefaultRules().filter(
      (rule) => !rule.account.test("tokenProgram"),
    ),
  ),
);
codama.update(transformU8ArraysToBytesVisitor());
// The program checks at run time that this account signed, and only for a
// config that names an authority.
codama.update(
  updateInstructionsVisitor({
    initializePoolWithStaticConfig: {
      accounts: { poolCreatorAuthority: { isSigner: "either" } },
    },
  }),
);

await codama.accept(
  renderVisitor(root, {
    generatedFolder: "src/generated",
    kitImportStrategy: "rootOnly",
    syncPackageJson: false,
  }),
);
