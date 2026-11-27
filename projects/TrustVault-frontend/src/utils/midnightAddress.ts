/**
 * Minimal bech32m codec for Midnight addresses (mn_addr_<network>1..., 32-byte payload)
 * plus hex helpers. No dependencies so the browser bundle stays clean.
 */
const CHARSET = 'qpzry9x8gf2tvdw0s3jn54khce6mua7l'
const BECH32M_CONST = 0x2bc830a3

function polymod(values: number[]): number {
    const GEN = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3]
    let chk = 1
    for (const v of values) {
        const top = chk >>> 25
        chk = ((chk & 0x1ffffff) << 5) ^ v
        for (let i = 0; i < 5; i++) if ((top >>> i) & 1) chk ^= GEN[i]
    }
    return chk >>> 0
}

function hrpExpand(hrp: string): number[] {
    const out: number[] = []
    for (let i = 0; i < hrp.length; i++) out.push(hrp.charCodeAt(i) >> 5)
    out.push(0)
    for (let i = 0; i < hrp.length; i++) out.push(hrp.charCodeAt(i) & 31)
    return out
}

function convertBits(data: number[], from: number, to: number, pad: boolean): number[] {
    let acc = 0
    let bits = 0
    const out: number[] = []
    const maxv = (1 << to) - 1
    for (const v of data) {
        acc = (acc << from) | v
        bits += from
        while (bits >= to) {
            bits -= to
            out.push((acc >> bits) & maxv)
        }
        acc &= (1 << bits) - 1
    }
    if (pad) {
        if (bits > 0) out.push((acc << (to - bits)) & maxv)
    } else if (bits >= from || ((acc << (to - bits)) & maxv)) {
        throw new Error('Invalid bech32m padding')
    }
    return out
}

export function bytesToHex(bytes: Uint8Array): string {
    return Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('')
}

export function hexToBytes(hex: string): Uint8Array {
    const clean = hex.trim().replace(/^0x/i, '')
    if (!/^[0-9a-fA-F]*$/.test(clean) || clean.length % 2 !== 0) throw new Error('Invalid hex string')
    const out = new Uint8Array(clean.length / 2)
    for (let i = 0; i < out.length; i++) out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16)
    return out
}

export function decodeBech32m(addr: string): { hrp: string; data: Uint8Array } {
    const s = addr.trim().toLowerCase()
    const pos = s.lastIndexOf('1')
    if (pos < 1 || pos + 7 > s.length) throw new Error('Invalid Midnight address')
    const hrp = s.slice(0, pos)
    const values: number[] = []
    for (const ch of s.slice(pos + 1)) {
        const idx = CHARSET.indexOf(ch)
        if (idx < 0) throw new Error('Invalid Midnight address character')
        values.push(idx)
    }
    if (polymod([...hrpExpand(hrp), ...values]) !== BECH32M_CONST) throw new Error('Invalid Midnight address checksum')
    return { hrp, data: Uint8Array.from(convertBits(values.slice(0, -6), 5, 8, false)) }
}

export function encodeBech32m(hrp: string, data: Uint8Array): string {
    const values = convertBits(Array.from(data), 8, 5, true)
    const mod = polymod([...hrpExpand(hrp), ...values, 0, 0, 0, 0, 0, 0]) ^ BECH32M_CONST
    const checksum = Array.from({ length: 6 }, (_, i) => (mod >>> (5 * (5 - i))) & 31)
    return `${hrp}1${[...values, ...checksum].map(v => CHARSET[v]).join('')}`
}

/** Accepts an unshielded address (mn_addr_*) or 64-char hex; returns 32-byte hex. */
export function unshieldedAddressToHex(input: string): string {
    const v = input.trim()
    if (/^(0x)?[0-9a-fA-F]{64}$/.test(v)) return v.replace(/^0x/i, '').toLowerCase()
    const { hrp, data } = decodeBech32m(v)
    if (!hrp.startsWith('mn_addr')) throw new Error('Beneficiary must be an unshielded Midnight address (mn_addr_...)')
    if (data.length !== 32) throw new Error('Unexpected Midnight address length')
    return bytesToHex(data)
}

export function hexToUnshieldedAddress(hex: string, networkId = 'preview'): string {
    return encodeBech32m(`mn_addr_${networkId}`, hexToBytes(hex))
}
