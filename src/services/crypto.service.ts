import * as bigInt from 'big-integer'

import { AsymmetricKeyType } from '../../src/enums/asymmetricKeyType'
import { EncryptionType } from '../../src/enums/encryptionType'
import { KdfType } from '../../src/enums/kdfType'

import {
  AsymmetricPublicKey,
  RecipientPublicKeys
} from '../../src/models/domain/asymmetricPublicKey'
import { EncArrayBuffer } from '../../src/models/domain/encArrayBuffer'
import { EncryptedObject } from '../../src/models/domain/encryptedObject'
import { EncString } from '../../src/models/domain/encString'
import { SymmetricCryptoKey } from '../../src/models/domain/symmetricCryptoKey'
import { ProfileOrganizationResponse } from '../../src/models/response/profileOrganizationResponse'

import { CryptoService as CryptoServiceAbstraction } from '../../src/abstractions/crypto.service'
import { CryptoFunctionService } from '../../src/abstractions/cryptoFunction.service'
import { LogService } from '../../src/abstractions/log.service'
import { PlatformUtilsService } from '../../src/abstractions/platformUtils.service'
import { StorageService } from '../../src/abstractions/storage.service'

import { sequentialize } from '../../src/misc/sequentialize'
import { Utils } from '../../src/misc/utils'
import { EEFLongWordList } from '../../src/misc/wordlist'
import { ConstantsService } from '../../src/services/constants.service'

const Keys = {
  key: 'key', // Master Key
  encOrgKeys: 'encOrgKeys',
  encPrivateKey: 'encPrivateKey', // RSA-2048
  encPqPrivateKey: 'encPqPrivateKey', // ML-KEM-768 + P-384 (post-quantum hybrid)
  encKey: 'encKey', // Generated Symmetric Key
  keyHash: 'keyHash'
}

// Storage slot of each user private key, encrypted with the user's symmetric key. During the
// post-quantum migration a user can hold both.
const PrivateKeyStorageKeys: Record<AsymmetricKeyType, string> = {
  [AsymmetricKeyType.Rsa2048]: Keys.encPrivateKey,
  [AsymmetricKeyType.MlKem768P384]: Keys.encPqPrivateKey
}

export class CryptoService implements CryptoServiceAbstraction {
  private key: SymmetricCryptoKey | null = null
  private encKey: SymmetricCryptoKey | null = null
  private legacyEtmKey: SymmetricCryptoKey | null = null
  private keyHash: string | null = null
  private publicKeys = new Map<AsymmetricKeyType, ArrayBuffer>()
  private privateKeys = new Map<AsymmetricKeyType, ArrayBuffer>()
  private orgKeys: Map<string, SymmetricCryptoKey> | null = null
  // Keyed by key object: entries go away with the keys they belong to.
  private shareKeyIds = new WeakMap<SymmetricCryptoKey, string>()

  constructor(
    private storageService: StorageService,
    private secureStorageService: StorageService,
    private cryptoFunctionService: CryptoFunctionService,
    private platformUtilService: PlatformUtilsService,
    private logService: LogService
  ) {}

  async setKey(key: SymmetricCryptoKey): Promise<any> {
    this.key = key

    if (!(await this.shouldStoreKey())) {
      return
    }

    return this.secureStorageService.save(Keys.key, key.keyB64)
  }

  setKeyHash(keyHash: string): Promise<void> {
    this.keyHash = keyHash
    return this.storageService.save(Keys.keyHash, keyHash)
  }

  async setEncKey(encKey: string): Promise<void> {
    if (encKey == null) {
      return
    }

    await this.storageService.save(Keys.encKey, encKey)
    this.encKey = null
  }

  async setEncPrivateKey(
    encPrivateKey: string,
    type: AsymmetricKeyType = AsymmetricKeyType.Rsa2048
  ): Promise<void> {
    if (encPrivateKey == null) {
      return
    }

    await this.storageService.save(this.privateKeyStorageKey(type), encPrivateKey)
    this.privateKeys.delete(type)
    this.publicKeys.delete(type)
  }

  setOrgKeys(orgs: ProfileOrganizationResponse[]): Promise<void> {
    const orgKeys: any = {}
    orgs.forEach(org => {
      orgKeys[org.id] = org.key
    })

    this.orgKeys = null
    return this.storageService.save(Keys.encOrgKeys, orgKeys)
  }

  async addOrgKeys (orgs: ProfileOrganizationResponse[]): Promise<{}> {
    const orgKeys: any = {}
    const storeOrgKeys = await this.storageService.get<any>(Keys.encOrgKeys)
    orgs.forEach(org => {
      orgKeys[org.id] = org.key
    })

    this.orgKeys = null
    return this.storageService.save(Keys.encOrgKeys, { ...storeOrgKeys, ...orgKeys })
  }


  async getKey(): Promise<SymmetricCryptoKey | null> {
    if (this.key != null) {
      return this.key
    }

    const key = await this.secureStorageService.get<string>(Keys.key)
    if (key != null) {
      if (!(await this.shouldStoreKey())) {
        this.logService.warning('Throwing away stored key since settings have changed')
        this.secureStorageService.remove(Keys.key)
        return null
      }

      const symmetricKey = new SymmetricCryptoKey(Utils.fromB64ToArray(key).buffer as ArrayBuffer)

      if (!(await this.validateKey(symmetricKey))) {
        this.logService.warning('Wrong key, throwing away stored key')
        this.secureStorageService.remove(Keys.key)
        return null
      }

      this.key = symmetricKey
    }

    return key == null ? null : this.key
  }

