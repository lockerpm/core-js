import { CipherWithIdRequest } from './cipherWithIdRequest'
import { FolderWithIdRequest } from './folderWithIdRequest'

export class UpdateKeyRequest {
  ciphers: CipherWithIdRequest[] = []
  folders: FolderWithIdRequest[] = []
  masterPasswordHash: string
  privateKey: string
  pqPrivateKey: string // re-encrypted with the new key, like privateKey
  key: string
}
