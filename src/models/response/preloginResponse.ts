import { BaseResponse } from './baseResponse'

import { KdfType } from '../../enums/kdfType'

export class PreloginResponse extends BaseResponse {
  kdf: KdfType
  kdfIterations: number
  kdfVersion: number
  kdfMemory: number
  kdfParallelism: number

  constructor(response: any) {
    super(response)
    // Locker's own APIs return snake_case KDF fields; accept both spellings.
    this.kdf = this.getResponseProperty('Kdf')
    this.kdfIterations =
      this.getResponseProperty('KdfIterations') ?? this.getResponseProperty('kdf_iterations')
    this.kdfVersion =
      this.getResponseProperty('KdfVersion') ?? this.getResponseProperty('kdf_version')
    this.kdfMemory = this.getResponseProperty('KdfMemory') ?? this.getResponseProperty('kdf_memory')
    this.kdfParallelism =
      this.getResponseProperty('KdfParallelism') ?? this.getResponseProperty('kdf_parallelism')
  }
}
