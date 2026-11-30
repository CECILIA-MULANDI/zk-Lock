pragma circom 2.2.1;
include "circomlib/circuits/poseidon.circom";

template HeirClaim() {
    signal input context;
    signal input heirCommitment;
    signal input payloadCommitment;
    signal input heirSecret;
    signal input payloadSecret;

    component heir = Poseidon(1);
    heir.inputs[0] <== heirSecret;
    heir.out === heirCommitment;

    component payload = Poseidon(1);
    payload.inputs[0] <== payloadSecret;
    payload.out === payloadCommitment;

    // zk-lock-bound checks this public signal against the spending transaction.
    signal contextSquared;
    contextSquared <== context * context;
}

component main {public [context, heirCommitment, payloadCommitment]} = HeirClaim();