  async getKeyHash(): Promise<string | null> {
    if (this.keyHash != null) {
      return this.keyHash
    }

    const keyHash = await this.storageService.get<string>(Keys.keyHash)
    if (keyHash != null) {
      this.keyHash = keyHash
    }

    return keyHash == null ? null : this.keyHash
  }

  // eslint-disable-next-line @typescript-eslint/ban-ts-comment
  // @ts-ignore
  @sequentialize(() => 'getEncKey')
  async getEncKey(key: SymmetricCryptoKey | null = null): Promise<SymmetricCryptoKey | null> {
    if (this.encKey != null) {
      return this.encKey
    }

    const encKey = await this.storageService.get<string>(Keys.encKey)
    if (encKey == null) {
      return null
    }

    if (key == null) {
      key = await this.getKey()
    }
    if (key == null) {
      return null
    }

    let decEncKey: ArrayBuffer | null
    const encKeyCipher = new EncString(encKey)
    if (encKeyCipher.encryptionType === EncryptionType.AesCbc256_B64) {
      decEncKey = await this.decryptToBytes(encKeyCipher, key)
    } else if (encKeyCipher.encryptionType === EncryptionType.AesCbc256_HmacSha256_B64) {
      const newKey = await this.stretchKey(key)
      decEncKey = await this.decryptToBytes(encKeyCipher, newKey)
    } else {
      throw new Error('Unsupported encKey type.')
    }

    if (decEncKey == null) {
      return null
    }
    this.encKey = new SymmetricCryptoKey(decEncKey)
    return this.encKey
  }

  async getPublicKey(
    type: AsymmetricKeyType = AsymmetricKeyType.Rsa2048
  ): Promise<ArrayBuffer | null> {
    const cached = this.publicKeys.get(type)
    if (cached != null) {
      return cached
    }

    const privateKey = await this.getPrivateKey(type)
    if (privateKey == null) {
      return null
    }

    let publicKey: ArrayBuffer
    switch (type) {
      case AsymmetricKeyType.Rsa2048:
        publicKey = await this.cryptoFunctionService.rsaExtractPublicKey(privateKey)
        break
      case AsymmetricKeyType.MlKem768P384:
        publicKey = await this.cryptoFunctionService.kemExtractPublicKey(
          privateKey,
          'mlkem768-p384'
        )
        break
      default:
        throw new Error('Unsupported key type.')
    }
    this.publicKeys.set(type, publicKey)
    return publicKey
  }

  async getPrivateKey(
    type: AsymmetricKeyType = AsymmetricKeyType.Rsa2048
  ): Promise<ArrayBuffer | null> {
    const cached = this.privateKeys.get(type)
    if (cached != null) {
      return cached
    }

    const encPrivateKey = await this.storageService.get<string>(this.privateKeyStorageKey(type))
    if (encPrivateKey == null) {
      return null
    }

    const privateKey = await this.decryptToBytes(new EncString(encPrivateKey))
    if (privateKey != null) {
      this.privateKeys.set(type, privateKey)
    }
    return privateKey
  }

  async getFingerprint(
    userId: string,
    publicKey?: ArrayBuffer | AsymmetricPublicKey | null
  ): Promise<string[]> {
    if (publicKey instanceof AsymmetricPublicKey) {
      publicKey = publicKey.key
    }
    if (publicKey == null) {
      publicKey = await this.getPublicKey()
    }
    if (publicKey === null) {
      throw new Error('No public key available.')
    }
    const keyFingerprint = await this.cryptoFunctionService.hash(publicKey, 'sha256')
    const userFingerprint = await this.cryptoFunctionService.hkdfExpand(
      keyFingerprint,
      userId,
      32,
      'sha256'
    )
    return this.hashPhrase(userFingerprint)
  }

  // eslint-disable-next-line @typescript-eslint/ban-ts-comment
  // @ts-ignore
  @sequentialize(() => 'getOrgKeys')
  async getOrgKeys(): Promise<Map<string, SymmetricCryptoKey> | null> {
    if (this.orgKeys != null && this.orgKeys.size > 0) {
      return this.orgKeys
    }

    const encOrgKeys = await this.storageService.get<Record<string, string>>(Keys.encOrgKeys)
    if (encOrgKeys == null) {
      return null
    }

    const orgKeys: Map<string, SymmetricCryptoKey> = new Map<string, SymmetricCryptoKey>()
    let setKey = false

    for (const orgId in encOrgKeys) {
      // eslint-disable-next-line no-prototype-builtins
      if (!encOrgKeys.hasOwnProperty(orgId)) {
        continue
      }

      // One undecryptable org key must not cost the user every other org key
      try {
        const decValue = await this.decryptWithPrivateKey(encOrgKeys[orgId])
        orgKeys.set(orgId, new SymmetricCryptoKey(decValue))
        setKey = true
      } catch (e) {
        this.logService.error(
          `Failed to decrypt org key for organization ${orgId}: ${(e as Error)?.message ?? e}`
        )
      }
    }

    if (setKey) {
      this.orgKeys = orgKeys
    }

    return this.orgKeys
  }

  async getOrgKey(orgId: string): Promise<SymmetricCryptoKey | null> {
    if (orgId == null) {
      return null
    }

    const orgKeys = await this.getOrgKeys()
    if (orgKeys == null || !orgKeys.has(`${orgId}`)) {
      return null
    }

    return orgKeys.get(`${orgId}`) || null
  }

  async hasKey(): Promise<boolean> {
    return (await this.getKey()) != null
  }

