import { BaseResponse } from './baseResponse'

export class KeysResponse extends BaseResponse {
  privateKey: string
  publicKey: string
  pqPrivateKey: string
  pqPublicKey: string

  constructor(response: any) {
    super(response)
    this.privateKey = this.getResponseProperty('PrivateKey')
    this.publicKey = this.getResponseProperty('PublicKey')
    this.pqPrivateKey = this.getResponseProperty('PqPrivateKey')
    this.pqPublicKey = this.getResponseProperty('PqPublicKey')
  }
}
