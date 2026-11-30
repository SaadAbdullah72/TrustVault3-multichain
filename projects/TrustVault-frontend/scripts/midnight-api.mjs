/**
 * midnight-api.mjs
 * Node-only Midnight (Ledger 9) middleware for TrustVault. Mounted by vite.config.ts.
 *
 * The browser never bundles the Midnight proving stack. It sends the 1AM wallet's public
 * keys + vault parameters here; we build the unproven deploy/call tx, prove it against the
 * local proof server (127.0.0.1:6300) and return the proven tx hex. The browser then
 * balances, signs and broadcasts it through the user's 1AM wallet extension.
 *
 * Network: Midnight Public Preview (no local node / indexer).
 */
import path from 'path'
import { fileURLToPath, pathToFileURL } from 'url'
import {
  createLedger9UnprovenDeployTx,
  createLedger9UnprovenCallTx,
} from '@midnight-ntwrk/midnight-js-contracts'
import { NodeZkConfigProvider } from '@midnight-ntwrk/midnight-js-node-zk-config-provider'
import { httpClientProofProvider } from '@midnight-ntwrk/midnight-js-http-client-proof-provider'
import { indexerPublicDataProvider } from '@midnight-ntwrk/midnight-js-indexer-public-data-provider'
import * as runtime from '@midnight-ntwrk/compact-runtime'
import { sampleSigningKey } from '@midnight-ntwrk/midnight-js-protocol/v9/compact-runtime'
import {
  deserializeLedger9CompactContractState,
  parseCoinPublicKeyToHex,
  parseEncPublicKeyToHex,
  toHex,
} from '@midnight-ntwrk/midnight-js-utils'
import * as CompiledContract from '@midnight-ntwrk/compact-js/effect/CompiledContract'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT_DIR = path.resolve(__dirname, '..')
// Root of the compiler output (compiler/, contract/, keys/, zkir/) — NOT the /contract subfolder.
const MANAGED_DIR = path.resolve(ROOT_DIR, 'contracts/managed/trustvault')
const CONTRACT_DIR = path.resolve(MANAGED_DIR, 'contract')

const PROOF_SERVER_URL = process.env.MIDNIGHT_PROOF_SERVER_URL || 'http://127.0.0.1:6300'
const PREVIEW = {
  networkId: 'preview',
  indexerHttp: 'https://indexer.preview.midnight.network/api/v4/graphql',
  indexerWs: 'wss://indexer.preview.midnight.network/api/v4/graphql/ws',
  nodeHttp: 'https://rpc.preview.midnight.network',
}

const HEX32 = /^[0-9a-fA-F]{64}$/

// ── helpers ────────────────────────────────────────────────────────────
async function readBodyJson(req) {
  const chunks = []
  for await (const chunk of req) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))
  return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')
}

function send(res, status, body) {
  res.setHeader('Content-Type', 'application/json')
  res.statusCode = status
  res.end(JSON.stringify(body, (_k, v) => (typeof v === 'bigint' ? v.toString() : v)))
}

function fail(res, err, status = 500) {
  send(res, status, { ok: false, error: err instanceof Error ? err.message : String(err) })
}

function hexToBytes(hex) {
  if (!HEX32.test(hex)) throw new Error('Expected a 32-byte hex string (64 hex chars)')
  return Uint8Array.from(Buffer.from(hex, 'hex'))
}

const bytesToHex = (b) => Buffer.from(b).toString('hex')

function endpoints(networkId = 'preview') {
  if (networkId !== 'preview') throw new Error(`Unsupported Midnight network "${networkId}". Only "preview" is enabled.`)
  return PREVIEW
}

async function gql(indexerHttp, query, variables = {}) {
  const res = await fetch(indexerHttp, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ query, variables }),
  })
  const json = await res.json()
  if (json.errors?.length) throw new Error(`Indexer: ${json.errors[0].message}`)
  return json.data
}

/** Latest preview block time in whole seconds (indexer may report ms). */
async function latestBlockSeconds(indexerHttp) {
  const data = await gql(indexerHttp, `query { block { height timestamp } }`)
  let ts = Number(data?.block?.timestamp)
  if (!Number.isFinite(ts)) throw new Error('Indexer returned no latest block timestamp')
  if (ts > 1e11) ts = Math.floor(ts / 1000)
  return BigInt(ts)
}

