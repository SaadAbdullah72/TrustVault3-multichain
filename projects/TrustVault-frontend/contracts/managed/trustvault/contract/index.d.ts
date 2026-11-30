import type * as __compactRuntime from '@midnight-ntwrk/compact-runtime';

export type Witnesses<PS> = {
  ownerSecret(context: __compactRuntime.WitnessContext<Ledger, PS>): [PS, Uint8Array];
  ownerSalt(context: __compactRuntime.WitnessContext<Ledger, PS>): [PS, Uint8Array];
  beneficiaryAddress(context: __compactRuntime.WitnessContext<Ledger, PS>): [PS, Uint8Array];
  beneficiarySalt(context: __compactRuntime.WitnessContext<Ledger, PS>): [PS, Uint8Array];
  lockSeconds(context: __compactRuntime.WitnessContext<Ledger, PS>): [PS, bigint];
}

export type ImpureCircuits<PS> = {
  heartbeat(context: __compactRuntime.CircuitContext<PS>, now_0: bigint): Promise<__compactRuntime.CircuitResults<PS, []>>;
  deposit(context: __compactRuntime.CircuitContext<PS>, amount_0: bigint): Promise<__compactRuntime.CircuitResults<PS, []>>;
  withdraw(context: __compactRuntime.CircuitContext<PS>,
           amount_0: bigint,
           to_0: { bytes: Uint8Array }): Promise<__compactRuntime.CircuitResults<PS, []>>;
  autoRelease(context: __compactRuntime.CircuitContext<PS>): Promise<__compactRuntime.CircuitResults<PS, []>>;
}

export type ProvableCircuits<PS> = {
  heartbeat(context: __compactRuntime.CircuitContext<PS>, now_0: bigint): Promise<__compactRuntime.CircuitResults<PS, []>>;
  deposit(context: __compactRuntime.CircuitContext<PS>, amount_0: bigint): Promise<__compactRuntime.CircuitResults<PS, []>>;
  withdraw(context: __compactRuntime.CircuitContext<PS>,
           amount_0: bigint,
           to_0: { bytes: Uint8Array }): Promise<__compactRuntime.CircuitResults<PS, []>>;
  autoRelease(context: __compactRuntime.CircuitContext<PS>): Promise<__compactRuntime.CircuitResults<PS, []>>;
}

export type PureCircuits = {
  ownerHash(sk_0: Uint8Array, salt_0: Uint8Array): Uint8Array;
  beneficiaryHash(addr_0: Uint8Array, salt_0: Uint8Array): Uint8Array;
}

export type Circuits<PS> = {
  ownerHash(context: __compactRuntime.CircuitContext<PS>,
            sk_0: Uint8Array,
            salt_0: Uint8Array): Promise<__compactRuntime.CircuitResults<PS, Uint8Array>>;
  beneficiaryHash(context: __compactRuntime.CircuitContext<PS>,
                  addr_0: Uint8Array,
                  salt_0: Uint8Array): Promise<__compactRuntime.CircuitResults<PS, Uint8Array>>;
  heartbeat(context: __compactRuntime.CircuitContext<PS>, now_0: bigint): Promise<__compactRuntime.CircuitResults<PS, []>>;
  deposit(context: __compactRuntime.CircuitContext<PS>, amount_0: bigint): Promise<__compactRuntime.CircuitResults<PS, []>>;
  withdraw(context: __compactRuntime.CircuitContext<PS>,
           amount_0: bigint,
           to_0: { bytes: Uint8Array }): Promise<__compactRuntime.CircuitResults<PS, []>>;
  autoRelease(context: __compactRuntime.CircuitContext<PS>): Promise<__compactRuntime.CircuitResults<PS, []>>;
}

export type Ledger = {
  readonly ownerCommitment: Uint8Array;
  readonly beneficiaryCommitment: Uint8Array;
  readonly deadline: bigint;
  readonly released: boolean;
  readonly totalDeposited: bigint;
  readonly totalWithdrawn: bigint;
}

export declare class Contract<PS = any, W extends Witnesses<PS> = Witnesses<PS>> {
  witnesses: W;
  circuits: Circuits<PS>;
  impureCircuits: ImpureCircuits<PS>;
  provableCircuits: ProvableCircuits<PS>;
  constructor(witnesses: W);
  initialState(context: __compactRuntime.ConstructorContext<PS>,
               ownerCommit_0: Uint8Array,
               beneficiaryCommit_0: Uint8Array,
               firstDeadline_0: bigint): Promise<__compactRuntime.ConstructorResult<PS>>;
}

export declare function ledger(state: __compactRuntime.StateValue | __compactRuntime.ChargedState): Ledger;
export declare const pureCircuits: PureCircuits;
export declare const expectedVk: Record<string, string>;
export declare const circuitSignatures: __compactRuntime.CircuitSignatures;
export declare const declaredInterfaces: __compactRuntime.DeclaredInterfaces;
