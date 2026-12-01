# How to lock a cell behind your own Circom circuit

## 1. What you'll build

zk-Lock is a CKB lock script that spends a cell only when the spender presents a valid Groth16 proof against a committed verifying key and a committed set of public inputs.

This tutorial walks the full flow end to end. The example circuit is a Poseidon preimage: it proves "I know a value `x` such that `Poseidon(x)` equals a public digest," without revealing `x`. Locking CKB behind this circuit means anyone who knows `x` can spend the cell; anyone else provably cannot.

By the end you will have locked and unlocked a cell on Pudge testnet, with published tx hashes to confirm.

You can follow the tutorial with either the TypeScript SDK or the Rust CLI. Both live in this repository and are used from the cloned checkout. Neither is published to npm or crates.io yet. The first half is shared: compiling the circuit, generating a proof, and encoding the artifacts into the on-chain byte format. The second half forks into two parallel paths, one per language, covering the three on-chain transactions. Pick whichever you prefer.

## 2. Prerequisites

Toolchain:

- Node.js 22.x
- circom 2.2.x. Install via `cargo install --git https://github.com/iden3/circom.git --tag v2.2.1`, or grab a release binary from the [circom releases page](https://github.com/iden3/circom/releases) and put it on your PATH.
- `b2sum` (GNU coreutils; preinstalled on most Linux distros, `brew install coreutils` on macOS).
- Rust toolchain (only if you plan to follow the CLI path in Section 7B onward).

CKB:

- A Pudge testnet address funded with at least 1,000 CKB. The vk cell alone needs ~357 CKB, and locking a zk-Lock cell costs at least 105 CKB on top of that; 1,000 gives you comfortable headroom for fees and a second run. Request testnet CKB from the [Nervos faucet](https://faucet.nervos.org/).
- The private key for that address should be exported as an environment variable:

  ```
  export CKB_PRIVKEY=0x<your-64-hex-private-key>
  ```

Repository:

- Clone the zk-Lock repository and enter it:

  ```
  git clone https://github.com/CECILIA-MULANDI/zk-Lock.git
  cd zk-Lock
  ```

You will not need to install `snarkjs` globally. It is picked up from the circuit package's `devDependencies` in the next section.

## 3. Compile the circuit and run trusted setup

The Poseidon-preimage circuit lives at `circuits/poseidon-preimage/`. Compile it and run a Groth16 setup:

```
cd circuits/poseidon-preimage
npm install
npm run build
```

`npm run build` runs `build.sh`, which:

1. Verifies the pinned pot12 ptau file by comparing its blake2b-512 hash against a hard-coded expected value. If the ptau has been tampered with or corrupted, the build fails here.
2. Compiles `circuit.circom` with `circom --r1cs --wasm --sym`.
3. Runs `snarkjs groth16 setup` against the pot12 ptau to produce a zkey.
4. Exports the verifying key as JSON.

Expected artifacts under `build/`:

```
circuit.r1cs
circuit.sym
circuit_0000.zkey
circuit_js/circuit.wasm
vk.json
```

`vk.json` is the verifying key you will later commit to a CKB cell as `vk_hash`. It is deterministic given the pinned circom, snarkjs, circomlib, and ptau versions in `package.json`, so every reader who runs this step will get the same `vk_hash`. A CI job pins the expected hash to catch drift.

> **On the trusted setup.** `build.sh` uses the initial zkey directly without an MPC contribution round. That is fine for this tutorial because the zkey's secret trapdoor is not sensitive here. For production use, run a proper multi-contributor ceremony so no single party knows the trapdoor.

## 4. Generate a proof

The prover reads a witness from `input.json`:

```
{ "preimage": "42" }
```

That is the value you claim to know a Poseidon preimage of. You can change it to any BN254 scalar and re-prove. Then:

```
npm run prove
```

`prove.sh` calculates the witness from the input, produces a Groth16 proof against the zkey, and also verifies the proof off-chain with snarkjs to catch obvious mistakes before you spend gas.

Expected artifacts under `build/`:

```
proof.json       # a, b, c points on the curve
public.json      # the public inputs, in this circuit a single field element: Poseidon(preimage)
witness.wtns
```

Check what `public.json` contains:

```
cat build/public.json
```

That single number is `Poseidon(42)`, and it is the digest anyone else would need to see to be convinced you know its preimage. Along with the proof, this is what you will submit on-chain to unlock a cell.

## 5. Encode artifacts

The on-chain script does not read snarkjs JSON directly. You need to convert the verifying key, proof, and public inputs into the arkworks-compressed byte layout the CKB verifier expects. There are two ways to do this; both produce byte-identical output:

- **Rust CLI**: `zk-lock encode-vk`, `encode-proof`, `encode-pi`
- **TypeScript SDK**: `encodeVerifyingKey`, `encodeProof`, `encodePublicInputs`

Return to the repo root and create an output directory:

```
cd ../..
mkdir -p tmp
```

### Encode via the Rust CLI

```
cargo run --release -p cli -- encode-vk    circuits/poseidon-preimage/build/vk.json     tmp/vk.bin
cargo run --release -p cli -- encode-proof circuits/poseidon-preimage/build/proof.json  tmp/proof.bin
cargo run --release -p cli -- encode-pi    circuits/poseidon-preimage/build/public.json tmp/pi.bin
```

Expected sizes for this circuit: `vk.bin` 296 B, `proof.bin` 128 B, `pi.bin` 36 B.

### Encode via the TypeScript SDK

```
cd sdk/ts
npm install
```

Create `sdk/ts/encode.ts`:

```ts
import { readFileSync, writeFileSync } from "node:fs";
import {
  encodeVerifyingKey,
  encodeProof,
  encodePublicInputs,
} from "./src/index.js";

const CIRCUIT = "../../circuits/poseidon-preimage/build";
const OUT = "../../tmp";

writeFileSync(
  `${OUT}/vk.bin`,
  encodeVerifyingKey(JSON.parse(readFileSync(`${CIRCUIT}/vk.json`, "utf8"))),
);
writeFileSync(
  `${OUT}/proof.bin`,
  encodeProof(JSON.parse(readFileSync(`${CIRCUIT}/proof.json`, "utf8"))),
);
writeFileSync(
  `${OUT}/pi.bin`,
  encodePublicInputs(JSON.parse(readFileSync(`${CIRCUIT}/public.json`, "utf8"))),
);

console.log("wrote vk.bin, proof.bin, pi.bin to", OUT);
```

Run it:

```
npx tsx encode.ts
cd ../..
```

### Sanity-check the encoding

Whichever encoder you used, run the same deserializer the on-chain script uses plus a Groth16 pairing check locally against your bytes. If the check accepts them, the on-chain script will accept the same bytes.

Via the Rust CLI:

```
cargo run --release -p cli -- verify tmp/vk.bin tmp/proof.bin tmp/pi.bin
```

Expect `verified OK`.

Via the TypeScript SDK, create `sdk/ts/verify-check.ts`:

```ts
import { readFileSync } from "node:fs";
import { verify } from "./src/index.js";

const OUT = "../../tmp";
const result = verify(
  new Uint8Array(readFileSync(`${OUT}/vk.bin`)),
  new Uint8Array(readFileSync(`${OUT}/proof.bin`)),
  new Uint8Array(readFileSync(`${OUT}/pi.bin`)),
);
if (!result.ok) throw new Error(`verify FAILED: ${result.error}`);
console.log("verified OK");
```

Run it:

```
cd sdk/ts
npx tsx verify-check.ts
cd ../..
```

Expect `verified OK`.

If either check prints anything else, your snarkjs artifacts are not what the verifier expects. Regenerate `proof.json` and `public.json` from a fresh witness and encode again.

## 6. Compute the on-chain commitments

The zk-Lock script's `lock.args` is 64 bytes: `blake2b(vk_bytes) || blake2b(public_inputs_bytes[4..])`. You need both values before you can lock a cell.

Via the CLI:

```
cargo run --release -p cli -- hash-vk tmp/vk.bin
cargo run --release -p cli -- hash-pi tmp/pi.bin
```

Via the SDK, extend `sdk/ts/encode.ts` with the block below, then rerun it from `sdk/ts/`:

```ts
import { hashVk, hashPi } from "./src/index.js";

const vkBytes = readFileSync(`${OUT}/vk.bin`);
const piBytes = readFileSync(`${OUT}/pi.bin`);
console.log("vk_hash:", hashVk(vkBytes));
console.log("pi_commitment:", hashPi(piBytes));
```

Then:

```
cd sdk/ts
npx tsx encode.ts
cd ../..
```

Save the two 32-byte hashes. You will pass them to the `lock` command in the next section.

---

From here the tutorial forks. Sections 7A/8A/9A show the TypeScript SDK path. Sections 7B/8B/9B show the Rust CLI path. Both land you at the same place: a locked cell on Pudge that you unlock with a Groth16 proof. Pick either and skip the other, or read both.

## 7A. Deploy the verifying key (TypeScript)

The verifying key needs to live on chain in its own cell before you can lock CKB behind it. All zk-Lock cells that share a circuit will reuse this one vk cell as a `cell_dep`.

Create `sdk/ts/deploy-vk.ts`:

```ts
import { readFileSync } from "node:fs";
import { ccc } from "@ckb-ccc/core";
import { deployVk } from "./src/index.js";

const client = new ccc.ClientPublicTestnet();
const signer = new ccc.SignerCkbPrivateKey(client, process.env.CKB_PRIVKEY!);

const vkBytes = readFileSync("../../tmp/vk.bin");
const { txHash, index } = await deployVk(signer, vkBytes);

console.log("vk deployed");
console.log("tx_hash:", txHash);
console.log("out_point:", `${txHash}:${index}`);
console.log("waiting for confirmation...");
await client.waitTransaction(txHash, 0, 300_000);
console.log("confirmed");
process.exit(0);
```

Run it:

```
cd sdk/ts
npx tsx deploy-vk.ts
```

The script waits until the tx confirms, then exits. Note the `out_point`; this is your `vkDep` for the unlock in Section 9A.

## 8A. Lock a cell (TypeScript)

Send some CKB to a new cell locked by zk-Lock. The `lock.args` is the two 32-byte commitments you computed in Section 6, concatenated.

Create `sdk/ts/lock-cell.ts`:

```ts
import { ccc } from "@ckb-ccc/core";
import { lock } from "./src/index.js";

const CODE_HASH =
  "0x24172f2dc2ebd6634fe925a6f0beda7cfd4cdb9aab1214f2e1cbd3127ea1fa7b";
const VK_HASH = "0x<paste-your-vk-hash>";
const PI_COMMITMENT = "0x<paste-your-pi-commitment>";
const CAPACITY_CKB = 200n;

const client = new ccc.ClientPublicTestnet();
const signer = new ccc.SignerCkbPrivateKey(client, process.env.CKB_PRIVKEY!);

const { txHash, index } = await lock(signer, {
  codeHash: CODE_HASH,
  vkHash: VK_HASH,
  piCommitment: PI_COMMITMENT,
  capacityCkb: CAPACITY_CKB,
});

console.log("cell locked");
console.log("out_point:", `${txHash}:${index}`);
console.log("waiting for confirmation...");
await client.waitTransaction(txHash, 0, 300_000);
console.log("confirmed");
process.exit(0);
```

Run it:

```
npx tsx lock-cell.ts
```

The script waits until the tx confirms, then exits. The `out_point` is your `cell` for the unlock.

## 9A. Unlock the cell (TypeScript)

To spend the locked cell, submit the proof plus public inputs in the witness.

Create `sdk/ts/unlock-cell.ts`:

```ts
import { readFileSync } from "node:fs";
import { ccc } from "@ckb-ccc/core";
import { unlock } from "./src/index.js";

const CONTRACT_DEP = {
  txHash:
    "0x7d80c7a2781328cc766497f9d67b036a4d1295bda9f1de0d329bf08afd0e06fb",
  index: 0,
};
const VK_DEP = { txHash: "0x<paste-your-vk-deploy-tx-hash>", index: 0 };
const CELL = { txHash: "0x<paste-your-lock-tx-hash>", index: 0 };

const client = new ccc.ClientPublicTestnet();
const signer = new ccc.SignerCkbPrivateKey(client, process.env.CKB_PRIVKEY!);

const proofBytes = readFileSync("../../tmp/proof.bin");
const piBytes = readFileSync("../../tmp/pi.bin");

const txHash = await unlock(signer, {
  cell: CELL,
  contractDep: CONTRACT_DEP,
  vkDep: VK_DEP,
  proofBytes,
  piBytes,
});

console.log("cell unlocked");
console.log("tx_hash:", txHash);
console.log("waiting for confirmation...");
await client.waitTransaction(txHash, 0, 300_000);
console.log("confirmed");
process.exit(0);
```

Run:

```
npx tsx unlock-cell.ts
```

The script waits until the tx confirms, then exits. If the proof and public inputs match the committed vk and pi_commitment, the transaction lands and your CKB moves back to your default lock. If you get an error, see Section 12.

## 7B. Deploy the verifying key (Rust CLI)

From the repo root:

```
cargo run -p cli --release -- deploy-vk tmp/vk.bin
```

Output shows the deploy tx hash and out_point. Note the out_point. It is your `vk_dep` for the unlock in Section 9B.

## 8B. Lock a cell (Rust CLI)

Substitute the `vk_hash` and `pi_commitment` you computed in Section 6, and pick a capacity in CKB (at least 105 for minimum zk-Lock cell size, 200 is comfortable):

```
cargo run -p cli --release -- lock \
    0x24172f2dc2ebd6634fe925a6f0beda7cfd4cdb9aab1214f2e1cbd3127ea1fa7b \
    <vk_hash> \
    <pi_commitment> \
    200
```

Output shows the lock tx hash and out_point. Note the out_point. It is your `cell` for the unlock.

## 9B. Unlock the cell (Rust CLI)

```
cargo run -p cli --release -- unlock \
    <lock-tx-hash>:0 \
    0x7d80c7a2781328cc766497f9d67b036a4d1295bda9f1de0d329bf08afd0e06fb:0 \
    <vk-deploy-tx-hash>:0 \
    tmp/proof.bin \
    tmp/pi.bin
```

Output shows the unlock tx hash. If the proof and public inputs match the committed vk and pi_commitment, the transaction lands. If you get an error, see Section 12.

## 10. What you have

At this point you have three tx hashes on Pudge:

1. A vk deployment tx: a cell holding your verifying key as its data.
2. A lock tx: your CKB locked behind `blake2b(vk_bytes) || blake2b(pi_bytes[4..])`.
3. An unlock tx: the same CKB back in your control, spent via a Groth16 proof.

Look each up on the [Pudge explorer](https://pudge.explorer.nervos.org/).

The interesting one is the unlock. Its witness contains 128 bytes of proof followed by a length-prefixed public-inputs vector. The lock script pulled the vk out of the vk cell (matched by `blake2b(data) == vk_hash`), pulled the public inputs out of the witness (matched against `pi_commitment`), and ran a full Groth16 pairing check. The unlock succeeded because the proof was valid.

## 11. Transaction binding (recommended for production)

The generic zk-Lock above verifies the proof but does not tie it to a specific transaction. Anyone who sees a pending unlock in the mempool can copy the witness verbatim, substitute their own recipient into the first output, and race it. The proof still validates because the on-chain script only asks "is this proof valid for these public inputs?", not "was this proof produced for this tx?".

**Transaction binding** closes that gap. It is not a second lock design: both `contracts/zk-lock/` and `contracts/zk-lock-bound/` are the same spend check from `crates/zk-lock-core/`, called with `Binding::None` and `Binding::Transaction` respectively. Binding adds one check and removes none, so everything above still holds. The added check reserves the first public input `pi[0]` for a transaction-context scalar and asserts on-chain that

```
pi[0] == tx_hash
```

truncated to 31 bytes plus a zero byte so it fits in the BN254 scalar field.

`tx_hash` is CKB's own transaction hash: the hash of the RawTransaction, covering version, cell deps, header deps, inputs, outputs and outputs data. It is also what CKB's default lock signs, so a bound zk-Lock spend authorises exactly the scope a signed spend does.

It covers everything at once, which is what makes this a single rule rather than a list of them. An earlier version of this script hashed only the input outpoint and the first output. That is a `SIGHASH_SINGLE`, and a partial commitment obliges you to say "and nothing else" about the parts it leaves out, because a hash cannot say that for you. It did not, so a second cell at the same address could join the input group and be spent under the one proof.

The witnesses are deliberately outside `tx_hash`. Without that, proving against the transaction would be circular, because the proof lives in `witness.lock`.

### What the bound circuit looks like

`circuits/poseidon-preimage-bound/circuit.circom` shows the pattern. Compared to the generic circuit, one input is added and one output is flipped to an input so we can control PI ordering:

```circom
template PoseidonPreimageBound() {
    signal input context;
    signal input digest;
    signal input preimage;

    component hasher = Poseidon(1);
    hasher.inputs[0] <== preimage;
    hasher.out === digest;

    signal ctxSq;
    ctxSq <== context * context;
}

component main {public [context, digest]} = PoseidonPreimageBound();
```

`context` is a public input the circuit has no condition to impose on. The on-chain script is what constrains its value; the circuit reserves its position in the PI vector.

The squaring is not a condition either, and it matters anyway. A public input that appears in no constraint at all can be assigned a zero IC point by the setup, and the pairing check would then accept any value in that slot, leaving the proof unbound to the transaction. snarkjs pads the QAP with a row per public input and so binds it in practice, which you can check by hand: edit `public.json` to `context + 1` and `snarkjs groth16 verify` reports an invalid proof. But that is the compiler's behaviour rather than something the circuit states, and one line is cheap insurance. It costs exactly one constraint, 415 to 416.

If you write your own bound circuit, do the same with your context signal.

`pi_commitment` in `lock.args` covers `pi[1..N]` only (the "body"), because `pi[0]` is unknown at lock time; it is computed from the tx layout at unlock time.

### Deploy the bound contract and verifying key

Once, per Pudge address:

```
make build CONTRACT=zk-lock-bound
cargo run -p cli --release -- deploy-contract build/release/zk-lock-bound
# note the tx_hash, out_point, and code_hash(type) that print
```

Once, per circuit:

```
cd circuits/poseidon-preimage-bound
npm install
npm run build

cd ../..
cargo run -p cli --release -- encode-vk circuits/poseidon-preimage-bound/build/vk.json /tmp/vk-bound.bin
cargo run -p cli --release -- deploy-vk /tmp/vk-bound.bin
# note the vk out_point and vk_hash
```

### Lock behind the bound script

Compute the body-only commitment. `hash-pi` takes a `--skip` flag that drops the first N public inputs before hashing; under transaction binding, skip `pi[0]` (the context slot):

```
cargo run -p cli --release -- hash-pi /tmp/pi-bound.bin --skip 1
```

Then lock:

```
cargo run -p cli --release -- lock-bound <bound_code_hash> <vk_hash> <pi_commitment_body> <capacity_ckb>
# note the locked cell out_point
```

### Compute the context and re-prove

Given the locked cell, the bound contract and vk cell deps, and a placeholder pi.bin so `context-hash` can measure witness size:

```
cargo run -p cli --release -- context-hash \
    <locked_cell_outpoint> <contract_outpoint> <vk_outpoint> /tmp/pi-bound.bin
# prints: context (hex): 0x...
#         context (decimal): ...
```

Copy the `context (decimal)` value into `circuits/poseidon-preimage-bound/input.json` as the `context` field, then re-run `npm run prove`. Encode the fresh `proof.json` and `public.json` to bin.

### Unlock the bound cell

```
cargo run -p cli --release -- unlock-bound \
    <locked_cell_outpoint> <contract_outpoint> <vk_outpoint> \
    /tmp/proof-bound.bin /tmp/pi-bound.bin
```

Pass `--recipient <address>` to send the unlocked funds to a different address; omit it to self-spend.

### What the binding gives you

- Cross-cell replay: prevented. The inputs are part of `tx_hash`, and outpoints are unique per cell.
- Recipient redirect: prevented. Changing any output changes `tx_hash`.
- Extra inputs or outputs: prevented. Adding anything changes `tx_hash`, including a second cell at the same address joining the input group.
- Dep substitution: prevented. `cell_deps` are covered, so the verifying key the transaction loads is pinned too.

The scope is the whole transaction, so there is nothing left for a spender to vary. The cost is that the prover has to know the final transaction before proving: change the fee rate, the output data or a dep after computing the context and the on-chain check fails. That is not a layout convention to memorise, it is one rule, and `context-hash` and `unlock-bound` build the identical transaction so they cannot drift.

The SDK covers the same flow in `sdk/ts/src/ckb.ts`. The primitive is `boundContextScalar(tx)`, which takes any transaction and returns its context scalar, so an application that needs several outputs, output data or extra deps builds its own `ccc.Transaction` and calls that:

```ts
// 1. assemble the transaction, with a zero-filled proof of the right length
// 2. prove with boundContextScalar(tx) as public input 0
// 3. put the real proof in witness.lock and send
```

Step 1 needs the witness at its final length even though the bytes are ignored, because the length sets the fee, the fee sets output 0's capacity, and capacity is inside `tx_hash`.

For the common one-input, one-output unlock there is a convenience pair on top of it. `computeContextHash` returns a `BoundPlan`: the context scalar to prove against, plus the exact output capacity and fee it assumed. `unlockBound` takes that plan back and refuses to send if the transaction it would build no longer matches, so a drifting fee fails locally instead of being rejected on chain. `planBoundUnlock` and `buildBoundUnlockTx` are the pure halves of each, if you want to assert in a test that the two agree.

Note that `unlockBound` takes a client and an explicit recipient rather than a signer. A bound unlock needs no signature and no funded wallet, because the fee comes out of the locked cell's own capacity; and the recipient is hashed into the proof, so it has to be chosen before proving rather than read off a wallet at send time.

## 12. Troubleshooting

**`verify FAILED: InvalidProof`, `InvalidVk`, or `InvalidPublicInputs`**
Byte format mismatch. Re-run the encoder against fresh snarkjs artifacts. Because the off-chain `verify` subcommand uses the exact same deserializer as the on-chain script, a successful off-chain `verified OK` guarantees the same bytes are accepted on chain.

**`verify FAILED: VerificationFailed`**
The proof was well-formed but did not satisfy the circuit for the given public inputs. Regenerate `proof.json` and `public.json` from a fresh `witness.wtns`. Common cause: you changed `input.json` and forgot to re-prove.

**Unlock tx rejected with `PublicInputCountMismatch`**
The number of public inputs you submitted does not equal `vk.IC.len() - 1`. Snarkjs generates `public.json` with exactly the right count; if you hand-edited it, undo.

**Unlock tx rejected because the referenced vk cell does not match `vk_hash`**
The vk cell you referenced does not contain the bytes matching `vk_hash`. Either your `vk_dep` outpoint is wrong, or the vk cell was deployed with different bytes than the ones you hashed. Deploy a fresh vk cell and try again.

**`CKB_PRIVKEY not set`**
Export the env var: `export CKB_PRIVKEY=0x<64-hex>`. If you are running a script from `sdk/ts/`, either export it in the same shell or pass `--env-file=../../.env` to the `tsx` command.

**`insufficient capacity`**
Your Pudge address does not have enough CKB. Request more from [the faucet](https://faucet.nervos.org/). Locking a zk-Lock cell needs at least ~105 CKB plus a small fee; deploying the vk cell earlier needed another ~357 CKB.

## Local CRT heir-claim experiment

The Pudge experiment proposed in [CRT issue #6](https://github.com/psawyerberlin/ckb-revocable-timelock/issues/6) uses two independently generated secrets. The heir gives the owner a Poseidon commitment to the heir secret. The owner seals a separate claim secret as the CRT application payload and funds the bound cell using both commitments. The public input order is `[context, heirCommitment, payloadCommitment]`. Each commitment uses circomlib's single-input Poseidon hash. At claim time the heir supplies both preimages and proves against the finalized spending transaction.

The payload encoding is fixed by [CRT SPEC 7.4](https://github.com/psawyerberlin/ckb-revocable-timelock/blob/main/SPEC.md): the payload secret is `HKDF-SHA256(ikm=K, salt="CRT/v1/zk-payload", info=I, L=31)`, read as an unsigned little-endian field element, then committed with circomlib's single-input Poseidon. The heir secret uses the same 31-byte little-endian encoding but is the heir's own value rather than a CRT output. The fixture here uses the testnet payload secret from [`spec/vectors/zk-payload.json`](https://github.com/psawyerberlin/ckb-revocable-timelock/blob/main/spec/vectors/zk-payload.json) so its commitment matches the CRT vector; the heir secret is a stand-in placeholder.

From the repository root, reproduce the local proof with Circom 2.2.1 and Node 22:

```sh
cd circuits/crt-heir-claim
npm ci
npm run build
npm test
npm run prove
```

The circuit uses the tutorial Groth16 setup for local testing. Protecting funds requires a circuit-specific phase-two ceremony. The lock checks knowledge of both secrets and the transaction context. The time condition depends on who can recover the payload through CRT, so anyone retaining the plaintext at setup can share it early. Cancelling CRT also leaves the funded cell subject to its original spending condition.