  async hasEncKey(): Promise<boolean> {
    const encKey = await this.storageService.get<string>(Keys.encKey)
    return encKey != null
  }

  clearKey(memoryOnly?: boolean): Promise<any> {
    this.key = this.legacyEtmKey = null
    if (memoryOnly) {
      return Promise.resolve()
    }
    return this.secureStorageService.remove(Keys.key)
  }

  clearKeyHash(): Promise<any> {
    this.keyHash = null
    return this.storageService.remove(Keys.keyHash)
  }

  clearEncKey(memoryOnly?: boolean): Promise<any> {
    this.encKey = null
    if (memoryOnly) {
      return Promise.resolve()
    }
    return this.storageService.remove(Keys.encKey)
  }

  clearKeyPair(memoryOnly?: boolean): Promise<any> {
    this.privateKeys.clear()
    this.publicKeys.clear()
    if (memoryOnly) {
      return Promise.resolve()
    }
    return Promise.all(
      Object.values(PrivateKeyStorageKeys).map(key => this.storageService.remove(key))
    )
  }

  clearOrgKeys(memoryOnly?: boolean): Promise<any> {
    this.orgKeys = null
    if (memoryOnly) {
      return Promise.resolve()
    }
    return this.storageService.remove(Keys.encOrgKeys)
  }

  clearPinProtectedKey(): Promise<any> {
    return this.storageService.remove(ConstantsService.pinProtectedKey)
  }

  clearKeys(): Promise<any> {
    return Promise.all([
      this.clearKey(),
      this.clearKeyHash(),
      this.clearOrgKeys(),
      this.clearEncKey(),
      this.clearKeyPair(),
      this.clearPinProtectedKey()
    ])
  }

  async toggleKey(): Promise<any> {
    const key = await this.getKey()
    const option: number | null = await this.storageService.get(ConstantsService.vaultTimeoutKey)
    const biometric = await this.storageService.get(ConstantsService.biometricUnlockKey)
    if (
      !biometric &&
      this.platformUtilService.supportsSecureStorage() &&
      (option != null || option === 0)
    ) {
      // if we have a lock option set, clear the key
      await this.clearKey()
      this.key = key
      return
    }

    await this.setKey(key!)
  }

  async makeKey(
    password: string,
    salt: string,
    kdf: KdfType,
    kdfIterations: number,
    kdfMemory?: number,
    kdfParallelism?: number
  ): Promise<SymmetricCryptoKey> {
    let key: ArrayBuffer | null = null
    if (kdf == null || kdf === KdfType.PBKDF2_SHA256) {
      if (kdfIterations == null) {
        kdfIterations = 5000
      } else if (kdfIterations < 5000) {
        throw new Error('PBKDF2 iteration minimum is 5000.')
      }
      key = await this.cryptoFunctionService.pbkdf2(password, salt, 'sha256', kdfIterations)
    } else if (kdf === KdfType.ARGON2ID) {
      key = await this.cryptoFunctionService.argon2id(
        password,
        salt,
        kdfIterations ?? 3,
        kdfMemory ?? 64 * 1024,
        kdfParallelism ?? 4,
        32
      )
    } else {
      throw new Error('Unknown Kdf.')
    }
    return new SymmetricCryptoKey(key)
  }

  async makeKeyFromPin(
    pin: string,
    salt: string,
    kdf: KdfType,
    kdfIterations: number,
    kdfMemory: number | null = null,
    kdfParallelism: number | null = null,
    protectedKeyCs: EncString | null = null
  ): Promise<SymmetricCryptoKey> {
    if (protectedKeyCs == null) {
      const pinProtectedKey = await this.storageService.get<string>(
        ConstantsService.pinProtectedKey
      )
      if (pinProtectedKey == null) {
        throw new Error('No PIN protected key found.')
      }
      protectedKeyCs = new EncString(pinProtectedKey)
    }
    const pinKey = await this.makePinKey(
      pin,
      salt,
      kdf,
      kdfIterations,
      kdfMemory || undefined,
      kdfParallelism || undefined
    )
    const decKey = await this.decryptToBytes(protectedKeyCs, pinKey)
    return new SymmetricCryptoKey(decKey!)
  }

  // Makes a key for a new share, wrapped to the current user's own public key
  async makeShareKey(): Promise<[EncString, SymmetricCryptoKey]> {
    const shareKey = await this.cryptoFunctionService.randomBytes(64)
    const encShareKey = await this.encryptToPublicKey(shareKey, await this.getOwnPublicKey())
    return [encShareKey, new SymmetricCryptoKey(shareKey)]
  }

  async makeAccessKey (orgId: string): Promise<[EncString, SymmetricCryptoKey]> {
    const orgKey = await this.getOrgKey(orgId)
    const accessKey = await this.cryptoFunctionService.randomBytes(32)
    const longerKey = new SymmetricCryptoKey(accessKey)
    const realAccessKey = await this.stretchKey(longerKey)
    const encOrgKey = await this.encrypt(orgKey.key, realAccessKey)
    return [encOrgKey, longerKey]
  }

