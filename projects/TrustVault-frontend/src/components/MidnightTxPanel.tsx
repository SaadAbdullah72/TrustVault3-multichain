import React, { useEffect, useState } from 'react'
import { Copy, ExternalLink } from 'lucide-react'
import { getMidnightTxHistory, MIDNIGHT_TX_EVENT, MidnightTxRecord } from '../adapters/midnightAdapter'

const API_BASE = (import.meta.env.VITE_MIDNIGHT_API_URL || '').replace(/\/$/, '')

const explorerTx = (hash: string, contract: string) =>
    `${API_BASE}/api/midnight/explorer?network=preview&tx=${hash}&contract=${contract}`

const mono: React.CSSProperties = {
    fontFamily: "'JetBrains Mono', monospace",
    fontSize: '12px',
    wordBreak: 'break-all',
    color: '#e2e8f0',
}

const CopyBtn = ({ text }: { text: string }) => (
    <button
        title="Copy"
        onClick={() => navigator.clipboard.writeText(text)}
        style={{ background: 'transparent', border: 'none', cursor: 'pointer', color: '#94a3b8', padding: 2 }}
    >
        <Copy size={14} />
    </button>
)

/** Full (never truncated) Midnight contract address + on-chain transaction hashes with live verify links. */
export const MidnightTxPanel: React.FC<{ vaultId: string }> = ({ vaultId }) => {
    const [txs, setTxs] = useState<MidnightTxRecord[]>(() => getMidnightTxHistory(vaultId))
    const meta = (() => {
        try { return JSON.parse(localStorage.getItem(`trustvault_midnight_meta_${vaultId}`) || 'null') } catch { return null }
    })()

    useEffect(() => {
        setTxs(getMidnightTxHistory(vaultId))
        const onTx = () => setTxs(getMidnightTxHistory(vaultId))
        window.addEventListener(MIDNIGHT_TX_EVENT, onTx)
        return () => window.removeEventListener(MIDNIGHT_TX_EVENT, onTx)
    }, [vaultId])

    return (
        <div style={{ padding: '12px 20px', background: '#0b1524', borderBottom: '1px solid rgba(167,139,250,0.25)' }}>
            <div style={{ fontSize: 11, fontWeight: 800, color: '#A78BFA', letterSpacing: 1, marginBottom: 6 }}>
                MIDNIGHT PREVIEW · LEDGER 9
            </div>
            <div style={{ display: 'flex', alignItems: 'flex-start', gap: 6, marginBottom: 6 }}>
                <span style={{ fontSize: 11, color: '#94a3b8', minWidth: 110 }}>Contract Address</span>
                <a href={`${API_BASE}/api/midnight/explorer?network=preview&contract=${vaultId}`} target="_blank" rel="noreferrer" style={{ ...mono, color: '#A78BFA' }}>
                    {vaultId}
                </a>
                <CopyBtn text={vaultId} />
            </div>
            {meta && (
                <div style={{ display: 'flex', alignItems: 'flex-start', gap: 6, marginBottom: 6 }}>
                    <span style={{ fontSize: 11, color: '#94a3b8', minWidth: 110 }}>Claim Key (private)</span>
                    <span style={{ ...mono, color: '#fbbf24' }}>{meta.beneficiarySaltHex}</span>
                    <CopyBtn text={meta.beneficiarySaltHex} />
                </div>
            )}
            <div style={{ fontSize: 10, color: '#64748b', marginBottom: 6 }}>
                Selective disclosure: the ledger holds only per-vault hash commitments and the release deadline.
                Beneficiary address, Claim Key and owner secret stay private; share the Claim Key with the beneficiary off-chain.
            </div>
            {txs.length === 0 && <div style={{ fontSize: 11, color: '#64748b' }}>No transactions recorded in this browser yet.</div>}
            {txs.map(t => (
                <div key={t.txHash} style={{ display: 'flex', alignItems: 'flex-start', gap: 6, marginBottom: 4 }}>
                    <span style={{ fontSize: 11, color: '#94a3b8', minWidth: 110, textTransform: 'capitalize' }}>
                        {t.kind}{t.blockHeight != null ? ` · #${t.blockHeight}` : ''}
                    </span>
                    <a href={explorerTx(t.txHash, vaultId)} target="_blank" rel="noreferrer" style={{ ...mono, color: '#38bdf8' }}>
                        {t.txHash}
                    </a>
                    <CopyBtn text={t.txHash} />
                    <a href={explorerTx(t.txHash, vaultId)} target="_blank" rel="noreferrer" title="Verify on indexer" style={{ color: '#94a3b8' }}>
                        <ExternalLink size={14} />
                    </a>
                </div>
            ))}
        </div>
    )
}
