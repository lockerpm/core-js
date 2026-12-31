# Post-quantum key sharing

Keys shared between users are wrapped with composite ML-KEM-768 + ECDH P-384 (EncryptionType 7) when the recipient has a post-quantum (PQ) key pair, and with RSA-2048 otherwise. Owners can move existing shares and emergency access to PQ.

| Doc                                                                  | What it holds                                          |
| -------------------------------------------------------------------- | ------------------------------------------------------ |
| [format.md](format.md)                                               | Byte format of keys, type 7 strings and the share key ID. Every client must follow it exactly. |
| [api.md](api.md)                                                     | Server endpoints and fields                            |
| [decisions.md](decisions.md)                                         | Why these algorithms, the test gate, Bitwarden references |
| [test-vector-mlkem768-p384.json](test-vector-mlkem768-p384.json)     | Official KEM test vectors                              |

[Supporting another client](#supporting-another-client) lists what desktop, extension and mobile need.

## What is protected

RSA (now ML-KEM) is used only to wrap a symmetric key for another user, and for the user's own copy of a share key:

- share keys (org keys): the owner's copy, each member's and each group member's
- emergency access keys: the grantor's vault key, wrapped for the grantee

The server stores all of these. Anyone who copies them now could decrypt RSA ones once a large quantum computer exists ("harvest now, decrypt later"). The symmetric layer (AES-256, HMAC, PBKDF2/Argon2id) is already quantum-safe and is unchanged.

## Key pairs

Every user has an RSA key pair. A user may also have one PQ key pair. Both are kept side by side; RSA is never removed.

| | RSA | PQ |
| --- | --- | --- |
| `AsymmetricKeyType` | `Rsa2048` | `MlKem768P384` |
| Public key on the server | `public_key` | `pq_public_key` |
| Encrypted private key | `privateKey` / `private_key` | `pqPrivateKey` / `pq_private_key` |
| Wraps to | types 3–6 (or no header) | type 7 |

The PQ private key is the 128-byte value from [format.md](format.md#keys), encrypted with the user's symmetric key as a type 2 EncString, the same way as the RSA private key. core-js stores it with `setEncPrivateKey(enc, AsymmetricKeyType.MlKem768P384)` from the sync profile or the login response, and derives the public key from it (`getPublicKey(type)`).

**Creating one.** After unlock and sync, the client calls `cryptoService.ensureKeyPair(MlKem768P384, upload)` (web: `ensurePqKeyPair` in `src/web-sh/src/utils/common/auth.js`):

- It does nothing if a PQ private key is already stored. That is why it must run after sync: before it, a user who has a key on the server would get a second one.
- Otherwise it makes a pair and calls `upload`, which sends `POST /users/me/pq_keys`. The pair is stored locally only after the upload succeeds.
- **409** means another device uploaded one first. Discard the new pair and sync the profile to take the server's. Never overwrite a key on the server.
- A failure here must never block unlocking.

Register, reset password and enterprise add members accept an optional `pq_keys` ([api.md](api.md#key-pairs)). Clients will send it only once PQ keys are released on every platform. Until then a new account has no PQ key, and only test accounts get one, on unlock ([test gate](#test-gate-kdf_version--2)). A reset password without `pq_keys` clears the old pair, because the account gets a new symmetric key; a test account gets a new pair on its next unlock.

**Whenever the user's symmetric key changes**, re-encrypt the PQ private key along with the RSA one (`UpdateKeyRequest.pqPrivateKey`). Otherwise it can't be decrypted anymore, and the 409 rule stops the client from making a new one.

## Test gate: `kdf_version >= 2`

There is no feature flag. Until there is, only accounts with `kdf_version` 2 or higher get the PQ features that change what a user sees or creates (web: `PQ_KEY_TEST_KDF_VERSION` in `utils/common/pq.js`). Every account is at 1; the backend sets 2 per account. Every other client check (`>= 1`, `< 1`) treats 2 like 1. A later KDF version would also turn PQ on for the accounts that get it.

| Gated (`kdf_version >= 2`) | Not gated: every account |
| --- | --- |
| Creating a PQ key pair on unlock | Storing and decrypting a PQ private key |
| The unsafe share and emergency access warnings | Re-encrypting it on key change |
| The "no PQ key" dialog when sharing | Wrapping to a recipient's PQ key |
| | Decrypting type 7 |
| | Sending `key_id` and handling its 409 |

The warnings and the dialog also require that the user has a PQ key (web: `pq.isPqWarningEnabled()`).

- `kdf_version` is read only from the login response, so a tester must log in again after the change.
- A key on the server stays there. Use internal accounts only. If the backend moves a tester back to another version, their key keeps working; only creation stops.

## Wrapping a key for another user

All wrapping goes through the generic API, never `rsaEncrypt` directly:

- `cryptoService.encryptToRecipient(data, { publicKey, pqPublicKey })` uses the PQ key if the recipient has one, otherwise RSA, and returns null if they have neither (not registered yet). The server returns `pq_public_key` next to `public_key` in every public key lookup.
- `cryptoService.makeShareKey()` wraps the owner's own copy with the owner's PQ key if they have one, otherwise RSA.
- web-sh: every member key goes through `encryptKeyToRecipient` / `clientGenerateMemberKey` in `utils/common/share.js`.

**Decrypting.** `cryptoService.decryptWithPrivateKey(enc, privateKeys?)` picks the private key from the type header: 7 uses the PQ key, 3–6 or no header use RSA. Emergency access "view" passes both of the grantor's private keys (`private_key` and `pq_private_key` from the server, decrypted with the grantor's vault key), because the grantor's share keys may be wrapped to either.

## Unsafe shares and emergency access

A share is only as strong as its weakest copy. A share is **unsafe** if any holder's copy of its key is not type 7.

The owner can't see members' copies, so the server reports the type of each copy ([api.md](api.md#key_type)): `key_type` on each member and group member in `GET /sharing/my_share`, `owner_key_type` on each share for the owner's own copy, and `key_type` on each contact in `GET /emergency_access/trusted`. `null` means no key yet and is not unsafe. The server reads the stored keys, so a client bug can't hide an unsafe share.

Shares created since PQ keys exist already wrap each copy to the holder's best key, so nothing is migrated in the background. The owner sees a warning and chooses to update. All of this is gated (above). Web code: `src/web-sh/src/utils/common/pq.js` and `src/web-sh/src/components/post-quantum/`.

### Sharing with someone who has no PQ key

When an owner shares with people who have a key pair but no PQ key, a dialog (`NoPqKeyChoice`) lists them and offers:

1. **Don't share with them** (default). The others are added. Left-out group members are sent with a null key, so the group is shared and they show as "waiting for a PQ key" in My Shares, with an **Add** action that checks again.
2. **Clone.** The others are added to the original. The item (or each item of a shared folder) is copied to a new personal item and shared with these people only, with RSA. Attachments are not copied, by design. Later edits to the original stay safe.
3. **Share now, rotate later.** These people get an RSA copy, and the share shows as unsafe until it is rotated.

Used everywhere someone is added to a share: new share, add member, confirm a pending member, add a group, and the new group member notification. Members with no key yet (invited, not registered) don't trigger it.

**New group member notification** (`member_to_group_share`). If every new member has a PQ key, **Add** adds them as before. Otherwise it opens the dialog. With "don't share", the members with a PQ key are added, and the notification stays open (`clicked: false`) and records `added_emails`; clicking again checks the rest. With "clone", each of the others gets the clone individually, not through the group. It closes (`clicked: true`) once everyone is added or the owner dismisses it.

### Rotating a share key

My Shares marks unsafe shares and offers **Update encryption**, for one share or several. The key is rotated in place with one request, `POST /sharing/:organization_id/rotate_key`, so members keep their access, role, groups and folder placement and get no new invitation.

1. Sync.
2. **Readiness.** Everyone who holds a key now must have a PQ key. If someone doesn't, the owner cancels or removes them. A group can only be removed as a whole: stop sharing the group first, then read the share again. With several shares, the owner picks: stop, only shares whose holders are all ready (default), or all, removing those without a PQ key.
3. `cryptoService.makeRotatedShareKey(recipients)` makes a new 64-byte key and wraps the owner's copy and every recipient's copy with PQ only. It throws if anyone has no PQ key. It also returns the new `keyId`.
4. Re-encrypt the item, or the folder name and every item of the folder, with the new key. Each cipher carries its `lastKnownRevisionDate`.
5. Send `rotate_key` with the keys, the ciphers, `key_id` and the members to remove. On 409 (`members_changed`, `revision_conflict`), sync and start again, up to 3 times.
6. Sync once at the end, so the new key is loaded, and reload My Shares.

### Emergency access

The grantor's vault key can only be re-wrapped, not rotated. A grantee who may already have copied the RSA-wrapped key keeps that ability; only rotating the vault key would fix that, and it is not supported.

- Contacts whose `key_type` isn't 7 are marked, and a notice shows.
- Once the grantee has a PQ key (`GET /emergency_access/:contact_id/public_key`), the grantor can wrap `encKey` to it and send `PUT /emergency_access/:contact_id/key`. Status and wait time stay; the grantee does nothing.
- Not allowed while a recovery is requested or approved.
- New invites and confirms use the grantee's best key, like shares.

## Stale share keys

After a rotation, a device that hasn't synced still holds the old share key in memory (`getOrgKey`). A write with it would leave the item unreadable to everyone who has synced. So every write to a rotated share carries the share's key ID, and the server rejects a stale one.

- **Key ID.** Derived from the share key ([format.md](format.md#share-key-id)), never assigned by the server. `cryptoService.getShareKeyId(key)`.
- **Sending it.** `cipherService.encrypt` sets `Cipher.keyId` from the key it actually used, for ciphers with an `organizationId` (not when the key is the user's own), and `CipherRequest` sends it as `key_id`. Writes that are not a cipher request (folder rename, adding items to or removing them from a shared folder, `rotate_key`) send the share's `key_id` at the top level of the body. The full list is in [api.md](api.md#share-key-id).
- **Edits** also send `lastKnownRevisionDate`.
- **On `409 share_key_changed` or `409 revision_conflict`** (web: `sendToShare` in `utils/common/shareWrite.js`):
  1. Sync.
  2. Edit: compare the synced item, decrypted, with what the user opened. If the content is the same, only the key changed: re-encrypt and retry once. If not, someone else edited it: show the normal conflict message and keep the user's edit.
  3. Create, move or rename: re-encrypt and retry once.

Shares never rotated have no key ID and skip the check. Clients that don't send `key_id` are rejected only on rotated shares, where they can't decrypt the type 7 keys anyway.

## Supporting another client

Desktop and the extension embed web-cloud (`src/web-sh`) as a submodule and get all of this when the submodule is updated; any of their own code that wraps keys or writes to shares must follow the list below. Mobile (`locker-mobile/core`) and the CLI must implement it.

Needed to keep working with web users, in this order:

1. **Format.** Implement [format.md](format.md) exactly: the KEM, the type 7 wrap and the share key ID. Pass the official vectors and the key ID test value. Test that values wrapped on one platform unwrap on the others.
2. **Read.** Parse `pqPrivateKey` / `pq_private_key` and store it. Decrypt type 7 wherever a key from another user is decrypted: share keys, emergency access, and emergency access view with the grantor's `pq_private_key`. Without this the client can't open anything shared with a user who has a PQ key.
3. **Write to shares.** Send `key_id` on every write to a share and handle the two 409s. Without this, writes to rotated shares fail.
4. **Wrap.** Wrap for others with the recipient's best key (`pq_public_key` first), and the owner's copy of a new share key with the owner's own PQ key if they have one.
5. **Keep the key valid.** Re-encrypt the PQ private key whenever the symmetric key changes.
6. **Create.** Create the key pair after unlock and sync, behind the gate, with the 409 rule. Send `pq_keys` at register, reset password and enterprise add members only once PQ keys are released on every platform.

Optional, the web has them: the unsafe share and emergency access warnings, the "no PQ key" dialog, rotation and emergency access re-wrap.

## Known limits

- RSA stays. Clients keep wrapping to RSA for recipients with no PQ key, and keep decrypting types 3–6.
- A copy an attacker already harvested before a rotation still decrypts the item as it was then. Rotation protects later edits.
- An emergency access key that was RSA-wrapped stays readable to whoever copied it; see [Emergency access](#emergency-access).
- A client that doesn't know about PQ keys and changes the user's symmetric key leaves the PQ private key undecryptable.
- noble is not a FIPS 140-3 validated module; see [decisions.md](decisions.md).

## History

Code comments refer to the rollout phases:

| Phase | What it added |
| --- | --- |
| 1 | KEM primitives and the generic API (`AsymmetricPublicKey`, `encryptToPublicKey`) |
| 2 | The second key pair per user |
| 3 | Wrapping to the recipient's best key |
| 4 | Warnings, the "no PQ key" dialog, share key rotation, emergency access re-wrap, stale share key checks |

Rotating the user's own vault key and removing RSA were considered and dropped.
