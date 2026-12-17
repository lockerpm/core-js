# Post-quantum key sharing: server API

How the client flows in [README.md](README.md) use the server. All paths are under `/v3/cystack_platform/pm`. Every PQ field is optional, so clients that don't know about them keep working with RSA.

A wrapped key of type 7 starts with `7.` and is about 1.7 KB ([format.md](format.md)). RSA ones start with another number (`4.`, `6.`) or have no header.

## Summary

| Endpoint | PQ part |
| --- | --- |
| `GET /sync`, `GET /sync/profile` | `profile.pqPrivateKey` |
| `POST /users/session`, `POST /users/session/otp`, `POST /users/access_token` | `pq_private_key` |
| `POST /users/register`, `POST /users/reset_password`, `POST /enterprises/:enterprise_id/add_members` | optional `pq_keys` |
| `POST /users/me/pq_keys` | upload the pair for an existing user |
| `GET /sharing/public_key`, `GET /emergency_access/:contact_id/public_key`, `GET /enterprises/user_groups/:group_id/members` | `pq_public_key` next to `public_key` |
| `POST /emergency_access/:contact_id/view` | the grantor's `pq_private_key` next to `private_key` |
| `GET /sharing/my_share` | `key_type` per member and group member, `owner_key_type` per share |
| `GET /emergency_access/trusted` | `key_type` per contact |
| `POST /sharing/:organization_id/rotate_key` | rotate a share key in place |
| `PUT /emergency_access/:contact_id/key` | re-wrap an emergency access key |
| `member_to_group_share` notification | `added_emails` in `metadata` |
| Writes to a share | `key_id`, and `409 share_key_changed` |

## Key pairs

The user has two nullable fields: `pq_public_key` (base64 of 1,281 bytes, 1,708 chars) and `pq_encrypted_private_key` (type 2 EncString, about 264 chars). Account deletion deletes them.

The encrypted private key is returned wherever `private_key` is: `pqPrivateKey` (camelCase) in the sync profile, `pq_private_key` in the login responses. Null if the user has none.

**At register, reset password and enterprise add members** (per member), the request may carry, next to `keys`:

```json
"pq_keys": { "public_key": "<base64>", "encrypted_private_key": "2.xxx|yyy|zzz" }
```

Reset password replaces the old pair with it, or **clears** the old pair if it is missing.

**Upload for an existing user:**

```
POST /users/me/pq_keys

{
  "master_password_hash": "<same hash as POST /users/me/password>",
  "public_key": "<base64>",
  "encrypted_private_key": "2.xxx|yyy|zzz"
}
```

| Response | When |
| --- | --- |
| `200 {}` | stored |
| `400` | validation failed |
| `401` | wrong `master_password_hash` |
| `409` | the user already has a PQ key. It is never overwritten here. |

## `key_type`

The type of a stored copy of a key, read by the server from the stored value:

- `GET /sharing/my_share`, on each share:
  - `members[].key_type`: direct members only (role admin, manager, member or viewer). The owner is never in `members`.
  - `groups[].members[].key_type`: members added through that group.
  - `owner_key_type`, next to `members` and `groups`: the owner's own copy.
- `GET /emergency_access/trusted`: `key_type` on each contact.

Values:

| Stored key | `key_type` |
| --- | --- |
| none (invited but not registered, accepted but not confirmed, or left out waiting for a PQ key) | `null` |
| starts with a number and `.` | that number: `7` for PQ, `4` or `6` for RSA |
| no header (old RSA format) | `3` |

## Rotate a share key

Replaces the owner's key, every member's and group member's copy, and the share's ciphers, in one transaction. Old copies are overwritten, not kept.

```
POST /sharing/:organization_id/rotate_key

{
  "sharing_key": "7.…",
  "key_id": "<base64, 24 chars>",
  "cipher": { "id": "...", "lastKnownRevisionDate": "...", ...same cipher shape as PUT /sharing },
  "folder": { "id": "...", "name": "2.…", "ciphers": [ ...same cipher shape, each with lastKnownRevisionDate ] },
  "members": [ { "id": "<member id>", "key": "7.…" } ],
  "groups": [ { "id": "<group id>", "members": [ { "username": "<email>", "key": "7.…" } ] } ],
  "remove_members": [ "<member id>" ]
}
```

- `sharing_key` is the owner's own copy. Send `cipher` for a shared item or `folder` for a shared folder, not both.
- Every key must be type 7, and everyone who gets a key must have a `pq_public_key`.
- Everyone who **holds a key now** must be in `members` / `groups` or in `remove_members`. Those with no key yet are left as they are.
- Every cipher of the share must be sent, with a `lastKnownRevisionDate` equal to the stored one.
- Members keep their status, role, `hide_passwords`, groups and folder placement. No invitations or emails. `remove_members` are removed as when stopping sharing for a member. Groups can't be removed here.
- Every replaced cipher gets a new revision date, and the share stores `key_id`.
- Afterwards, members and the owner's other devices get `cipher_update` (and `collection_update` for a folder), and their account revision date is bumped.

| Response | When |
| --- | --- |
| `200 {}` | rotated |
| `400` | a key isn't type 7, someone has no PQ key, a cipher is missing, or other validation |
| `403` | not the owner |
| `404` | no such share |
| `409 { "code": "members_changed" }` | someone who holds a key is neither given a new key nor removed |
| `409 { "code": "revision_conflict" }` | a cipher changed since the client read it |

## Re-wrap an emergency access key

```
PUT /emergency_access/:contact_id/key

{ "key": "7.…" }
```

Grantor only. The key must be type 7, the grantee must have a `pq_public_key`, and the contact must already have a key. Replaces it and keeps everything else.

| Response | When |
| --- | --- |
| `200 {}` | replaced |
| `400` | not type 7, the grantee has no PQ key, or the contact has no key yet |
| `403` | not the grantor |
| `404` | no such contact |
| `409` | a recovery is requested or approved |

## New group member notification

`member_to_group_share` has `metadata: { sharing_id, group_id, emails, clicked }`. The client marks it with the existing read call and `metadata`:

- after adding only some emails: `clicked: false` and `added_emails` (all added so far). The notification stays open.
- once all are added or the owner dismisses it: `clicked: true`.

`POST /sharing/:organization_id/groups/:group_id` gets only the members the client could add.

## Share key ID

`key_id` identifies the key a write was encrypted with ([format.md](format.md#share-key-id)). The share stores it only from `rotate_key`; shares never rotated have none and skip the check.

If the share has a `key_id`, these writes must send the same value at the top level of the body, or they get `409 { "code": "share_key_changed" }`:

- `POST /ciphers` with `collectionIds` in a share
- `PUT /ciphers/:id` for a cipher in a share
- `PUT /ciphers/:id/share`, moving an item into an existing share
- `POST` and `PUT /sharing/:organization_id/folders/:folder_id/items`
- `PUT /sharing/:organization_id/folders/:folder_id` (folder rename)

Cipher objects nested inside these bodies may also carry `key_id`; the server ignores those. `PUT …/items` removes an item from the folder, so its cipher is encrypted with the user's own key, but the top-level `key_id` is still the share's.

Not checked: creating a share (`PUT /sharing`, `POST /sharing/multiple`) and stopping sharing.

**Revision check.** `PUT /ciphers/:id` for a cipher in a share rejects a `lastKnownRevisionDate` older than the stored one with `409 { "code": "revision_conflict" }`. The check is skipped when the field is missing (older clients).

The check and the write lock the sharing row, so they can't interleave with a rotation.
