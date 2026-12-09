import { p384 } from '@noble/curves/nist.js'
import { sha3_256 } from '@noble/hashes/sha3.js'
import { ml_kem768 } from '@noble/post-quantum/ml-kem.js'

/**
 * Key encapsulation mechanisms (KEMs) used for public-key key wrapping.
 *
 * - `mlkem768-p384`: Composite ML-KEM `id-MLKEM768-ECDH-P384-SHA3-256` from
 *   draft-ietf-lamps-pq-composite-kem-24 (ML-KEM-768 + ECDH P-384, SHA3-256 combiner).
 *   Every component is FIPS-approved (FIPS 203, SP 800-56A, SP 800-56C).
 *   Checked against the draft's official test vector (see docs/post-quantum/format.md).
 *
 *   publicKey  = mlkemPK (1184) || P-384 uncompressed point (97)              = 1281 bytes
 *   privateKey = mlkemSeed d||z (64) || ECPrivateKey DER, no publicKey (64)   = 128 bytes
 *   ciphertext = mlkemCT (1088) || ephemeral P-384 uncompressed point (97)    = 1185 bytes
 *   sharedSecret = SHA3-256(mlkemSS || Z || tradCT || tradPK || "MLKEM768-P384") = 32 bytes
 *
 * Pure JS (noble) backs both the Node and WebCrypto function services, because WebCrypto has
 * no reliable ML-KEM support yet. Randomness is passed in by the caller so each platform keeps
 * using its own RNG.
 */
export type KemAlgorithm = 'mlkem768-p384'

const MLKEM_PK_LEN = 1184
const MLKEM_CT_LEN = 1088
const MLKEM_SEED_LEN = 64
const MLKEM_MSG_LEN = 32
const EC_SCALAR_LEN = 48
const EC_POINT_LEN = 97 // 0x04 || X || Y
const EC_SEED_LEN = 72 // reduced mod n by noble (FIPS 186-5 A.4.1 style)
const LABEL = new TextEncoder().encode('MLKEM768-P384')

// RFC 5915 ECPrivateKey for secp384r1 with the publicKey field omitted:
// SEQUENCE { INTEGER 1, OCTET STRING (48), [0] OID 1.3.132.0.34 }
const EC_DER_PREFIX = new Uint8Array([0x30, 0x3e, 0x02, 0x01, 0x01, 0x04, 0x30])
const EC_DER_SUFFIX = new Uint8Array([0xa0, 0x07, 0x06, 0x05, 0x2b, 0x81, 0x04, 0x00, 0x22])
const EC_DER_LEN = EC_DER_PREFIX.length + EC_SCALAR_LEN + EC_DER_SUFFIX.length // 64

const PUBLIC_KEY_LEN = MLKEM_PK_LEN + EC_POINT_LEN
const PRIVATE_KEY_LEN = MLKEM_SEED_LEN + EC_DER_LEN
const CIPHERTEXT_LEN = MLKEM_CT_LEN + EC_POINT_LEN

function checkAlgorithm(algorithm: KemAlgorithm) {
  if (algorithm !== 'mlkem768-p384') {
    throw new Error('Unsupported KEM algorithm: ' + algorithm)
  }
}

function checkLength(name: string, bytes: Uint8Array, expected: number) {
  if (bytes.byteLength !== expected) {
    throw new Error(`Invalid ${name} length: expected ${expected}, got ${bytes.byteLength}.`)
  }
}

function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.byteLength, 0))
  let offset = 0
  for (const p of parts) {
    out.set(p, offset)
    offset += p.byteLength
  }
  return out
}

function toBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.slice().buffer as ArrayBuffer
}

function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.byteLength !== b.byteLength) {
    return false
  }
  let diff = 0
  for (let i = 0; i < a.byteLength; i++) {
    diff |= a[i] ^ b[i]
  }
  return diff === 0
}

function encodeEcPrivateKey(scalar: Uint8Array): Uint8Array {
  checkLength('P-384 private key', scalar, EC_SCALAR_LEN)
  return concat(EC_DER_PREFIX, scalar, EC_DER_SUFFIX)
}

function decodeEcPrivateKey(der: Uint8Array): Uint8Array {
  checkLength('ECPrivateKey', der, EC_DER_LEN)
  const prefix = der.subarray(0, EC_DER_PREFIX.length)
  const suffix = der.subarray(EC_DER_LEN - EC_DER_SUFFIX.length)
  if (!bytesEqual(prefix, EC_DER_PREFIX) || !bytesEqual(suffix, EC_DER_SUFFIX)) {
    throw new Error('Invalid ECPrivateKey encoding.')
  }
  return der.slice(EC_DER_PREFIX.length, EC_DER_PREFIX.length + EC_SCALAR_LEN)
}

function checkEcPoint(name: string, point: Uint8Array) {
  checkLength(name, point, EC_POINT_LEN)
  if (point[0] !== 0x04) {
    throw new Error(`Invalid ${name}: must be an uncompressed point.`)
  }
}

// SP 800-56A ECC CDH: Z is the x-coordinate of the shared point. noble validates the point.
function ecdh(secretKey: Uint8Array, publicPoint: Uint8Array): Uint8Array {
  const shared = p384.getSharedSecret(secretKey, publicPoint, true)
  const z = shared.slice(1)
  shared.fill(0)
  return z
}

