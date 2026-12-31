import { CipherRepromptType } from '../../enums/cipherRepromptType'
import { CipherType } from '../../enums/cipherType'

import { CipherData } from '../data/cipherData'

import { CipherView } from '../view/cipherView'

import Domain from './domainBase'

import { Attachment } from './attachment'
import { Card } from './card'
import { EncString } from './encString'
import { Field } from './field'
import { Identity } from './identity'
import { Login } from './login'
import { Password } from './password'
import { SecureNote } from './secureNote'
import { Secret } from './secret'
import { Environment } from './environment'
import { LeakedSecret } from './leakedSecret'
import { SymmetricCryptoKey } from './symmetricCryptoKey'

export class Cipher extends Domain {
  id: string
  organizationId: string
  folderId: string
  name: EncString
  notes: EncString
  type: CipherType
  favorite: boolean
  organizationUseTotp: boolean
  edit: boolean
  viewPassword: boolean
  creationDate: Date
  updatedDate: Date
  revisionDate: Date
  localData: any
  login: Login
  identity: Identity
  card: Card
  secureNote: SecureNote
  secret: Secret
  environment: Environment
  leakedSecret: LeakedSecret
  attachments: Attachment[]
  fields: Field[]
  passwordHistory: Password[]
  collectionIds: string[]
  deletedDate: Date
  reprompt: CipherRepromptType
  environmentId: string
  lastUseDate: number
  numUse: number
  // ID of the share key this cipher was just encrypted with (see CryptoService.getShareKeyId).
  // Set by CipherService.encrypt, sent with the request, never stored.
  keyId: string

  constructor (
    obj?: CipherData,
    alreadyEncrypted: boolean = false,
    localData: any = null
  ) {
    super()
    if (obj == null) {
      return
    }

    this.buildDomainModel(
      this,
      obj,
      {
        id: null,
        userId: null,
        organizationId: null,
        folderId: null,
        name: null,
        notes: null
      },
      alreadyEncrypted,
      ['id', 'userId', 'organizationId', 'folderId']
    )

    this.type = obj.type
    this.favorite = obj.favorite
    this.organizationUseTotp = obj.organizationUseTotp
    this.edit = obj.edit
    if (obj.viewPassword != null) {
      this.viewPassword = obj.viewPassword
    } else {
      this.viewPassword = true // Default for already synced Ciphers without viewPassword
    }
    this.creationDate =
      obj.creationDate != null ? new Date(obj.creationDate) : null
    this.updatedDate =
      obj.updatedDate != null ? new Date(obj.updatedDate) : null
    this.revisionDate =
      obj.revisionDate != null ? new Date(obj.revisionDate) : null
    this.collectionIds = obj.collectionIds || []
    this.localData = localData
    this.deletedDate =
      obj.deletedDate != null ? new Date(obj.deletedDate) : null
    this.reprompt = obj.reprompt
    this.environmentId = obj.environmentId || null
    this.lastUseDate = obj.lastUseDate
    this.numUse = obj.numUse

    switch (this.type) {
    case CipherType.Login:
    case CipherType.MasterPassword:
      this.login = new Login(obj.login, alreadyEncrypted)
      break
    case CipherType.SecureNote:
      this.secureNote = new SecureNote(obj.secureNote, alreadyEncrypted)
      break
    case CipherType.Card:
      this.card = new Card(obj.card, alreadyEncrypted)
      break
    case CipherType.Identity:
      this.identity = new Identity(obj.identity, alreadyEncrypted)
      break
    case CipherType.Secret:
      this.secret = new Secret(obj.secret, alreadyEncrypted)
      break
    case CipherType.Environment:
      this.environment = new Environment(obj.environment, alreadyEncrypted)
      break
    case CipherType.LeakedSecret:
      this.leakedSecret = new LeakedSecret(obj.leakedSecret, alreadyEncrypted)
      break
    default:
      break
    }

    if (obj.attachments != null) {
      this.attachments = obj.attachments.map(
        a => new Attachment(a, alreadyEncrypted)
      )
    } else {
      this.attachments = []
    }

    if (obj.fields != null) {
      this.fields = obj.fields.map(f => new Field(f, alreadyEncrypted))
    } else {
      this.fields = []
    }

    if (obj.passwordHistory != null) {
      this.passwordHistory = obj.passwordHistory.map(
        ph => new Password(ph, alreadyEncrypted)
      )
    } else {
      this.passwordHistory = []
    }
  }

