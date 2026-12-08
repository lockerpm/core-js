# Post-quantum key migration, phase 2: backend changes

**Context.** Today each user has one RSA key pair, used to share keys between users: org keys, item shares, emergency access. We are adding a second, quantum-safe key pair per user (ML-KEM-768 + ECDH P-384). The RSA pair stays unchanged for now.

All paths below are under `/v3/cystack_platform/pm`. Every new field is optional, so clients that don't know about it keep working.

## Summary

| Endpoint                                                                     | Change                                 |
| ---------------------------------------------------------------------------- | -------------------------------------- |
| `GET /sync`, `GET /sync/profile`                                             | `profile.pqPrivateKey` in the response |
| `POST /users/session`, `POST /users/session/otp`, `POST /users/access_token` | `pq_private_key` in the response       |
| `POST /users/register`                                                       | accept `pq_keys` in the request        |
| `POST /users/reset_password`                                                 | accept `pq_keys`, replace the old pair |
| `POST /enterprises/:enterprise_id/add_members`                               | accept `pq_keys` per member            |
| `POST /users/me/pq_keys` (new)                                               | upload the pair for an existing user   |
| Account deletion                                                             | delete the pair                        |

## 1. Storage

Add two nullable fields to the user:

| Field                      | Content                           | Size today            |
| -------------------------- | --------------------------------- | --------------------- |
| `pq_public_key`            | base64, 1,281 bytes decoded       | 1,708 chars (fixed)   |
| `pq_encrypted_private_key` | EncString `2.<iv>\|<data>\|<mac>` | 264 chars (allow 512) |

## 2. Return the private key

The client needs the encrypted PQ private key wherever it gets `private_key` today. Return null if the user has none.

- `GET /sync` (in `profile`) and `GET /sync/profile`: add `pqPrivateKey`, camelCase like `privateKey`.
- `POST /users/session`, `POST /users/session/otp` and `POST /users/access_token`: add `pq_private_key`, next to `private_key`.

## 3. Accept the pair when an account is created or reset

These requests already send `keys: { public_key, encrypted_private_key }`. Add an optional sibling with the same shape:

```json
"pq_keys": {
  "public_key": "<base64>",
  "encrypted_private_key": "2.xxx|yyy|zzz"
}
```

- `POST /users/register`: store it.
- `POST /enterprises/:enterprise_id/add_members`: store it, for each item in `members`.
- `POST /users/reset_password`: store it, **replacing** the old pair. If `pq_keys` is missing, **clear** the old pair. The account gets a new symmetric key, so the old encrypted private key can't be decrypted anymore. See section 5.

## 4. New endpoint: upload the pair for an existing user

Clients call this once, after an unlock, for users who don't have a PQ key yet.

```
POST /v3/cystack_platform/pm/users/me/pq_keys
Authorization: Bearer <access token>

{
  "master_password_hash": "<same hash as POST /users/me/password>",
  "public_key": "<base64>",
  "encrypted_private_key": "2.xxx|yyy|zzz"
}
```

| Response | When                                                       |
| -------- | ---------------------------------------------------------- |
| `200 {}` | stored                                                     |
| `400`    | validation failed                                          |
| `401`    | `master_password_hash` is wrong                            |
| `409`    | the user already has a PQ key; **never overwrite it here** |

## 5. Next phase, can be done now

Senders will need the recipient's PQ public key in phase 3. Wherever a response includes a user's `public_key`, add `pq_public_key` next to it, or null if the user has none:

- `GET /sharing/public_key`
- `GET /emergency_access/:contact_id/public_key`
- `GET /enterprises/user_groups/:group_id/members` (each member)
- any other response that includes `public_key`

`POST /emergency_access/:contact_id/view` returns the grantor's `private_key`. Also return the grantor's `pq_private_key`, because org keys will be wrapped with the PQ key starting in phase 3.

## Rollout

- Every field is optional. Old web, desktop, extension and mobile clients ignore the new fields and keep working with RSA.
- Clients start generating and uploading PQ keys only after this ships. Tell the frontend team when it is deployed.
- **Prod test gate: `kdf_version == 2`.** Until there is a feature flag, clients create a PQ key pair only for accounts with `kdf_version` exactly 2. Every account is at 1 today.
  - `kdf_version` 2 is reserved for this test. The next real KDF version is **3**.
  - To add a tester, set their `kdf_version` to 2. Accept 2 wherever `kdf_version` is validated. Pick internal accounts only: once a key is uploaded it stays.
  - Clients read `kdf_version` at login, so the tester must log in again after the change.
- **Open:** what happens to `pq_encrypted_private_key` on a master password change or key rotation sent by a client that doesn't know about PQ keys (mobile, older web builds). If the account's symmetric key changes and the PQ private key isn't re-encrypted, it can't be decrypted anymore, and the 409 on `POST /users/me/pq_keys` blocks a new upload.
- Once every supported client sends `pq_keys`, we can make it required on register, reset password and add members.