/**
 * Private witness values (owner secret, beneficiary address/salt, lock duration) are supplied
 * per request and only ever used to build the ZK proof; they are never written to the ledger.
 */
async function loadContract(priv = {}) {
  const mod = await import(pathToFileURL(path.join(CONTRACT_DIR, 'index.js')).href)
  const { Contract, ledger, pureCircuits } = mod
  const zero = new Uint8Array(32)
  const ownerSecret = priv.ownerSecretHex ? hexToBytes(priv.ownerSecretHex) : zero
  const oSalt = priv.ownerSaltHex ? hexToBytes(priv.ownerSaltHex) : zero
  const benAddr = priv.beneficiaryHex ? hexToBytes(priv.beneficiaryHex) : zero
  const benSalt = priv.beneficiarySaltHex ? hexToBytes(priv.beneficiarySaltHex) : zero
  const lock = priv.lockSeconds != null ? BigInt(priv.lockSeconds) : 0n
  const compiled = CompiledContract.make('trustvault', Contract).pipe(
    CompiledContract.withWitnesses({
      ownerSecret: (_ctx) => [undefined, ownerSecret],
      ownerSalt: (_ctx) => [undefined, oSalt],
      beneficiaryAddress: (_ctx) => [undefined, benAddr],
      beneficiarySalt: (_ctx) => [undefined, benSalt],
      lockSeconds: (_ctx) => [undefined, lock],
    }),
    CompiledContract.withCompiledFileAssets(MANAGED_DIR),
  )
  return { compiled, ledger, pureCircuits }
}

/** Commitments use the contract's own exported pure circuits, so they always match on-chain checks. */
async function commitments({ ownerSecretHex, ownerSaltHex, beneficiaryHex, beneficiarySaltHex }) {
  const { pureCircuits } = await loadContract()
  return {
    ownerCommitment:
      ownerSecretHex && ownerSaltHex
        ? pureCircuits.ownerHash(hexToBytes(ownerSecretHex), hexToBytes(ownerSaltHex))
        : null,
    beneficiaryCommitment:
      beneficiaryHex && beneficiarySaltHex
        ? pureCircuits.beneficiaryHash(hexToBytes(beneficiaryHex), hexToBytes(beneficiarySaltHex))
        : null,
  }
}

function buildProviders({ coinPublicKey, encryptionPublicKey, networkId = 'preview', indexerUri, indexerWsUri }) {
  const ep = endpoints(networkId)
  if (!coinPublicKey || !encryptionPublicKey) {
    throw new Error('Missing 1AM wallet shielded coin/encryption public keys.')
  }
  const zkConfigProvider = new NodeZkConfigProvider(MANAGED_DIR)
  const proofProvider = httpClientProofProvider({ url: PROOF_SERVER_URL, zkConfigProvider })
  const publicDataProvider = indexerPublicDataProvider(indexerUri || ep.indexerHttp, indexerWsUri || ep.indexerWs)
  const coinHex = parseCoinPublicKeyToHex(coinPublicKey, ep.networkId)
  const encHex = parseEncPublicKeyToHex(encryptionPublicKey, ep.networkId)
  return {
    zkConfigProvider,
    proofProvider,
    publicDataProvider,
    walletProvider: {
      getCoinPublicKey: () => coinHex,
      getEncryptionPublicKey: () => encHex,
    },
    config: { networkId: ep.networkId, ttlSeconds: 3600 },
  }
}

async function readLedger(contractAddress, networkId = 'preview') {
  const ep = endpoints(networkId)
  const { ledger } = await loadContract()
  const pdp = indexerPublicDataProvider(ep.indexerHttp, ep.indexerWs)
  const read = await pdp.queryContractState(contractAddress)
  if (!read) return null
  const decoded = read.contractState.deserialize({
    v9: { deserialize: (bytes) => deserializeLedger9CompactContractState(bytes, { caller: 'trustvault:state' }) },
  })
  const view = ledger(decoded.data)

  const data = await gql(
    ep.indexerHttp,
    `query($addr: HexEncoded!) {
      contractAction(address: $addr) {
        __typename
        address
        transaction { hash protocolVersion block { height hash timestamp } }
      }
    }`,
    { addr: contractAddress },
  )
  const a = data?.contractAction
  return {
    ownerCommitment: bytesToHex(view.ownerCommitment),
    beneficiaryCommitment: bytesToHex(view.beneficiaryCommitment),
    deadline: view.deadline.toString(),
    released: Boolean(view.released),
    totalDeposited: view.totalDeposited.toString(),
    totalWithdrawn: view.totalWithdrawn.toString(),
    latestAction: a
      ? {
          type: a.__typename,
          txHash: a.transaction?.hash,
          protocolVersion: a.transaction?.protocolVersion,
          blockHeight: a.transaction?.block?.height,
          blockHash: a.transaction?.block?.hash,
          timestamp: a.transaction?.block?.timestamp,
        }
      : null,
  }
}

