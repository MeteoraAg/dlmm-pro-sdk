import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import {
  extractPdasVisitor,
  rootNodeFromAnchorWithoutDefaultVisitor,
} from "@codama/nodes-from-anchor";
import { getRenderMapVisitor } from "@codama/renderers-go";
import {
  createFromRoot,
  deduplicateIdenticalDefinedTypesVisitor,
} from "codama";

const root = dirname(fileURLToPath(import.meta.url));
const idl = JSON.parse(
  readFileSync(`${root}/../src/idl/dlmm-pro/dlmm_pro.json`, "utf8"),
);

// The SDK is for users of the program. Instructions that only an admin or an
// operator can send are left out, with their events.
const operatorInstructions = new Set([
  "claim_protocol_fee2",
  "close_config",
  "close_operator_account",
  "create_dynamic_config",
  "create_operator_account",
  "create_static_config",
  "for_idl_type_generation_do_not_call",
  "initialize_circuit_breaker",
  "set_circuit_breaker",
  "set_pool_status",
  "update_partner_fee",
]);
const operatorEvents = new Set([
  "EvtClaimProtocolFee",
  "EvtCloseConfig",
  "EvtCreateDynamicConfig",
  "EvtCreateStaticConfig",
  "EvtSetCircuitBreaker",
  "EvtSetPoolStatus",
  "EvtUpdatePartnerFee",
]);
const operatorAccounts = new Set(["Operator"]);

function without(nodes, names) {
  const kept = nodes.filter(({ name }) => !names.has(name));
  if (nodes.length - kept.length !== names.size) {
    throw new Error(`The IDL misses one of ${[...names].join(", ")}`);
  }
  return kept;
}
idl.instructions = without(idl.instructions, operatorInstructions);
idl.events = without(idl.events, operatorEvents);
idl.accounts = without(idl.accounts, operatorAccounts);

const types = new Map(idl.types.map((type) => [type.name, type]));

function instruction(name) {
  return idl.instructions.find((instruction) => instruction.name === name);
}

// The seed of the reward vault refers to the instruction's `index` argument by
// the name it has in the accounts struct.
for (const account of instruction("initialize_reward").accounts) {
  for (const seed of account.pda?.seeds ?? []) {
    if (seed.path === "reward_index") seed.path = "index";
  }
}

// Anchor writes the SPL Token program into the seeds of the position's NFT
// account. The program creates it under `token_program`, which is Token-2022.
instruction("open_position").accounts.find(
  ({ name }) => name === "nft_account",
).pda.seeds[1] = { kind: "account", path: "token_program" };

const used = new Set();
function use(node) {
  if (node === null || typeof node !== "object") return;
  const name = node.defined?.name;
  if (name && !used.has(name)) {
    used.add(name);
    use(types.get(name));
  }
  Object.values(node).forEach(use);
}
use(idl.instructions);
for (const { name } of [...idl.accounts, ...idl.events]) {
  use({ defined: { name } });
}
// The access registry's token badge, which no instruction refers to.
use({ defined: { name: "TokenBadge" } });
idl.types = [...types.values()].filter(({ name }) => used.has(name));

// The renderer has no events. An event is encoded like an account, a
// discriminator and the fields, so it is rendered as one.
idl.accounts.push(...idl.events);
idl.events = [];

const codama = createFromRoot(rootNodeFromAnchorWithoutDefaultVisitor(idl));
codama.update(extractPdasVisitor());
codama.update(deduplicateIdenticalDefinedTypesVisitor());

// The decoder skips the option byte of a *Uint128, because that type decodes
// itself. A struct with one gets a method that reads it.
function decodeOptionalUint128(source) {
  if (!/\*ag_binary\.Uint128 `bin:"optional"`$/m.test(source)) return source;
  const [, name, body] = source.match(/^type (\w+) struct \{\n([^}]*)^\}/m);
  const fields = [...body.matchAll(/^\s+(\w+)\s+(\*?)([\w.]+)/gm)];
  const reads = fields.map(([, field, optional, type]) =>
    optional
      ? `if some, err := decoder.ReadOption(); err != nil {
           return err
         } else if some {
           obj.${field} = new(${type})
           if err := decoder.Decode(obj.${field}); err != nil {
             return err
           }
         }`
      : `if err := decoder.Decode(&obj.${field}); err != nil {
           return err
         }`,
  );
  return `${source}
// UnmarshalWithDecoder reads the fields in IDL order.
func (obj *${name}) UnmarshalWithDecoder(decoder *ag_binary.Decoder) error {
${reads.join("\n")}
return nil
}
`;
}

const output = `${root}/dlmmproidl`;
rmSync(output, { recursive: true, force: true });
mkdirSync(output);
let optionalFields = 0;
for (const [path, { content }] of codama.accept(getRenderMapVisitor())) {
  const source = content
    .replace(/^package dlmm_pro$/m, "package dlmmproidl")
    .replace(/^(\/\/ (Evt\w+) is the `\2`) account\.$/m, "$1 event.")
    // Without the tag the encoder leaves out the byte that says whether the
    // option has a value.
    .replace(/^\s+\w+\s+\*\w+(\.\w+)?$/gm, (field) => {
      optionalFields++;
      return `${field} \`bin:"optional"\``;
    });
  writeFileSync(
    `${output}/${path.replace("account_evt_", "event_")}`,
    decodeOptionalUint128(source),
  );
}
const wantOptionalFields = idl.types
  .flatMap(({ type }) => type.fields ?? [])
  .filter(({ type }) => type?.option).length;
if (optionalFields !== wantOptionalFields) {
  throw new Error(
    `Tagged ${optionalFields} optional fields, the IDL has ${wantOptionalFields}`,
  );
}

const gofmt = spawnSync("gofmt", ["-w", output], { encoding: "utf8" });
if (gofmt.status !== 0) {
  throw gofmt.error ?? new Error(gofmt.stderr);
}
