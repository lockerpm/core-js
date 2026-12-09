import { BaseResponse } from './baseResponse'

import { KdfType } from '../../enums/kdfType'

export class IdentityTokenResponse extends BaseResponse {
  accessToken: string
  expiresIn: number
  refreshToken: string
  tokenType: string

  resetMasterPassword: boolean
  privateKey: string
  pqPrivateKey: string
  key: string
  twoFactorToken: string
  kdf: KdfType
  kdfIterations: number
  kdfVersion: number
  kdfMemory: number
  kdfParallelism: number

  constructor(response: any) {
    super(response)
    this.accessToken = response.access_token
    this.expiresIn = response.expires_in
    this.refreshToken = response.refresh_token
    this.tokenType = response.token_type

    this.resetMasterPassword = this.getResponseProperty('ResetMasterPassword')
    this.privateKey = this.getResponseProperty('PrivateKey')
    this.pqPrivateKey = this.getResponseProperty('PqPrivateKey')
    this.key = this.getResponseProperty('Key')
    this.twoFactorToken = this.getResponseProperty('TwoFactorToken')
    this.kdf = this.getResponseProperty('Kdf')
    // Locker's own APIs return snake_case KDF fields; accept both spellings.
    this.kdfIterations =
      this.getResponseProperty('KdfIterations') ?? this.getResponseProperty('kdf_iterations')
    this.kdfVersion =
      this.getResponseProperty('KdfVersion') ?? this.getResponseProperty('kdf_version')
    this.kdfMemory = this.getResponseProperty('KdfMemory') ?? this.getResponseProperty('kdf_memory')
    this.kdfParallelism =
      this.getResponseProperty('KdfParallelism') ?? this.getResponseProperty('kdf_parallelism')
  }
}
