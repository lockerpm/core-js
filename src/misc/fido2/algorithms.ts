import { Fido2AlgorithmIdentifier } from '../../abstractions/fido2Authenticator.service'
import { Fido2CredentialView } from '../../models/view/fido2CredentialView'
import { Utils } from './common'
import { p1363ToDer } from './ecdsa-utils'
import { Fido2Utils } from './fido2-utils'

/**
 * A new credential's key material, in the forms the authenticator needs.
 */
export interface Fido2GeneratedKey {
  /** Private key as stored in `Fido2CredentialView.keyValue` (base64url). */
  keyValue: string
  /** Public key as a COSE_Key in CTAP2 canonical CBOR, for attestedCredentialData. */
  coseKey: Uint8Array
  /** Public key as DER SubjectPublicKeyInfo, returned to the client for `getPublicKey()`. */
  spki: ArrayBuffer
}

/**
 * One signature algorithm the authenticator can create credentials with.
 *
 * To support a new algorithm, implement this interface and add it to `ALGORITHMS`.
 */
export interface Fido2Algorithm {
  /** COSE algorithm identifier, as in `pubKeyCredParams[].alg` and `publicKeyAlgorithm`. */
  readonly coseAlg: Fido2AlgorithmIdentifier
  /** Value stored in `Fido2CredentialView.keyAlgorithm` for this algorithm's credentials. */
  readonly keyAlgorithm: string
  /** Value stored in `Fido2CredentialView.keyCurve` for this algorithm's credentials. */
  readonly keyCurve: string

  /** Whether a stored credential was created with this algorithm. */
  matches(credential: Fido2CredentialView): boolean
  generateKey(): Promise<Fido2GeneratedKey>
  /** Sign `data` with a stored `keyValue`. Returns the signature in WebAuthn format for this algorithm. */
  sign(keyValue: string, data: Uint8Array): Promise<Uint8Array>
}

// ------------------- ES256 (ECDSA P-256 with SHA-256) -------------------

const ES256_PARAMS: EcKeyImportParams = { name: 'ECDSA', namedCurve: 'P-256' }

const es256: Fido2Algorithm = {
  coseAlg: Fido2AlgorithmIdentifier.ES256,
  keyAlgorithm: 'ECDSA',
  keyCurve: 'P-256',

  matches(credential) {
    // WebCrypto compares algorithm names case-insensitively, curve names exactly
    return (
      credential.keyAlgorithm?.toUpperCase() === this.keyAlgorithm &&
      credential.keyCurve === this.keyCurve
    )
  },

  async generateKey() {
    const keyPair = await crypto.subtle.generateKey(ES256_PARAMS, true, ['sign'])
    const pkcs8 = await crypto.subtle.exportKey('pkcs8', keyPair.privateKey)
    const spki = await crypto.subtle.exportKey('spki', keyPair.publicKey)
    const jwk = await crypto.subtle.exportKey('jwk', keyPair.publicKey)
    return {
      keyValue: Fido2Utils.bufferToString(pkcs8),
      coseKey: ec2P256CoseKey(jwk),
      spki
    }
  },

  async sign(keyValue, data) {
    const privateKey = await crypto.subtle.importKey(
      'pkcs8',
      Fido2Utils.stringToBuffer(keyValue),
      ES256_PARAMS,
      false,
      ['sign']
    )
    const p1363Signature = new Uint8Array(
      await crypto.subtle.sign({ name: 'ECDSA', hash: { name: 'SHA-256' } }, privateKey, data)
    )
    return p1363ToDer(p1363Signature)
  }
}

/** COSE_Key for an EC2 P-256 public key: {1: 2, 3: -7, -1: 1, -2: x, -3: y} */
function ec2P256CoseKey(jwk: JsonWebKey): Uint8Array {
  const keyX = Utils.fromUrlB64ToArray(jwk.x!)!
  const keyY = Utils.fromUrlB64ToArray(jwk.y!)!

  // Can't get `cbor-redux` to encode in CTAP2 canonical CBOR. So we do it manually:
  const coseBytes = new Uint8Array(77)
  coseBytes.set([0xa5, 0x01, 0x02, 0x03, 0x26, 0x20, 0x01, 0x21, 0x58, 0x20], 0)
  coseBytes.set(keyX, 10)
  coseBytes.set([0x22, 0x58, 0x20], 10 + 32)
  coseBytes.set(keyY, 10 + 32 + 3)
  return coseBytes
}

// ------------------- REGISTRY -------------------

/** Every algorithm this authenticator supports. */
const ALGORITHMS: readonly Fido2Algorithm[] = [es256]

/**
 * Pick the algorithm for a new credential: the first one in the relying party's list
 * (its order of preference) that this authenticator supports.
 */
export function selectAlgorithm(
  credTypesAndPubKeyAlgs: { alg: number }[]
): Fido2Algorithm | undefined {
  for (const { alg } of credTypesAndPubKeyAlgs) {
    const algorithm = ALGORITHMS.find(a => a.coseAlg === alg)
    if (algorithm) {
      return algorithm
    }
  }
  return undefined
}

/** The algorithm a stored credential was created with. Throws if it is not supported. */
export function getAlgorithmForCredential(credential: Fido2CredentialView): Fido2Algorithm {
  const algorithm = ALGORITHMS.find(a => a.matches(credential))
  if (!algorithm) {
    throw new Error(
      `Unsupported FIDO2 credential key: ${credential.keyAlgorithm} ${credential.keyCurve}`
    )
  }
  return algorithm
}