  // A new key for an existing share, replacing every copy in place.
  // The owner's copy and every member's copy are wrapped with ML-KEM only: the server rejects
  // any other type, and a single RSA copy would leave the share as weak as before.
  // Throws if the owner or any recipient has no post-quantum public key.
  async makeRotatedShareKey<T>(
    recipients: { id: T; pqPublicKey: string | null | undefined }[]
  ): Promise<{
    encShareKey: EncString
    shareKey: SymmetricCryptoKey
    memberKeys: { id: T; key: EncString }[]
    keyId: string
  }> {
    const ownPqPublicKey = await this.getPublicKey(AsymmetricKeyType.MlKem768P384)
    if (ownPqPublicKey == null) {
      throw new Error('Post-quantum public key unavailable.')
    }
    const missing = recipients.filter(r => !r.pqPublicKey)
    if (missing.length > 0) {
      throw new Error('A recipient has no post-quantum public key.')
    }

    const shareKey = await this.cryptoFunctionService.randomBytes(64)
    const encShareKey = await this.mlKemEncrypt(shareKey, ownPqPublicKey)
    const memberKeys = []
    for (const recipient of recipients) {
      const publicKey = AsymmetricPublicKey.fromB64(
        AsymmetricKeyType.MlKem768P384,
        recipient.pqPublicKey as string
      )
      memberKeys.push({ id: recipient.id, key: await this.encryptToPublicKey(shareKey, publicKey) })
    }
    const newShareKey = new SymmetricCryptoKey(shareKey)
    return {
      encShareKey,
      shareKey: newShareKey,
      memberKeys,
      keyId: await this.getShareKeyId(newShareKey)
    }
  }

  private async getOwnPublicKey(): Promise<AsymmetricPublicKey> {
    for (const type of [AsymmetricKeyType.MlKem768P384, AsymmetricKeyType.Rsa2048]) {
      const publicKey = await this.getPublicKey(type)
      if (publicKey != null) {
        return new AsymmetricPublicKey(type, publicKey)
      }
    }
    throw new Error('Public key unavailable.')
  }

  /** @deprecated RSA only. Use `makeAsymmetricKeyPair(type, key)`. */
  async makeKeyPair(key?: SymmetricCryptoKey): Promise<[string, EncString]> {
    const [publicKey, privateEnc] = await this.makeAsymmetricKeyPair(AsymmetricKeyType.Rsa2048, key)
    return [publicKey.keyB64, privateEnc]
  }

  // Makes a user key pair of the given type. The private key is encrypted with `key` (or the
  // user's symmetric key); store it with `setEncPrivateKey(privateEnc.encryptedString, type)`.
  async makeAsymmetricKeyPair(
    type: AsymmetricKeyType,
    key?: SymmetricCryptoKey
  ): Promise<[AsymmetricPublicKey, EncString]> {
    let keyPair: [ArrayBuffer, ArrayBuffer]
    switch (type) {
      case AsymmetricKeyType.Rsa2048:
        keyPair = await this.cryptoFunctionService.rsaGenerateKeyPair(2048)
        break
      case AsymmetricKeyType.MlKem768P384:
        keyPair = await this.cryptoFunctionService.kemGenerateKeyPair('mlkem768-p384')
        break
      default:
        throw new Error('Unsupported key type.')
    }
    const privateEnc = await this.encrypt(keyPair[1], key)
    return [new AsymmetricPublicKey(type, keyPair[0]), privateEnc]
  }

  // Gives the user a key pair of `type` if they don't have one yet (post-quantum phase 2).
  // Call it once the server's encrypted private keys are stored locally (after unlock and sync),
  // otherwise it would make a second pair for a user who already has one.
  // `upload` must send the pair to the server and throw if the server refuses it, for example
  // because another device uploaded one first. The pair is stored only after the upload
  // succeeds, so this device never holds a private key the server doesn't have.
  // Returns true if a new pair was made and uploaded.
  // eslint-disable-next-line @typescript-eslint/ban-ts-comment
  // @ts-ignore
  @sequentialize(args => 'ensureKeyPair' + args[0])
  async ensureKeyPair(
    type: AsymmetricKeyType,
    upload: (publicKey: AsymmetricPublicKey, encPrivateKey: EncString) => Promise<void>
  ): Promise<boolean> {
    const storageKey = this.privateKeyStorageKey(type)
    if ((await this.storageService.get<string>(storageKey)) != null) {
      return false
    }

    // Pass the symmetric key explicitly: `encrypt` would otherwise fall back to the master key.
    const encKey = await this.getEncKey()
    if (encKey == null) {
      throw new Error('Vault is locked.')
    }

    const [publicKey, privateEnc] = await this.makeAsymmetricKeyPair(type, encKey)
    await upload(publicKey, privateEnc)
    await this.setEncPrivateKey(privateEnc.encryptedString!, type)
    return true
  }

  async makePinKey(
    pin: string,
    salt: string,
    kdf: KdfType,
    kdfIterations: number,
    kdfMemory?: number,
    kdfParallelism?: number
  ): Promise<SymmetricCryptoKey> {
    const pinKey = await this.makeKey(pin, salt, kdf, kdfIterations, kdfMemory, kdfParallelism)
    return await this.stretchKey(pinKey)
  }

  async makeSendKey(keyMaterial: ArrayBuffer): Promise<SymmetricCryptoKey> {
    const salt = new Uint8Array([98, 105, 116, 119, 97, 114, 100, 101, 110, 45, 115, 101, 110, 100])
    const sendKey = await this.cryptoFunctionService.hkdf(
      keyMaterial,
      salt.buffer,
      'send',
      64,
      'sha256'
    )
    return new SymmetricCryptoKey(sendKey)
  }

  async hashPassword(password: string, key: SymmetricCryptoKey | null): Promise<string> {
    if (key == null) {
      key = await this.getKey()
    }
    if (password == null || key == null) {
      throw new Error('Invalid parameters.')
    }

    const hash = await this.cryptoFunctionService.pbkdf2(key.key, password, 'sha256', 1)
    return Utils.fromBufferToB64(hash)
  }