  async decrypt (encKey?: SymmetricCryptoKey): Promise<CipherView> {
    // @ts-ignore
    const model = new CipherView(this)

    await this.decryptObj(
      model,
      {
        name: null,
        notes: null
      },
      this.organizationId,
      encKey
    )

    switch (this.type) {
    case CipherType.Login:
    case CipherType.MasterPassword:
      model.login = await this.login?.decrypt(this.organizationId, encKey)
      break
    case CipherType.SecureNote:
      model.secureNote = await this.secureNote?.decrypt(
        this.organizationId,
        encKey
      )
      break
    case CipherType.Card:
      model.card = await this.card?.decrypt(this.organizationId, encKey)
      break
    case CipherType.Identity:
      model.identity = await this.identity?.decrypt(
        this.organizationId,
        encKey
      )
      break
    case CipherType.Secret:
      model.secret = await this.secret?.decrypt(this.organizationId, encKey)
      break
    case CipherType.Environment:
      model.environment = await this.environment?.decrypt(this.organizationId, encKey)
      break
    case CipherType.LeakedSecret:
      model.leakedSecret = await this.leakedSecret?.decrypt(this.organizationId, encKey)
      break
    default:
      break
    }

    const orgId = this.organizationId

    if (this.attachments != null && this.attachments.length > 0) {
      const attachments: any[] = []
      await this.attachments.reduce((promise, attachment) => {
        return promise
          .then(() => {
            return attachment.decrypt(orgId, encKey)
          })
          .then(decAttachment => {
            attachments.push(decAttachment)
          })
      }, Promise.resolve())
      model.attachments = attachments
    }

    if (this.fields != null && this.fields.length > 0) {
      const fields: any[] = []
      await this.fields.reduce((promise, field) => {
        return promise
          .then(() => {
            return field.decrypt(orgId, encKey)
          })
          .then(decField => {
            fields.push(decField)
          })
      }, Promise.resolve())
      model.fields = fields
    }

    if (this.passwordHistory != null && this.passwordHistory.length > 0) {
      const passwordHistory: any[] = []
      await this.passwordHistory.reduce((promise, ph) => {
        return promise
          .then(() => {
            return ph.decrypt(orgId, encKey)
          })
          .then(decPh => {
            passwordHistory.push(decPh)
          })
      }, Promise.resolve())
      model.passwordHistory = passwordHistory
    }

    return model
  }

  toCipherData (userId: string): CipherData {
    const c = new CipherData()
    c.id = this.id
    c.organizationId = this.organizationId
    c.folderId = this.folderId
    c.userId = this.organizationId != null ? userId : null
    c.edit = this.edit
    c.viewPassword = this.viewPassword
    c.organizationUseTotp = this.organizationUseTotp
    c.favorite = this.favorite
    c.revisionDate =
      this.revisionDate != null ? this.revisionDate.toISOString() : null
    c.type = this.type
    c.collectionIds = this.collectionIds
    c.deletedDate =
      this.deletedDate != null ? this.deletedDate.toISOString() : null
    c.reprompt = this.reprompt
    c.environmentId = this.environmentId

    this.buildDataModel(this, c, {
      name: null,
      notes: null
    })

    switch (c.type) {
    case CipherType.Login:
    case CipherType.MasterPassword:
      c.login = this.login?.toLoginData()
      break
    case CipherType.SecureNote:
      c.secureNote = this.secureNote?.toSecureNoteData()
      break
    case CipherType.Card:
      c.card = this.card?.toCardData()
      break
    case CipherType.Identity:
      c.identity = this.identity?.toIdentityData()
      break
    case CipherType.Secret:
      c.secret = this.secret?.toSecretData()
      break
    case CipherType.Environment:
      c.environment = this.environment?.toEnvironmentData()
      break
    case CipherType.LeakedSecret:
      c.leakedSecret = this.leakedSecret?.toLeakSecretData()
      break
    default:
      break
    }

    if (this.fields != null) {
      c.fields = this.fields.map(f => f.toFieldData())
    }
    if (this.attachments != null) {
      c.attachments = this.attachments.map(a => a.toAttachmentData())
    }
    if (this.passwordHistory != null) {
      c.passwordHistory = this.passwordHistory.map(ph =>
        ph.toPasswordHistoryData()
      )
    }
    return c
  }
}