function requirePost(req, res) {
  if (req.method !== 'POST') {
    send(res, 405, { ok: false, error: 'Method not allowed' })
    return false
  }
  return true
}

function parseUint(v, label) {
  if (typeof v === 'bigint') return v
  if (typeof v === 'number' && Number.isSafeInteger(v) && v >= 0) return BigInt(v)
  if (typeof v === 'string' && /^\d+$/.test(v)) return BigInt(v)
  throw new Error(`${label} must be a non-negative integer`)
}

// ── handlers ───────────────────────────────────────────────────────────

/** POST { ownerSecretHex?, beneficiaryHex?, beneficiarySaltHex? } -> commitments (to compare with ledger). */
export async function handleCommitment(req, res) {
  if (!requirePost(req, res)) return
  try {
    const c = await commitments(await readBodyJson(req))
    send(res, 200, {
      ok: true,
      ownerCommitment: c.ownerCommitment ? bytesToHex(c.ownerCommitment) : null,
      beneficiaryCommitment: c.beneficiaryCommitment ? bytesToHex(c.beneficiaryCommitment) : null,
    })
  } catch (err) {
    fail(res, err, 400)
  }
}

/** POST { contractAddress, networkId } -> decoded public ledger + latest on-chain action. */
export async function handleState(req, res) {
  if (!requirePost(req, res)) return
  try {
    const { contractAddress, networkId = 'preview' } = await readBodyJson(req)
    if (!HEX32.test(contractAddress || '')) throw new Error('contractAddress must be a 64-char hex string')
    const state = await readLedger(contractAddress, networkId)
    send(res, 200, { ok: true, exists: Boolean(state), state })
  } catch (err) {
    fail(res, err)
  }
}

/** POST -> proven deploy tx for the 1AM wallet to balance + submit. */
export async function handlePrepareDeploy(req, res) {
  if (!requirePost(req, res)) return
  try {
    const body = await readBodyJson(req)
    const { lockDuration, networkId = 'preview' } = body
    const providers = buildProviders(body)
    const lock = parseUint(lockDuration, 'lockDuration')
    if (lock <= 0n) throw new Error('lockDuration must be greater than zero')
    const startTime = await latestBlockSeconds(endpoints(networkId).indexerHttp)
    const c = await commitments(body)
    if (!c.ownerCommitment || !c.beneficiaryCommitment) throw new Error('ownerSecretHex, beneficiaryHex and beneficiarySaltHex are required')
    const { compiled } = await loadContract({ ...body, lockSeconds: lock })

    const unproven = await createLedger9UnprovenDeployTx(providers, {
      compiledContract: compiled,
      signingKey: sampleSigningKey(),
      args: [c.ownerCommitment, c.beneficiaryCommitment, startTime + lock],
    })
    const provenTx = await providers.proofProvider.proveTx(unproven.private.unprovenTx)
    send(res, 200, {
      ok: true,
      networkId,
      contractAddress: unproven.public.contractAddress,
      provenTxHex: toHex(provenTx.serialize()),
    })
  } catch (err) {
    fail(res, err)
  }
}

/**
 * POST { circuit: heartbeat|deposit|withdraw|autoRelease, contractAddress, ownerSecretHex, ... }
 * -> proven call tx.
 */
