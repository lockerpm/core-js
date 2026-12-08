import { Fido2CredentialView } from '../../models/view/fido2CredentialView'
import { getAlgorithmForCredential } from './algorithms'
import { Utils } from './common'
import { Fido2Utils } from './fido2-utils'

// ------------------- TYPES -------------------

interface AuthDataParams {
  rpId: string
  credentialId: BufferSource
  userPresence: boolean
  userVerification: boolean
  counter: number
  /** COSE_Key of a new credential. When set, attestedCredentialData is added. */
  coseKey?: Uint8Array
}

interface Flags {
  extensionData: boolean
  attestationData: boolean
  backupEligibility: boolean
  backupState: boolean
  userVerification: boolean
  userPresence: boolean
}

interface SignatureParams {
  authData: Uint8Array
  clientDataHash: BufferSource
  credential: Fido2CredentialView
}

// AAGUID: 90da3615-8c79-4d33-814a-686c9045d7ae - dummy, replace later
export const AAGUID = new Uint8Array([
  0x90, 0xda, 0x36, 0x15, 0x8c, 0x79, 0x4d, 0x33, 0x81, 0x4a, 0x68, 0x6c, 0x90, 0x45, 0xd7, 0xae
])

// ------------------- FUNCTIONS -------------------

export async function generateAuthData(params: AuthDataParams) {
  const authData: Array<number> = []

  const rpIdHash = new Uint8Array(
    await crypto.subtle.digest({ name: 'SHA-256' }, Utils.fromByteStringToArray(params.rpId)!)
  )
  authData.push(...rpIdHash)

  const flags = authDataFlags({
    extensionData: false,
    attestationData: params.coseKey != undefined,
    backupEligibility: true,
    backupState: true, // Credentials are always synced
    userVerification: params.userVerification,
    userPresence: params.userPresence
  })
  authData.push(flags)

  // add 4 bytes of counter - we use time in epoch seconds as monotonic counter
  const counter = params.counter
  authData.push(
    ((counter & 0xff000000) >> 24) & 0xff,
    ((counter & 0x00ff0000) >> 16) & 0xff,
    ((counter & 0x0000ff00) >> 8) & 0xff,
    counter & 0x000000ff
  )

  if (params.coseKey) {
    // attestedCredentialData
    const attestedCredentialData: Array<number> = []

    attestedCredentialData.push(...AAGUID)

    // credentialIdLength (2 bytes) and credential Id
    const rawId = Fido2Utils.bufferSourceToUint8Array(params.credentialId)
    const credentialIdLength = [(rawId.length - (rawId.length & 0xff)) / 256, rawId.length & 0xff]
    attestedCredentialData.push(...credentialIdLength)
    attestedCredentialData.push(...rawId)

    // credential public key, CBOR encoded COSE key
    attestedCredentialData.push(...params.coseKey)

    authData.push(...attestedCredentialData)
  }

  return new Uint8Array(authData)
}

export async function generateSignature(params: SignatureParams) {
  const sigBase = new Uint8Array([
    ...params.authData,
    ...Fido2Utils.bufferSourceToUint8Array(params.clientDataHash)
  ])
  const algorithm = getAlgorithmForCredential(params.credential)
  return await algorithm.sign(params.credential.keyValue!, sigBase)
}

// ------------------- SUPPORTING FUNCTIONS -------------------

function authDataFlags(options: Flags): number {
  let flags = 0

  if (options.extensionData) {
    flags |= 0b1000000
  }

  if (options.attestationData) {
    flags |= 0b01000000
  }

  if (options.backupEligibility) {
    flags |= 0b00001000
  }

  if (options.backupState) {
    flags |= 0b00010000
  }

  if (options.userVerification) {
    flags |= 0b00000100
  }

  if (options.userPresence) {
    flags |= 0b00000001
  }

  return flags
}
