# Post-quantum key migration, phase 4: backend changes

**Context.** Since phase 2, users can have a second, quantum-safe key pair (ML-KEM-768 + ECDH P-384), and since phase 3 senders use it when the recipient has one. Keys wrapped for another user with that key pair start with `7.`. RSA ones start with another number (`4.`, `6.`), or with none.

In phase 4, owners move their existing shares to the PQ key pair, and grantors do the same for emergency access. The client does all the crypto. The backend needs two endpoints, a `key_type` field in two responses, and possibly a small notification change. The client flow is in [README.md](README.md#phase-4-move-shares-and-emergency-access-to-pq).

All paths below are under `/v3/cystack_platform/pm`.

## Summary

| Endpoint | Change |
| --- | --- |
| `POST /sharing/:organization_id/rotate_key` (new) | replace a share's key and re-encrypted items in one transaction |
| `PUT /emergency_access/:contact_id/key` (new) | replace an emergency access key, as the grantor |
| `GET /sharing/my_share` | add `key_type` to each member and group member |
| `GET /emergency_access/trusted` | add `key_type` to each contact |
| `member_to_group_share` notification | remember which emails were already added |

Old copies are **overwritten**, not kept: nothing may keep the old value (no soft delete, no history table).

## 1. Rotate a share key

The owner replaces the share key, every member's copy of it, and the items encrypted with it, all at once. Today an owner can only stop sharing and share again. That isn't atomic, makes every member accept again, and loses groups and folder placement. This endpoint keeps the share as it is and only swaps the key.

```
POST /v3/cystack_platform/pm/sharing/:organization_id/rotate_key
Authorization: Bearer <access token>

{
  "sharing_key": "7.xxx|yyy|zzz|www",
  "cipher": { "id": "...", "lastKnownRevisionDate": "...", ...same cipher shape as PUT /sharing },
  "folder": { "id": "...", "name": "2.xxx|yyy|zzz", "ciphers": [ ...same cipher shape, each with lastKnownRevisionDate ] },
  "members": [ { "id": "<member id>", "key": "7.xxx|yyy|zzz|www" } ],
  "groups": [ { "id": "<group id>", "members": [ { "username": "<email>", "key": "7.xxx|yyy|zzz|www" } ] } ],
  "remove_members": [ "<member id>" ]
}
```

- `sharing_key` is the owner's own copy, as in `PUT /sharing`.
- Send `cipher` for a shared item or `folder` for a shared folder, not both.
- `remove_members` and `groups` may be empty.

**Checks.** Reject the whole request if any of these fails:

- The caller owns the share.
- `sharing_key` and every `key` start with `7.`.
- Every member and group member who gets a key has a `pq_public_key`.
- Every member and group member who **holds a key now** is either in `members` / `groups` or in `remove_members`. This makes sure no RSA copy is left behind, and catches a member added while the client was working. Members with no key yet (invited but not registered, or accepted but not confirmed) don't need to be listed, and keep their null key.
- Every cipher of the share is in the request, and its `lastKnownRevisionDate` matches the stored revision date. Otherwise a member's recent edit would be overwritten.

**Then, in one transaction:**

- Replace the owner's key, every listed member key and group member key.
- Replace the ciphers and the folder name.
- Delete the members in `remove_members`, as stopping sharing for a member does.
- Keep the organization ID, member status, role, `hide_passwords`, groups and each member's folder placement.
- Send no invitations or emails.

| Response | When |
| --- | --- |
| `200 {}` | rotated |
| `400` | a key isn't type 7, a member has no PQ key, a cipher of the share is missing, or other validation |
| `403` | the caller isn't the owner |
| `404` | no such share |
| `409 { "code": "members_changed" }` | a member who holds a key is neither given a new key nor removed |
| `409 { "code": "revision_conflict" }` | a cipher changed since the client read it |

On 409 the client syncs and tries again.

**Optional.** After a rotation, reject a cipher update for this share whose `lastKnownRevisionDate` is older than the rotation. That stops a member's device that hasn't synced yet from saving an item encrypted with the old key. If cipher updates already check `lastKnownRevisionDate`, nothing more is needed.

## 2. Re-wrap an emergency access key

The grantor wraps their own key again with the grantee's PQ key. Today this would mean deleting the contact and inviting them again.

```
PUT /v3/cystack_platform/pm/emergency_access/:contact_id/key
Authorization: Bearer <access token>

{
  "key": "7.xxx|yyy|zzz|www"
}
```

- Only the grantor may call it.
- `key` must start with `7.`, and the grantee must have a `pq_public_key`.
- The contact must already have a stored key.
- Replace the stored key. Keep the status, the wait time and everything else.

| Response | When |
| --- | --- |
| `200 {}` | replaced |
| `400` | the key isn't type 7, the grantee has no PQ key, or the contact has no key yet |
| `403` | the caller isn't the grantor |
| `404` | no such contact |
| `409` | a recovery is in progress (requested or approved) |

## 3. Key type on share members and emergency contacts

The owner of a share never receives members' copies of the share key, and the grantor never receives the stored emergency access key, so neither can tell RSA from PQ. The client uses `key_type` to show which shares and contacts still have an RSA copy.

Add `key_type` to:

- `GET /sharing/my_share`: each member and each group member, including the owner's own row.
- `GET /emergency_access/trusted`: each contact.

| Stored key | `key_type` |
| --- | --- |
| none (invited but not registered, accepted but not confirmed) | `null` |
| starts with a number and `.`, e.g. `7.…` or `4.…` | that number, e.g. `7` or `4` |
| has no prefix (old RSA format) | `3` |

A key with no prefix is RSA (type 3, see [format.md](format.md#compatibility-rules)). It must not come back as `null`, or the client would think there is nothing to update.

## 4. New group member notification

When someone joins a group, the share owner gets a `member_to_group_share` notification with `metadata: { sharing_id, group_id, emails, clicked }`. If some new members have no PQ key, the owner can choose to add only the ones who have one. The others wait, so the notification must stay open and remember who was added. The owner's other choices (clone, or share now with RSA) close the notification as today.

- The client marks it with the existing read call and `metadata`. It sends `clicked: false` plus `added_emails` (the emails added so far) after a partial add, and `clicked: true` once every email is added or the owner dismisses it.
- **Confirm:** that endpoint saves these `metadata` fields as sent, and `clicked: false` keeps the notification open. If it doesn't, store `added_emails` on the notification and accept it there. That is the only change needed.
- No change to `POST /sharing/:organization_id/groups/:group_id`: the client sends only the members it can add.

## Rollout

- Shares and emergency keys created during phase 3 already store a type per copy, so `key_type` reports them correctly. Nothing is migrated.
- Clients call these endpoints only for accounts with `kdf_version == 2` (see [README.md](README.md#testing-on-prod)). The endpoints themselves must work for any account.
- The field sizes from phase 2 also apply here: a type-7 key is about 1.7 KB. Check the member key column, the group member key column and the emergency access key column.
