import { AsymmetricPublicKey, RecipientPublicKeys } from '../models/domain/asymmetricPublicKey'
import { EncArrayBuffer } from '../models/domain/encArrayBuffer'
import { EncString } from '../models/domain/encString'
import { SymmetricCryptoKey } from '../models/domain/symmetricCryptoKey'

import { ProfileOrganizationResponse } from '../models/response/profileOrganizationResponse'

import { AsymmetricKeyType } from '../enums/asymmetricKeyType'
import { KdfType } from '../enums/kdfType'

export abstract class CryptoService {
  abstract setKey: (key: SymmetricCryptoKey) => Promise<void>
  abstract setKeyHash: (keyHash: string) => Promise<void>
  abstract setEncKey: (encKey: string) => Promise<void>
  abstract setEncPrivateKey: (encPrivateKey: string, type?: AsymmetricKeyType) => Promise<void>
  abstract setOrgKeys: (orgs: ProfileOrganizationResponse[]) => Promise<void>
  abstract addOrgKeys: (orgs: ProfileOrganizationResponse[]) => Promise<void>
  abstract getKey: () => Promise<SymmetricCryptoKey | null>
  abstract getKeyHash: () => Promise<string | null>
  abstract getEncKey: (key?: SymmetricCryptoKey) => Promise<SymmetricCryptoKey | null>
  abstract getPublicKey: (type?: AsymmetricKeyType) => Promise<ArrayBuffer | null>
  abstract getPrivateKey: (type?: AsymmetricKeyType) => Promise<ArrayBuffer | null>
  abstract getFingerprint: (
    userId: string,
    publicKey?: ArrayBuffer | AsymmetricPublicKey
  ) => Promise<string[]>
  abstract getOrgKeys: () => Promise<Map<string, SymmetricCryptoKey> | null>
  abstract getOrgKey: (orgId: string) => Promise<SymmetricCryptoKey | null>
  abstract hasKey: () => Promise<boolean>
  abstract hasEncKey: () => Promise<boolean>
  abstract clearKey: (memoryOnly?: boolean) => Promise<void>
  abstract clearKeyHash: () => Promise<void>
  abstract clearEncKey: (memoryOnly?: boolean) => Promise<void>
  abstract clearKeyPair: (memoryOnly?: boolean) => Promise<void>
  abstract clearOrgKeys: (memoryOnly?: boolean) => Promise<void>
  abstract clearPinProtectedKey: () => Promise<void>
  abstract clearKeys: () => Promise<void>
  abstract toggleKey: () => Promise<void>
  abstract makeKey: (
    password: string,
    salt: string,
    kdf: KdfType,
    kdfIterations: number,
    kdfMemory?: number,
    kdfParallelism?: number
  ) => Promise<SymmetricCryptoKey>
  abstract makeKeyFromPin: (
    pin: string,
    salt: string,
    kdf: KdfType,
    kdfIterations: number,
    kdfMemory?: number,
    kdfParallelism?: number,
    protectedKeyCs?: EncString
  ) => Promise<SymmetricCryptoKey>
  abstract makeShareKey: () => Promise<[EncString, SymmetricCryptoKey]>
  abstract makeAccessKey: (orgKey: string) => Promise<[EncString, SymmetricCryptoKey]>
  abstract makeRotatedShareKey: <T>(
    recipients: { id: T; pqPublicKey: string | null | undefined }[]
  ) => Promise<{
    encShareKey: EncString
    shareKey: SymmetricCryptoKey
    memberKeys: { id: T; key: EncString }[]
    keyId: string
  }>
  abstract getShareKeyId: (key: SymmetricCryptoKey) => Promise<string>
  /** @deprecated RSA only. Use `makeAsymmetricKeyPair(type, key)`. */
  abstract makeKeyPair: (key?: SymmetricCryptoKey) => Promise<[string, EncString]>
  abstract makeAsymmetricKeyPair: (
    type: AsymmetricKeyType,
    key?: SymmetricCryptoKey
  ) => Promise<[AsymmetricPublicKey, EncString]>
  abstract ensureKeyPair: (
    type: AsymmetricKeyType,
    upload: (publicKey: AsymmetricPublicKey, encPrivateKey: EncString) => Promise<void>
  ) => Promise<boolean>
  abstract makePinKey: (
    pin: string,
    salt: string,
    kdf: KdfType,
    kdfIterations: number,
    kdfMemory?: number,
    kdfParallelism?: number
  ) => Promise<SymmetricCryptoKey>
  abstract makeSendKey: (keyMaterial: ArrayBuffer) => Promise<SymmetricCryptoKey>
  abstract hashPassword: (password: string, key: SymmetricCryptoKey) => Promise<string>
  abstract makeEncKey: (key: SymmetricCryptoKey) => Promise<[SymmetricCryptoKey, EncString]>
  abstract remakeEncKey: (
    key: SymmetricCryptoKey,
    encKey?: SymmetricCryptoKey
  ) => Promise<[SymmetricCryptoKey, EncString]>
  abstract encrypt: (
    plainValue: string | ArrayBuffer,
    key?: SymmetricCryptoKey
  ) => Promise<EncString>
  abstract encryptToBytes: (
    plainValue: ArrayBuffer,
    key?: SymmetricCryptoKey
  ) => Promise<EncArrayBuffer>
  abstract rsaEncrypt: (data: ArrayBuffer, publicKey?: ArrayBuffer) => Promise<EncString>
  abstract rsaDecrypt: (encValue: string) => Promise<ArrayBuffer>
  abstract encryptToPublicKey: (
    data: ArrayBuffer,
    publicKey: AsymmetricPublicKey
  ) => Promise<EncString>
  abstract getRecipientPublicKey: (keys: RecipientPublicKeys) => AsymmetricPublicKey | null
  abstract encryptToRecipient: (
    data: ArrayBuffer,
    keys: RecipientPublicKeys
  ) => Promise<EncString | null>
  abstract decryptWithPrivateKey: (
    encValue: string | EncString,
    privateKeys?: Partial<Record<AsymmetricKeyType, ArrayBuffer | null>>
  ) => Promise<ArrayBuffer>
  abstract decryptToBytes: (
    encString: EncString,
    key?: SymmetricCryptoKey
  ) => Promise<ArrayBuffer | null>
  abstract decryptToUtf8: (encString: EncString, key?: SymmetricCryptoKey) => Promise<string | null>
  abstract decryptFromBytes: (
    encBuf: ArrayBuffer,
    key: SymmetricCryptoKey
  ) => Promise<ArrayBuffer | null>
  abstract randomNumber: (min: number, max: number) => Promise<number>
  abstract validateKey: (key: SymmetricCryptoKey) => Promise<boolean>
  abstract generateMemberKey: (
    publicKey: string | null | undefined,
    org: any,
    pqPublicKey?: string | null
  ) => Promise<string>
}