  async makeEncKey(key: SymmetricCryptoKey): Promise<[SymmetricCryptoKey, EncString]> {
    const theKey = await this.getKeyForEncryption(key)
    const encKey = await this.cryptoFunctionService.randomBytes(64)
    return this.buildEncKey(theKey!, encKey)
  }

  async remakeEncKey(
    key: SymmetricCryptoKey,
    encKey?: SymmetricCryptoKey | null
  ): Promise<[SymmetricCryptoKey, EncString]> {
    if (encKey == null) {
      encKey = await this.getEncKey()
    }
    return this.buildEncKey(key, encKey!.key)
  }

  async encrypt(plainValue: string | ArrayBuffer, key?: SymmetricCryptoKey): Promise<EncString> {
    if (plainValue == null) {
      return Promise.resolve(null) as never
    }

    let plainBuf: ArrayBuffer
    if (typeof plainValue === 'string') {
      plainBuf = Utils.fromUtf8ToArray(plainValue).buffer as ArrayBuffer
    } else {
      plainBuf = plainValue
    }

    const encObj = await this.aesEncrypt(plainBuf, key!)
    const iv = Utils.fromBufferToB64(encObj.iv)
    const data = Utils.fromBufferToB64(encObj.data)
    const mac = encObj.mac != null ? Utils.fromBufferToB64(encObj.mac) : null
    return new EncString(encObj.key.encType, data, iv, mac!)
  }

  async encryptToBytes(plainValue: ArrayBuffer, key?: SymmetricCryptoKey): Promise<EncArrayBuffer> {
    const encValue = await this.aesEncrypt(plainValue, key!)
    let macLen = 0
    if (encValue.mac != null) {
      macLen = encValue.mac.byteLength
    }

    const encBytes = new Uint8Array(1 + encValue.iv.byteLength + macLen + encValue.data.byteLength)
    encBytes.set([encValue.key.encType])
    encBytes.set(new Uint8Array(encValue.iv), 1)
    if (encValue.mac != null) {
      encBytes.set(new Uint8Array(encValue.mac), 1 + encValue.iv.byteLength)
    }

    encBytes.set(new Uint8Array(encValue.data), 1 + encValue.iv.byteLength + macLen)
    return new EncArrayBuffer(encBytes.buffer)
  }

  async rsaEncrypt(data: ArrayBuffer, publicKey?: ArrayBuffer | null): Promise<EncString> {
    if (publicKey == null) {
      publicKey = await this.getPublicKey()
    }
    if (publicKey == null) {
      throw new Error('Public key unavailable.')
    }

    const encBytes = await this.cryptoFunctionService.rsaEncrypt(data, publicKey, 'sha1')
    return new EncString(EncryptionType.Rsa2048_OaepSha1_B64, Utils.fromBufferToB64(encBytes))
  }

  async rsaDecrypt(encValue: string, privateKey?: ArrayBuffer | null): Promise<ArrayBuffer> {
    const headerPieces = encValue.split('.')
    let encType: EncryptionType | null = null
    let encPieces: string[] | null = null

    if (headerPieces.length === 1) {
      encType = EncryptionType.Rsa2048_OaepSha256_B64
      encPieces = [headerPieces[0]]
    } else if (headerPieces.length === 2) {
      try {
        encType = parseInt(headerPieces[0])
        encPieces = headerPieces[1].split('|')
      } catch (e) {
        //
      }
    }

    switch (encType) {
      case EncryptionType.Rsa2048_OaepSha256_B64:
      case EncryptionType.Rsa2048_OaepSha1_B64:
      case EncryptionType.Rsa2048_OaepSha256_HmacSha256_B64: // HmacSha256 types are deprecated
      case EncryptionType.Rsa2048_OaepSha1_HmacSha256_B64: // decprecated
        break
      default:
        throw new Error('encType unavailable.')
    }

    if (encPieces == null || encPieces.length <= 0) {
      throw new Error('encPieces unavailable.')
    }

    const data = Utils.fromB64ToArray(encPieces[0]).buffer
    if (!privateKey) {
      privateKey = await this.getPrivateKey()
    }
    if (privateKey == null) {
      throw new Error('No private key.')
    }


    let alg: 'sha1' | 'sha256' = 'sha1'
    switch (encType) {
      case EncryptionType.Rsa2048_OaepSha256_B64:
      case EncryptionType.Rsa2048_OaepSha256_HmacSha256_B64:
        alg = 'sha256'
        break
      case EncryptionType.Rsa2048_OaepSha1_B64:
      case EncryptionType.Rsa2048_OaepSha1_HmacSha256_B64:
        break
      default:
        throw new Error('encType unavailable.')
    }

    return this.cryptoFunctionService.rsaDecrypt(data as ArrayBuffer, privateKey, alg)
  }

  // Wraps `data` (usually a symmetric key) for the owner of `publicKey`, using whichever
  // algorithm that key is for.
  async encryptToPublicKey(data: ArrayBuffer, publicKey: AsymmetricPublicKey): Promise<EncString> {
    if (data == null) {
      throw new Error('No data to encrypt.')
    }
    if (publicKey == null) {
      throw new Error('Public key unavailable.')
    }

    switch (publicKey.type) {
      case AsymmetricKeyType.Rsa2048:
        return this.rsaEncrypt(data, publicKey.key)
      case AsymmetricKeyType.MlKem768P384:
        return this.mlKemEncrypt(data, publicKey.key)
      default:
        throw new Error('Unsupported public key type.')
    }
  }