export async function handlePrepareCall(req, res) {
  if (!requirePost(req, res)) return
  try {
    const body = await readBodyJson(req)
    const { circuit, contractAddress, networkId = 'preview' } = body
    if (!HEX32.test(contractAddress || '')) throw new Error('contractAddress must be a 64-char hex string')
    const providers = buildProviders(body)
    if (circuit === 'heartbeat' && body.lockSeconds == null) throw new Error('lockSeconds (private) is required for heartbeat')
    if (circuit === 'autoRelease' && (!body.beneficiaryHex || !body.beneficiarySaltHex)) {
      throw new Error('Beneficiary address and claim key are required to release')
    }
    const { compiled } = await loadContract(body)

    let args = []
    switch (circuit) {
      case 'heartbeat':
        args = [await latestBlockSeconds(endpoints(networkId).indexerHttp)]
        break
      case 'deposit':
        args = [parseUint(body.amount, 'amount')]
        break
      case 'withdraw':
        args = [parseUint(body.amount, 'amount'), { bytes: hexToBytes(body.toHex) }]
        break
      case 'autoRelease':
        args = []
        break
      default:
        throw new Error(`Unknown circuit "${circuit}"`)
    }

    const unprovenCall = await createLedger9UnprovenCallTx(providers, {
      compiledContract: compiled,
      circuitId: circuit,
      contractAddress,
      args,
    })
    const provenTx = await providers.proofProvider.proveTx(unprovenCall.private.unprovenTx)
    send(res, 200, { ok: true, networkId, contractAddress, circuit, provenTxHex: toHex(provenTx.serialize()) })
  } catch (err) {
    fail(res, err)
  }
}

/**
 * POST { contractAddress, previousTxHash?, timeoutMs? } -> polls the Preview indexer until a new
 * contract action (different from previousTxHash) is indexed, then returns real hash/block data.
 */
export async function handleConfirm(req, res) {
  if (!requirePost(req, res)) return
  try {
    const { contractAddress, networkId = 'preview', previousTxHash = null, timeoutMs = 120000 } = await readBodyJson(req)
    if (!HEX32.test(contractAddress || '')) throw new Error('contractAddress must be a 64-char hex string')
    const deadline = Date.now() + Math.min(Number(timeoutMs) || 120000, 300000)
    let state = null
    while (Date.now() < deadline) {
      try {
        const candidate = await readLedger(contractAddress, networkId)
        const hash = candidate?.latestAction?.txHash
        if (hash && hash !== previousTxHash) {
          state = candidate
          break
        }
      } catch {
        // indexer still catching up
      }
      await new Promise((r) => setTimeout(r, 2000))
    }
    if (!state) {
      send(res, 504, { ok: false, error: 'Transaction was submitted but has not been indexed on Preview yet. Check again shortly.' })
      return
    }
    send(res, 200, { ok: true, networkId, contractAddress, ...state.latestAction, state })
  } catch (err) {
    fail(res, err)
  }
}

/** GET ?tx=<hash>|contract=<addr> -> live indexer lookup, JSON (format=json) or small HTML page. */
export async function handleExplorer(req, res) {
  try {
    const url = new URL(req.url || '/', 'http://localhost')
    const tx = url.searchParams.get('tx')
    const contract = url.searchParams.get('contract')
    const ep = endpoints(url.searchParams.get('network') || 'preview')
    let txDetails = null
    if (tx) {
      if (!HEX32.test(tx)) throw new Error('tx must be a 64-char hex hash')
      const d = await gql(
        ep.indexerHttp,
        `query($hash: HexEncoded!) {
          transactions(offset: { hash: $hash }) {
            hash protocolVersion
            block { height hash timestamp }
            contractActions { __typename address }
          }
        }`,
        { hash: tx },
      )
      txDetails = d?.transactions?.[0] ?? null
    }
    const ledgerState = contract ? await readLedger(contract, ep.networkId) : null
    const payload = { ok: true, network: 'preview', indexer: ep.indexerHttp, tx: txDetails, contract: contract ?? null, ledger: ledgerState }
    if (url.searchParams.get('format') === 'json') return send(res, 200, payload)
    const esc = (s) => String(s).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c])
    res.setHeader('Content-Type', 'text/html; charset=utf-8')
    res.statusCode = 200
    res.end(`<!doctype html><meta charset="utf-8"><title>Midnight Preview Explorer</title>
<body style="background:#070b16;color:#eef2ff;font:14px ui-monospace,Consolas,monospace;padding:32px">
<h2>Midnight Preview — live indexer data</h2><p>Source: ${esc(ep.indexer ?? ep.indexerHttp)}</p>
<pre style="white-space:pre-wrap;word-break:break-all">${esc(JSON.stringify(payload, null, 2))}</pre></body>`)
  } catch (err) {
    fail(res, err)
  }
}
