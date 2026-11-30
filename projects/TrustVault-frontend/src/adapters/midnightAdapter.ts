/**
 * Midnight (Ledger 9, Public Preview Testnet) chain adapter.
 *
 * Browser side only: talks to the user's 1AM wallet extension (window.midnight['1am']) and to the
 * Vite/Node middleware (scripts/midnight-api.mjs) that holds the Node-only proving stack. Every
 * state-changing call is a real on-chain transaction: proven on the local proof server (6300),
 * balanced + signed + submitted by the 1AM wallet, then confirmed against the Preview indexer.
 */
import { ChainAdapter, VaultState, ClaimableVault } from './types'
import { ChainConfig } from '../config/chains'
import { saveVaultToRegistry, getVaultsByOwner, getVaultsByBeneficiary } from '../utils/supabase'
import { bytesToHex, hexToUnshieldedAddress, unshieldedAddressToHex } from '../utils/midnightAddress'

export interface MidnightTxRecord {
    kind: 'deploy' | 'deposit' | 'heartbeat' | 'withdraw' | 'autoRelease'
    txHash: string
    blockHeight?: number
    blockHash?: string
    at: number
}

export const MIDNIGHT_TX_EVENT = 'trustvault:midnight-tx'
const NETWORK_ID = 'preview'

export interface VaultMeta {
    lockDuration: number
    ownerSaltHex?: string
    beneficiaryHex: string
    beneficiarySaltHex: string
}

export function getMidnightTxHistory(contractAddress: string): MidnightTxRecord[] {
    try {
        return JSON.parse(localStorage.getItem(`trustvault_midnight_tx_${contractAddress}`) || '[]')
    } catch {
        return []
    }
}

function pushTx(contractAddress: string, rec: MidnightTxRecord) {
    const list = getMidnightTxHistory(contractAddress)
    list.unshift(rec)
    localStorage.setItem(`trustvault_midnight_tx_${contractAddress}`, JSON.stringify(list.slice(0, 50)))
    window.dispatchEvent(new CustomEvent(MIDNIGHT_TX_EVENT, { detail: { contractAddress } }))
}

const MIDNIGHT_API_BASE = (import.meta.env.VITE_MIDNIGHT_API_URL || '').replace(/\/$/, '')