  // Picks the key to wrap a key for another user. Returns null if they have no key pair yet
  getRecipientPublicKey(keys: RecipientPublicKeys): AsymmetricPublicKey | null {
    if (keys?.pqPublicKey) {
      return AsymmetricPublicKey.fromB64(AsymmetricKeyType.MlKem768P384, keys.pqPublicKey)
    }
    if (keys?.publicKey) {
      return AsymmetricPublicKey.fromB64(AsymmetricKeyType.Rsa2048, keys.publicKey)
    }
    return null
  }

  // `getRecipientPublicKey`, then `encryptToPublicKey`. Returns null when the recipient has no key pair yet.
  async encryptToRecipient(
    data: ArrayBuffer,
    keys: RecipientPublicKeys
  ): Promise<EncString | null> {
    const publicKey = this.getRecipientPublicKey(keys)
    return publicKey == null ? null : this.encryptToPublicKey(data, publicKey)
  }

  // Unwraps a value encrypted to the current user's public key. The algorithm is read from
  // the encryption type, so RSA-wrapped and ML-KEM-wrapped values both work.
  // Pass `privateKeys` to use another user's keys instead (emergency access view). Then the
  // key for the value's algorithm is required: it never falls back to the current user's.
  async decryptWithPrivateKey(
    encValue: string | EncString,
    privateKeys?: Partial<Record<AsymmetricKeyType, ArrayBuffer | null>>
  ): Promise<ArrayBuffer> {
    const encString = typeof encValue === 'string' ? new EncString(encValue) : encValue
    const type =
      encString.encryptionType === EncryptionType.MlKem768P384_AesCbc256_HmacSha256_B64
        ? AsymmetricKeyType.MlKem768P384
        : AsymmetricKeyType.Rsa2048

    let privateKey: ArrayBuffer | null = null
    if (privateKeys != null) {
      privateKey = privateKeys[type] ?? null
      if (privateKey == null) {
        throw new Error('No private key given for this encryption type.')
      }
    }

    if (type === AsymmetricKeyType.MlKem768P384) {
      return this.mlKemDecrypt(encString, privateKey)
    }
    return this.rsaDecrypt(encString.encryptedString!, privateKey)
  }

  async decryptToBytes(
    encString: EncString,
    key?: SymmetricCryptoKey
  ): Promise<ArrayBuffer | null> {
    const iv = Utils.fromB64ToArray(encString.iv!).buffer
    const data = Utils.fromB64ToArray(encString.data!).buffer
    const mac = encString.mac ? Utils.fromB64ToArray(encString.mac).buffer : null
    const decipher = await this.aesDecryptToBytes(
      encString.encryptionType!,
      data as ArrayBuffer,
      iv as ArrayBuffer,
      mac as ArrayBuffer,
      key!
    )
    if (decipher == null) {
      return null
    }

    return decipher
  }

  async decryptToUtf8(encString: EncString, key?: SymmetricCryptoKey): Promise<string | null> {
    return await this.aesDecryptToUtf8(
      encString.encryptionType!,
      encString.data!,
      encString.iv!,
      encString.mac!,
      key!
    )
  }

  async decryptFromBytes(
    encBuf: ArrayBuffer,
    key: SymmetricCryptoKey
  ): Promise<ArrayBuffer | null> {
    if (encBuf == null) {
      throw new Error('no encBuf.')
    }

    const encBytes = new Uint8Array(encBuf)
    const encType = encBytes[0]
    let ctBytes: Uint8Array | null = null
    let ivBytes: Uint8Array | null = null
    let macBytes: Uint8Array | null = null

    switch (encType) {
      case EncryptionType.AesCbc128_HmacSha256_B64:
      case EncryptionType.AesCbc256_HmacSha256_B64:
        if (encBytes.length <= 49) {
          // 1 + 16 + 32 + ctLength
          return null
        }

        ivBytes = encBytes.slice(1, 17)
        macBytes = encBytes.slice(17, 49)
        ctBytes = encBytes.slice(49)
        break
      case EncryptionType.AesCbc256_B64:
        if (encBytes.length <= 17) {
          // 1 + 16 + ctLength
          return null
        }

        ivBytes = encBytes.slice(1, 17)
        ctBytes = encBytes.slice(17)
        break
      default:
        return null
    }

    return await this.aesDecryptToBytes(
      encType,
      ctBytes.buffer as ArrayBuffer,
      ivBytes.buffer as ArrayBuffer,
      (macBytes != null ? macBytes.buffer : null) as ArrayBuffer,
      key
    )
  }

  // EFForg/OpenWireless
  // ref https://github.com/EFForg/OpenWireless/blob/master/app/js/diceware.js
  async randomNumber(min: number, max: number): Promise<number> {
    let rval = 0
    const range = max - min + 1
    const bitsNeeded = Math.ceil(Math.log2(range))
    if (bitsNeeded > 53) {
      throw new Error('We cannot generate numbers larger than 53 bits.')
    }

    const bytesNeeded = Math.ceil(bitsNeeded / 8)
    const mask = Math.pow(2, bitsNeeded) - 1
    // 7776 -> (2^13 = 8192) -1 == 8191 or 0x00001111 11111111

    // Fill a byte array with N random numbers
    const byteArray = new Uint8Array(await this.cryptoFunctionService.randomBytes(bytesNeeded))

    let p = (bytesNeeded - 1) * 8
    for (let i = 0; i < bytesNeeded; i++) {
      rval += byteArray[i] * Math.pow(2, p)
      p -= 8
    }

    // Use & to apply the mask and reduce the number of recursive lookups
    // tslint:disable-next-line
    rval = rval & mask

    if (rval >= range) {
      // Integer out of acceptable range
      return this.randomNumber(min, max)
    }

    // Return an integer that falls within the range
    return min + rval
  }

