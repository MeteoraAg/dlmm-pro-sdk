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

// Codama renders the u128 constants through a JavaScript number, which rounds
// them. src/kit/constants.ts reads the constants from the IDL instead.
idl.constants = [];

// Codama's defaults for an Anchor IDL, without the two visitors that flatten
// each `parameters` struct into its instruction: the SDK takes those structs
// as they are named in the program.
const codama = createFromRoot(rootNodeFromAnchorWithoutDefaultVisitor(idl));
codama.update(extractPdasVisitor());
codama.update(deduplicateIdenticalDefinedTypesVisitor());
codama.update(setFixedAccountSizesVisitor());
codama.update(
  setInstructionAccountDefaultValuesVisitor(
    getCommonInstructionAccountDefaultRules(),
  ),
);
codama.update(transformU8ArraysToBytesVisitor());

await codama.accept(
  renderVisitor(root, {
    generatedFolder: "src/kit/generated",
    kitImportStrategy: "rootOnly",
    syncPackageJson: false,
  }),
);