async function api<T = any>(route: string, body: unknown): Promise<T> {
    const res = await fetch(`${MIDNIGHT_API_BASE}${route}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
    })
    let data: any
    try {
        data = await res.json()
    } catch {
        throw new Error(`Midnight API ${route} returned an invalid response (is the dev server running?)`)
    }
    if (!res.ok || data?.ok === false || data?.error) throw new Error(data?.error || `Midnight API error ${res.status}`)
    return data as T
}

/** "1.5" tNIGHT -> 1_500_000n atomic units, without float rounding. */
function toAtomic(amount: number, decimals: number): bigint {
    const [whole, frac = ''] = amount.toFixed(decimals).split('.')
    return BigInt(whole + frac.padEnd(decimals, '0').slice(0, decimals))
}

export class MidnightAdapter implements ChainAdapter {
    readonly chainType = 'midnight'
    private chain: ChainConfig
    private wallet: any = null
    private _address: string | null = null
    private _addressHex: string | null = null
    private _commitment: string | null = null
    /** Vaults the registry says name this wallet as beneficiary (the ledger itself only stores a commitment). */
    private claimable = new Set<string>()

    constructor(chain: ChainConfig) {
        this.chain = chain
    }

    // ============ Wallet ============

    async connect(): Promise<string> {
        const injected = (window as any).midnight?.['1am']
        if (!injected) throw new Error('1AM Wallet extension not found. Install 1AM and refresh the page.')
        this.wallet = await injected.connect(NETWORK_ID)
        const { unshieldedAddress } = await this.wallet.getUnshieldedAddress()
        this._address = String(unshieldedAddress)
        this._addressHex = unshieldedAddressToHex(this._address)
        this._commitment = null
        return this._address
    }

    async disconnect(): Promise<void> {
        try { await this.wallet?.disconnect?.() } catch { /* wallet may not support it */ }
        this.wallet = null
        this._address = null
        this._addressHex = null
        this._commitment = null
    }

    getActiveAddress(): string | null { return this._address }
    isConnected(): boolean { return !!this._address && !!this.wallet }

    // ============ Private owner secret (never leaves this machine except to the local prover) ============

    private ownerSecret(): string {
        if (!this._address) throw new Error('Connect your 1AM wallet first.')
        const key = `trustvault_midnight_owner_secret_${this._address}`
        let secret = localStorage.getItem(key)
        if (!secret) {
            secret = bytesToHex(crypto.getRandomValues(new Uint8Array(32)))
            localStorage.setItem(key, secret)
        }
        return secret
    }

    private async ownerCommitmentFor(ownerSaltHex: string): Promise<string> {
        const r = await api('/api/midnight/commitment', { ownerSecretHex: this.ownerSecret(), ownerSaltHex })
        return r.ownerCommitment
    }

    // ============ Transaction pipeline ============

    private requireWallet() {
        if (!this.wallet) throw new Error('Connect your 1AM wallet first.')
        return this.wallet
    }

    private async keys() {
        const w = this.requireWallet()
        const [addrs, config] = await Promise.all([w.getShieldedAddresses(), w.getConfiguration()])
        return {
            coinPublicKey: addrs.shieldedCoinPublicKey,
            encryptionPublicKey: addrs.shieldedEncryptionPublicKey,
            indexerUri: config?.indexerUri,
            indexerWsUri: config?.indexerWsUri,
        }
    }

    /** Balance + sign + submit via 1AM, then wait for the indexer to report the real tx hash. */
    private async submitAndConfirm(
        provenTxHex: string,
        contractAddress: string,
        kind: MidnightTxRecord['kind'],
        previousTxHash: string | null,
        onStatus?: (m: string) => void,
    ): Promise<string> {
        const w = this.requireWallet()
        onStatus?.('Approve fee balancing in your 1AM Wallet popup…')
        const { tx: balancedTxHex } = await w.balanceUnsealedTransaction(provenTxHex)
        onStatus?.('Submitting transaction to Midnight Preview via 1AM Wallet…')
        await w.submitTransaction(balancedTxHex)
        onStatus?.('Waiting for the Preview indexer to confirm the block…')
        const c = await api('/api/midnight/confirm', { contractAddress, networkId: NETWORK_ID, previousTxHash })
        pushTx(contractAddress, { kind, txHash: c.txHash, blockHeight: c.blockHeight, blockHash: c.blockHash, at: Date.now() })
        return c.txHash as string
    }

    private async latestTxHash(contractAddress: string): Promise<string | null> {
        const r = await api('/api/midnight/state', { contractAddress, networkId: NETWORK_ID }).catch(() => null)
        return r?.state?.latestAction?.txHash ?? null
    }

    private async call(
        circuit: 'heartbeat' | 'deposit' | 'withdraw' | 'autoRelease',
        contractAddress: string,
        extra: Record<string, unknown>,
        onStatus?: (m: string) => void,
    ): Promise<string> {
        const previous = await this.latestTxHash(contractAddress)
        onStatus?.(`Generating zero-knowledge proof for ${circuit} on the local proof server…`)
        const prep = await api('/api/midnight/prepare-call', {
            ...(await this.keys()),
            networkId: NETWORK_ID,
            circuit,
            contractAddress,
            ownerSecretHex: this.ownerSecret(),
            ...extra,
        })
        return this.submitAndConfirm(prep.provenTxHex, contractAddress, circuit, previous, onStatus)
    }

    // ============ Private per-vault data (selective disclosure) ============
    // Lock duration, beneficiary address and salt are NOT on the ledger — only hash commitments and the
    // deadline are. The owner keeps them here; the beneficiary receives the claim key out-of-band.

    getVaultMeta(vaultId: string): VaultMeta | null {
        try {
            return JSON.parse(localStorage.getItem(`trustvault_midnight_meta_${vaultId}`) || 'null')
        } catch {
            return null
        }
    }

    private setVaultMeta(vaultId: string, meta: VaultMeta) {
        localStorage.setItem(`trustvault_midnight_meta_${vaultId}`, JSON.stringify(meta))
    }

    /** Private witness values needed by a circuit, gathered from local vault meta. */
    private privateInputs(vaultId: string, circuit: string): Record<string, unknown> {
        const meta = this.getVaultMeta(vaultId)
        const base: Record<string, unknown> = {
            ownerSecretHex: this.ownerSecret(),
            ownerSaltHex: meta?.ownerSaltHex,
        }
        if (circuit === 'heartbeat') {
            if (!meta?.lockDuration) throw new Error('Lock duration for this vault is stored only on the owner\'s device.')
            base.lockSeconds = meta.lockDuration
        }
        if (circuit === 'autoRelease') {
            let saltHex = meta?.beneficiarySaltHex
            if (!saltHex) {
                saltHex = (window.prompt('Enter the private Claim Key the vault owner shared with you:') || '').trim()
                if (!/^[0-9a-fA-F]{64}$/.test(saltHex)) throw new Error('A valid 64-character Claim Key is required to release.')
            }
            base.beneficiaryHex = meta?.beneficiaryHex ?? this._addressHex
            base.beneficiarySaltHex = saltHex
        }
        return base
    }

    // ============ Vault Operations ============

    async createVault(
        beneficiary: string,
        lockDuration: number,
        depositAmount: number,
        onStatus?: (msg: string) => void,
        vaultName: string = 'Midnight Vault',
    ): Promise<string> {
        if (!this._address) throw new Error('Connect your 1AM wallet first.')
        const beneficiaryHex = unshieldedAddressToHex(beneficiary) // validates input
        const ownerSaltHex = bytesToHex(crypto.getRandomValues(new Uint8Array(32)))
        const beneficiarySaltHex = bytesToHex(crypto.getRandomValues(new Uint8Array(32)))
        const lock = Math.floor(lockDuration)
        onStatus?.('Step 1/2: Generating zero-knowledge deploy proof on the local proof server…')
        const prep = await api('/api/midnight/prepare-deploy', {
            ...(await this.keys()),
            networkId: NETWORK_ID,
            ownerSecretHex: this.ownerSecret(),
            ownerSaltHex,
            beneficiaryHex,
            beneficiarySaltHex,
            lockDuration: lock,
        })
        const contractAddress = prep.contractAddress as string
        // Persist private data BEFORE broadcasting so it can never be lost after a successful deploy.
        this.setVaultMeta(contractAddress, { lockDuration: lock, ownerSaltHex, beneficiaryHex, beneficiarySaltHex })
        await this.submitAndConfirm(prep.provenTxHex, contractAddress, 'deploy', null, onStatus)
        const benAddr = hexToUnshieldedAddress(beneficiaryHex, NETWORK_ID)
        this.saveVaultLocally(contractAddress)
        this.saveBeneficiaryVaultLocally(benAddr, contractAddress)
        await saveVaultToRegistry(contractAddress, benAddr, this._address, 'midnight', vaultName)

        if (depositAmount > 0) {
            onStatus?.('Step 2/2: Waiting for 1AM Wallet to settle before depositing tNIGHT…')
            await new Promise((r) => setTimeout(r, 3000))
            await this.deposit(contractAddress, depositAmount, onStatus)
        }
        return contractAddress
    }

    heartbeat(vaultId: string): Promise<string> {
        return this.call('heartbeat', vaultId, this.privateInputs(vaultId, 'heartbeat'))
    }

    deposit(vaultId: string, amount: number, onStatus?: (m: string) => void): Promise<string> {
        const atomic = toAtomic(amount, this.chain.nativeCurrency.decimals)
        if (atomic <= 0n) throw new Error('Deposit amount must be greater than zero.')
        return this.call('deposit', vaultId, { amount: atomic.toString() }, onStatus)
    }

    withdraw(vaultId: string, amount: number): Promise<string> {
        if (!this._addressHex) throw new Error('Connect your 1AM wallet first.')
        const atomic = toAtomic(amount, this.chain.nativeCurrency.decimals)
        if (atomic <= 0n) throw new Error('Withdraw amount must be greater than zero.')
        return this.call('withdraw', vaultId, { ...this.privateInputs(vaultId, 'withdraw'), amount: atomic.toString(), toHex: this._addressHex })
    }

    async autoRelease(vaultId: string): Promise<string> {
        const priv = this.privateInputs(vaultId, 'autoRelease')
        const hash = await this.call('autoRelease', vaultId, priv)
        if (!this.getVaultMeta(vaultId)) this.claimable.delete(vaultId)
        return hash
    }

    // ============ State Reading ============

    private async readState(vaultId: string) {
        const r = await api('/api/midnight/state', { contractAddress: vaultId, networkId: NETWORK_ID })
        return r.exists ? r.state : null
    }

    async fetchVaultState(vaultId: string): Promise<VaultState | null> {
        try {
            const s = await this.readState(vaultId)
            if (!s) return null
            const meta = this.getVaultMeta(vaultId)
            const mine = this._address && meta?.ownerSaltHex
                ? (await this.ownerCommitmentFor(meta.ownerSaltHex)) === s.ownerCommitment
                : false
            const deadline = Number(s.deadline)
            // Owner knows the private lock; everyone else only sees the public deadline.
            const lockDuration = mine && meta ? meta.lockDuration : 0
            let beneficiary = `commitment:${s.beneficiaryCommitment}`
            if (this._address) {
                if (this.claimable.has(vaultId)) beneficiary = this._address
                else if (meta) beneficiary = hexToUnshieldedAddress(meta.beneficiaryHex, NETWORK_ID)
            }
            return {
                owner: mine ? this._address! : s.ownerCommitment,
                beneficiary,
                lockDuration,
                lastHeartbeat: deadline - lockDuration,
                released: s.released,
                vaultId,
            }
        } catch (e) {
            console.error('[MidnightAdapter] fetchVaultState failed:', e)
            return null
        }
    }

    async getVaultBalance(vaultId: string): Promise<number> {
        try {
            const s = await this.readState(vaultId)
            if (!s) return 0
            const atomic = BigInt(s.totalDeposited) - BigInt(s.totalWithdrawn)
            return Number(atomic) / 10 ** this.chain.nativeCurrency.decimals
        } catch {
            return 0
        }
    }

    /** Midnight vaults are identified by their full 64-char contract address. */
    getVaultAddress(vaultId: string): string { return vaultId }

    // ============ Discovery ============

    async discoverVaults(address: string): Promise<string[]> {
        const ids = new Set<string>(this.getLocalVaults(address))
        try {
            const owned = await getVaultsByOwner(address)
            owned.filter(v => v.chain_type === 'midnight').forEach(v => ids.add(v.vault_id))
        } catch { /* registry optional */ }
        return Array.from(ids)
    }

    async discoverClaimableVaults(address: string): Promise<ClaimableVault[]> {
        const ids = new Set<string>([
            ...this.getLocalVaults(address),
            ...this.getLocalBeneficiaryVaults(address),
        ])
        const registryMine = new Set<string>(this.getLocalBeneficiaryVaults(address))
        try {
            const bens = await getVaultsByBeneficiary(address)
            bens.filter(v => v.chain_type === 'midnight').forEach(v => { ids.add(v.vault_id); registryMine.add(v.vault_id) })
        } catch { /* registry optional */ }
        const out: ClaimableVault[] = []
        for (const vaultId of ids) {
            const meta = this.getVaultMeta(vaultId)
            const fromRegistry = registryMine.has(vaultId)
            if (fromRegistry) this.claimable.add(vaultId)
            if (!fromRegistry && !(meta && meta.beneficiaryHex === this._addressHex)) continue
            const state = await this.fetchVaultState(vaultId)
            if (state) out.push({ vaultId, state })
        }
        return out
    }

    // ============ Local helpers ============

    private saveVaultLocally(contractAddress: string) {
        if (!this._address) return
        const key = `trustvault_midnight_vaults_${this._address}`
        const list = this.getLocalVaults(this._address)
        if (!list.includes(contractAddress)) {
            list.push(contractAddress)
            localStorage.setItem(key, JSON.stringify(list))
        }
    }

    private getLocalVaults(address: string): string[] {
        try {
            return JSON.parse(localStorage.getItem(`trustvault_midnight_vaults_${address}`) || '[]')
        } catch {
            return []
        }
    }

    private saveBeneficiaryVaultLocally(beneficiaryAddr: string, contractAddress: string) {
        const key = `trustvault_midnight_ben_${beneficiaryAddr.toLowerCase()}`
        const list = this.getLocalBeneficiaryVaults(beneficiaryAddr)
        if (!list.includes(contractAddress)) {
            list.push(contractAddress)
            localStorage.setItem(key, JSON.stringify(list))
        }
    }

    private getLocalBeneficiaryVaults(beneficiaryAddr: string): string[] {
        try {
            return JSON.parse(localStorage.getItem(`trustvault_midnight_ben_${beneficiaryAddr.toLowerCase()}`) || '[]')
        } catch {
            return []
        }
    }
}