  async validateKey(key: SymmetricCryptoKey) {
    try {
      const encPrivateKey = await this.storageService.get<string>(Keys.encPrivateKey)
      if (encPrivateKey == null) {
        return false
      }

      const encKey = await this.getEncKey(key)
      const privateKey = await this.decryptToBytes(new EncString(encPrivateKey), encKey!)
      await this.cryptoFunctionService.rsaExtractPublicKey(privateKey!)
    } catch (e) {
      return false
    }

    return true
  }

  // Helpers

  private privateKeyStorageKey(type: AsymmetricKeyType): string {
    const storageKey = PrivateKeyStorageKeys[type]
    if (storageKey == null) {
      throw new Error('Unsupported key type.')
    }
    return storageKey
  }

  private async mlKemEncrypt(data: ArrayBuffer, publicKey: ArrayBuffer): Promise<EncString> {
    const [encapsulatedKey, sharedSecret] = await this.cryptoFunctionService.kemEncapsulate(
      publicKey,
      'mlkem768-p384'
    )
    const wrapKey = await this.makeKemWrapKey(sharedSecret)
    const inner = await this.encrypt(data, wrapKey)
    return new EncString(
      EncryptionType.MlKem768P384_AesCbc256_HmacSha256_B64,
      inner.data,
      inner.iv,
      inner.mac,
      Utils.fromBufferToB64(encapsulatedKey)
    )
  }

  private async mlKemDecrypt(
    encString: EncString,
    privateKey?: ArrayBuffer | null
  ): Promise<ArrayBuffer> {
    if (
      encString.encapsulatedKey == null ||
      encString.iv == null ||
      encString.data == null ||
      encString.mac == null
    ) {
      throw new Error('encPieces unavailable.')
    }

    if (privateKey == null) {
      privateKey = await this.getPrivateKey(AsymmetricKeyType.MlKem768P384)
    }
    if (privateKey == null) {
      throw new Error('No post-quantum private key.')
    }

    const sharedSecret = await this.cryptoFunctionService.kemDecapsulate(
      Utils.fromB64ToArray(encString.encapsulatedKey).buffer as ArrayBuffer,
      privateKey,
      'mlkem768-p384'
    )
    const wrapKey = await this.makeKemWrapKey(sharedSecret)
    const inner = new EncString(
      EncryptionType.AesCbc256_HmacSha256_B64,
      encString.data,
      encString.iv,
      encString.mac
    )
    const decValue = await this.decryptToBytes(inner, wrapKey)
    if (decValue == null) {
      throw new Error('Unable to decrypt with post-quantum private key.')
    }
    return decValue
  }

  // Identifies a share key without revealing it. Sent as `key_id` with writes to a share, so the
  // server can reject a write made with a key the share was rotated away from.
  // See docs/post-quantum/format.md#share-key-id
  async getShareKeyId(key: SymmetricCryptoKey): Promise<string> {
    const cached = this.shareKeyIds.get(key)
    if (cached != null) {
      return cached
    }
    const id = Utils.fromBufferToB64(
      await this.cryptoFunctionService.hkdf(key.key, 'locker-share-key-id', 'v1', 16, 'sha256')
    )
    this.shareKeyIds.set(key, id)
    return id
  }

  // KEM shared secret -> 64-byte AES-256-CBC + HMAC-SHA256 key.
  private async makeKemWrapKey(sharedSecret: ArrayBuffer): Promise<SymmetricCryptoKey> {
    const key = await this.cryptoFunctionService.hkdf(
      sharedSecret,
      'locker-kem-key-wrap',
      'mlkem768-p384-aes256cbc-hmacsha256-v1',
      64,
      'sha256'
    )
    return new SymmetricCryptoKey(key, EncryptionType.AesCbc256_HmacSha256_B64)
  }

  private async shouldStoreKey() {
    const vaultTimeout = await this.storageService.get<number>(ConstantsService.vaultTimeoutKey)
    const biometricUnlock = await this.storageService.get<boolean>(
      ConstantsService.biometricUnlockKey
    )

    const biometricsEnabled = biometricUnlock && this.platformUtilService.supportsSecureStorage()
    const noVaultTimeout = vaultTimeout == null

    return noVaultTimeout || biometricsEnabled
  }

  private async aesEncrypt(data: ArrayBuffer, key: SymmetricCryptoKey): Promise<EncryptedObject> {
    const obj = new EncryptedObject()
    obj.key = (await this.getKeyForEncryption(key)) as SymmetricCryptoKey
    obj.iv = await this.cryptoFunctionService.randomBytes(16)
    obj.data = await this.cryptoFunctionService.aesEncrypt(data, obj.iv, obj.key.encKey!)

    if (obj.key.macKey != null) {
      const macData = new Uint8Array(obj.iv.byteLength + obj.data.byteLength)
      macData.set(new Uint8Array(obj.iv), 0)
      macData.set(new Uint8Array(obj.data), obj.iv.byteLength)
      obj.mac = await this.cryptoFunctionService.hmac(macData.buffer, obj.key.macKey, 'sha256')
    }

    return obj
  }