function combine(
  mlkemSS: Uint8Array,
  tradSS: Uint8Array,
  tradCT: Uint8Array,
  tradPK: Uint8Array
): Uint8Array {
  const input = concat(mlkemSS, tradSS, tradCT, tradPK, LABEL)
  const ss = sha3_256(input)
  input.fill(0)
  return ss
}

function splitPrivateKey(privateKey: ArrayBuffer) {
  const sk = new Uint8Array(privateKey)
  checkLength('private key', sk, PRIVATE_KEY_LEN)
  const mlkemSeed = sk.slice(0, MLKEM_SEED_LEN)
  const ecSecret = decodeEcPrivateKey(sk.subarray(MLKEM_SEED_LEN))
  return { mlkemSeed, ecSecret }
}

export const KemUtils = {
  keyGenRandomnessLength(algorithm: KemAlgorithm): number {
    checkAlgorithm(algorithm)
    return MLKEM_SEED_LEN + EC_SEED_LEN
  },

  encapsulationRandomnessLength(algorithm: KemAlgorithm): number {
    checkAlgorithm(algorithm)
    return MLKEM_MSG_LEN + EC_SEED_LEN
  },

  /** Returns `[publicKey, privateKey]`, matching the order of `rsaGenerateKeyPair`. */
  generateKeyPair(algorithm: KemAlgorithm, randomness: ArrayBuffer): [ArrayBuffer, ArrayBuffer] {
    checkAlgorithm(algorithm)
    const rand = new Uint8Array(randomness)
    checkLength('key generation randomness', rand, MLKEM_SEED_LEN + EC_SEED_LEN)

    const mlkemSeed = rand.slice(0, MLKEM_SEED_LEN)
    const mlkem = ml_kem768.keygen(mlkemSeed)
    const ecSecret = p384.utils.randomSecretKey(rand.slice(MLKEM_SEED_LEN))
    const ecPublic = p384.getPublicKey(ecSecret, false)

    const publicKey = concat(mlkem.publicKey, ecPublic)
    const privateKey = concat(mlkemSeed, encodeEcPrivateKey(ecSecret))
    mlkem.secretKey.fill(0)
    mlkemSeed.fill(0)
    ecSecret.fill(0)
    return [toBuffer(publicKey), toBuffer(privateKey)]
  },

  extractPublicKey(algorithm: KemAlgorithm, privateKey: ArrayBuffer): ArrayBuffer {
    checkAlgorithm(algorithm)
    const { mlkemSeed, ecSecret } = splitPrivateKey(privateKey)
    const mlkem = ml_kem768.keygen(mlkemSeed)
    const publicKey = concat(mlkem.publicKey, p384.getPublicKey(ecSecret, false))
    mlkem.secretKey.fill(0)
    mlkemSeed.fill(0)
    ecSecret.fill(0)
    return toBuffer(publicKey)
  },

  /** Returns `[encapsulatedKey, sharedSecret]`. */
  encapsulate(
    algorithm: KemAlgorithm,
    publicKey: ArrayBuffer,
    randomness: ArrayBuffer
  ): [ArrayBuffer, ArrayBuffer] {
    checkAlgorithm(algorithm)
    const pk = new Uint8Array(publicKey)
    const rand = new Uint8Array(randomness)
    checkLength('public key', pk, PUBLIC_KEY_LEN)
    checkLength('encapsulation randomness', rand, MLKEM_MSG_LEN + EC_SEED_LEN)

    const mlkemPK = pk.subarray(0, MLKEM_PK_LEN)
    const tradPK = pk.subarray(MLKEM_PK_LEN)
    checkEcPoint('P-384 public key', tradPK)

    const mlkem = ml_kem768.encapsulate(mlkemPK, rand.slice(0, MLKEM_MSG_LEN))
    const ephSecret = p384.utils.randomSecretKey(rand.slice(MLKEM_MSG_LEN))
    const tradCT = p384.getPublicKey(ephSecret, false)
    const tradSS = ecdh(ephSecret, tradPK)

    const sharedSecret = combine(mlkem.sharedSecret, tradSS, tradCT, tradPK)
    const ciphertext = concat(mlkem.cipherText, tradCT)
    mlkem.sharedSecret.fill(0)
    tradSS.fill(0)
    ephSecret.fill(0)
    rand.fill(0)
    return [toBuffer(ciphertext), toBuffer(sharedSecret)]
  },

  decapsulate(
    algorithm: KemAlgorithm,
    encapsulatedKey: ArrayBuffer,
    privateKey: ArrayBuffer
  ): ArrayBuffer {
    checkAlgorithm(algorithm)
    const ct = new Uint8Array(encapsulatedKey)
    checkLength('encapsulated key', ct, CIPHERTEXT_LEN)
    const mlkemCT = ct.subarray(0, MLKEM_CT_LEN)
    const tradCT = ct.subarray(MLKEM_CT_LEN)
    checkEcPoint('P-384 ciphertext', tradCT)

    const { mlkemSeed, ecSecret } = splitPrivateKey(privateKey)
    const mlkem = ml_kem768.keygen(mlkemSeed)
    const tradPK = p384.getPublicKey(ecSecret, false)
    const mlkemSS = ml_kem768.decapsulate(mlkemCT, mlkem.secretKey)
    const tradSS = ecdh(ecSecret, tradCT)

    const sharedSecret = combine(mlkemSS, tradSS, tradCT, tradPK)
    mlkem.secretKey.fill(0)
    mlkemSeed.fill(0)
    ecSecret.fill(0)
    mlkemSS.fill(0)
    tradSS.fill(0)
    return toBuffer(sharedSecret)
  }
}
