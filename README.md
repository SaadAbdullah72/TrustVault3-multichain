# TrustVault — Multichain Decentralized Inheritance & Dead-Man's Switch

TrustVault is a non-custodial, multichain dead-man's-switch vault platform. Owners deposit native assets into an on-chain vault, set an inactivity timer and beneficiary, and send periodic heartbeats. If the owner goes silent past the deadline, anyone (or the beneficiary) can trigger `autoRelease` to transfer the funds to the beneficiary.

## Supported Blockchains

| Chain | Status | Smart Contract | Wallet |
| :--- | :--- | :--- | :--- |
| **Midnight Network** (Preview Testnet · Ledger 9) | Live | Compact `0.28` (`trustvault.compact`) | **1AM Wallet** (`window.midnight['1am']`) |
| **Algorand** (Testnet) | Live | PyTeal / AlgoKit | Pera / Defly |
| **Ethereum & 15+ EVM Chains** (Sepolia, Polygon, Base, Arbitrum, etc.) | Live | Solidity (`TrustVaultV2`) | MetaMask / Injected EVM |
| **Solana** (Testnet) | Live | Anchor / Rust | Phantom / Solflare |

## Midnight Network Integration (Ledger 9 + Selective Disclosure)

TrustVault integrates **Midnight Public Preview Testnet** with real on-chain ZK proofs and **selective disclosure**:
- **Public on-chain ledger**: `ownerCommitment`, `beneficiaryCommitment`, `deadline`, `released`, `totalDeposited`, `totalWithdrawn`.
- **Private off-chain witnesses**: `ownerSecret`, `beneficiaryAddress`, `beneficiarySalt` (Claim Key), and `lockSeconds`.
- **Selective disclosure**: The beneficiary's address is never stored on-chain; it is only disclosed during `autoRelease` to send the funds.
- **Endpoints**:
  - Preview Indexer (GraphQL v4): `https://indexer.preview.midnight.network/api/v4/graphql`
  - Preview Node RPC: `https://rpc.preview.midnight.network`
  - Local Proof Server: `http://127.0.0.1:6300`
- **Architecture**: Node-only proving dependencies stay in `projects/TrustVault-frontend/scripts/midnight-api.mjs` (mounted via Vite middleware at `/api/midnight/*`), keeping the browser bundle clean. The browser signs, balances, and submits transactions directly via the **1AM Wallet** extension.

## Getting Started

### Prerequisites
- Node.js `>= 20`
- For Midnight: Local Midnight Proof Server (`midnightntwrk/proof-server:9.0.2`) running on `http://127.0.0.1:6300` and the **1AM Wallet** Chrome extension.

### Run the Frontend
```bash
cd projects/TrustVault-frontend
npm install --ignore-scripts --no-audit --no-fund --legacy-peer-deps
npm run dev
```
Open `http://localhost:5173/`, select **Midnight** (or Algorand / EVM / Solana), connect your wallet, and create/manage vaults.

### Recompile Midnight Compact Contract (WSL)
```powershell
cd projects/TrustVault-frontend
npm run compact:compile
```