  private async aesDecryptToUtf8(
    encType: EncryptionType,
    data: string,
    iv: string,
    mac: string,
    key: SymmetricCryptoKey
  ): Promise<string | null> {
    const keyForEnc = await this.getKeyForEncryption(key)
    const theKey = this.resolveLegacyKey(encType, keyForEnc!)

    if (theKey.macKey != null && mac == null) {
      this.logService.error('mac required.')
      return null
    }

    if (theKey.encType !== encType) {
      this.logService.error('encType unavailable.')
      return null
    }

    const fastParams = this.cryptoFunctionService.aesDecryptFastParameters(data, iv, mac, theKey)
    if (fastParams.macKey != null && fastParams.mac != null) {
      const computedMac = await this.cryptoFunctionService.hmacFast(
        fastParams.macData,
        fastParams.macKey,
        'sha256'
      )
      const macsEqual = await this.cryptoFunctionService.compareFast(fastParams.mac, computedMac)
      if (!macsEqual) {
        this.logService.error('mac failed.')
        return null
      }
    }

    return this.cryptoFunctionService.aesDecryptFast(fastParams)
  }

  private async aesDecryptToBytes(
    encType: EncryptionType,
    data: ArrayBuffer,
    iv: ArrayBuffer,
    mac: ArrayBuffer,
    key: SymmetricCryptoKey
  ): Promise<ArrayBuffer | null> {
    const keyForEnc = await this.getKeyForEncryption(key)
    const theKey = this.resolveLegacyKey(encType, keyForEnc!)

    if (theKey.macKey != null && mac == null) {
      return null
    }

    if (theKey.encType !== encType) {
      return null
    }

    if (theKey.macKey != null && mac != null) {
      const macData = new Uint8Array(iv.byteLength + data.byteLength)
      macData.set(new Uint8Array(iv), 0)
      macData.set(new Uint8Array(data), iv.byteLength)
      const computedMac = await this.cryptoFunctionService.hmac(
        macData.buffer,
        theKey.macKey,
        'sha256'
      )
      if (computedMac === null) {
        return null
      }

      const macsMatch = await this.cryptoFunctionService.compare(mac, computedMac)
      if (!macsMatch) {
        this.logService.error('mac failed.')
        return null
      }
    }

    return await this.cryptoFunctionService.aesDecrypt(data, iv, theKey.encKey!)
  }

  private async getKeyForEncryption(key?: SymmetricCryptoKey): Promise<SymmetricCryptoKey | null> {
    if (key != null) {
      return key
    }

    const encKey = await this.getEncKey()
    if (encKey != null) {
      return encKey
    }

    return await this.getKey()
  }

  private resolveLegacyKey(encType: EncryptionType, key: SymmetricCryptoKey): SymmetricCryptoKey {
    if (
      encType === EncryptionType.AesCbc128_HmacSha256_B64 &&
      key.encType === EncryptionType.AesCbc256_B64
    ) {
      // Old encrypt-then-mac scheme, make a new key
      if (this.legacyEtmKey == null) {
        this.legacyEtmKey = new SymmetricCryptoKey(key.key, EncryptionType.AesCbc128_HmacSha256_B64)
      }
      return this.legacyEtmKey
    }

    return key
  }

  private async stretchKey(key: SymmetricCryptoKey): Promise<SymmetricCryptoKey> {
    const newKey = new Uint8Array(64)
    const encKey = await this.cryptoFunctionService.hkdfExpand(key.key, 'enc', 32, 'sha256')
    const macKey = await this.cryptoFunctionService.hkdfExpand(key.key, 'mac', 32, 'sha256')
    newKey.set(new Uint8Array(encKey))
    newKey.set(new Uint8Array(macKey), 32)
    return new SymmetricCryptoKey(newKey.buffer)
  }

  private async hashPhrase(hash: ArrayBuffer, minimumEntropy: number = 64) {
    const entropyPerWord = Math.log(EEFLongWordList.length) / Math.log(2)
    let numWords = Math.ceil(minimumEntropy / entropyPerWord)

    const hashArr = Array.from(new Uint8Array(hash))
    const entropyAvailable = hashArr.length * 4
    if (numWords * entropyPerWord > entropyAvailable) {
      throw new Error('Output entropy of hash function is too small')
    }

    const phrase: string[] = []
    let hashNumber = bigInt.fromArray(hashArr, 256)
    while (numWords--) {
      const remainder = hashNumber.mod(EEFLongWordList.length)
      hashNumber = hashNumber.divide(EEFLongWordList.length)
      phrase.push(EEFLongWordList[remainder as any])
    }
    return phrase
  }

  private async buildEncKey(
    key: SymmetricCryptoKey,
    encKey: ArrayBuffer
  ): Promise<[SymmetricCryptoKey, EncString]> {
    let encKeyEnc: EncString | null = null
    if (key.key.byteLength === 32) {
      const newKey = await this.stretchKey(key)
      encKeyEnc = await this.encrypt(encKey, newKey)
    } else if (key.key.byteLength === 64) {
      encKeyEnc = await this.encrypt(encKey, key)
    } else {
      throw new Error('Invalid key size.')
    }
    return [new SymmetricCryptoKey(encKey), encKeyEnc]
  }

  // Secrets Manager: wraps a project key for another member, with their post-quantum key if they
  // have one, otherwise RSA.
  async generateMemberKey(
    publicKey: string | null | undefined,
    org: any,
    pqPublicKey?: string | null
  ): Promise<string> {
    const orgKey = await this.getOrgKey(org.id)
    if (orgKey == null) {
      throw new Error('Cannot generate member key. No project key.')
    }
    const key = await this.encryptToRecipient(orgKey.key, { publicKey, pqPublicKey })
    if (key == null) {
      throw new Error('Public key unavailable.')
    }
    return key.encryptedString!
  }
}
