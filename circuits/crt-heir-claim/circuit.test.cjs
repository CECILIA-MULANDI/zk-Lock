const assert = require("node:assert/strict");
const fs = require("node:fs");
const { test } = require("node:test");
const witnessCalculator = require("./build/circuit_js/witness_calculator.js");
const input = require("./input.json");

test("heir claim requires both preimages in their committed roles", async () => {
    const wasm = fs.readFileSync("./build/circuit_js/circuit.wasm");
    const calculator = await witnessCalculator(wasm);
    const witness = await calculator.calculateWitness(input, true);
    assert.deepEqual(witness.slice(1, 4).map(String), [
        input.context, input.heirCommitment, input.payloadCommitment,
    ]);

    for (const field of ["heirSecret", "payloadSecret"]) {
        const incorrect = (BigInt(input[field]) + 1n).toString();
        await assert.rejects(calculator.calculateWitness({ ...input, [field]: incorrect }, true),
            /Assert Failed/);
    }
});
