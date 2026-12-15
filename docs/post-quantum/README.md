# Post-quantum key sharing migration

Replacing RSA-2048 key sharing with composite ML-KEM-768 + ECDH P-384, from the IETF draft that Bitwarden also targets. The exact byte format is in [format.md](format.md).

## Why

RSA is used only to wrap symmetric keys for another user:

- org keys for members
- item share keys
- emergency access keys
- admin password-reset keys (none found in web-sh or locker-enterprise as of 2026-12-11; confirm with the backend)
- the user's own share key (`makeShareKey`)

The server stores all of these ciphertexts. Anyone who copies them now could decrypt them once a large quantum computer exists ("harvest now, decrypt later"). The symmetric layer (AES-256, HMAC, PBKDF2/Argon2id) is already quantum-safe and stays as it is.

More about why pick these algorithms and Bitwarden references are in [decisions.md](decisions.md)

## Phases

| #   | Phase                                                                                                                                                                                                                           | Status                                  |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------- |
| 0   | Decide algorithm and format                                                                                                                                                                                                     | Done                                    |
| 1   | KEM primitives and an algorithm-neutral API in core-js                                                                                                                                                                          | Done                                    |
| 2   | Second key pair per user: server stores the PQ public key and encrypted private key. New users get one at signup, existing users on next unlock.                                                                                | Done on staging (core-js, web, backend) |
| 3   | Senders use the recipient's PQ key when they have one, otherwise RSA.                                                                                                                                                           | Done on staging (core-js, web, backend) |
| 4   | Owners move shares that still have RSA copies to PQ by rotating the share key in place; grantors re-wrap emergency access keys. Old RSA copies are overwritten. See [Phase 4](#phase-4-move-shares-and-emergency-access-to-pq). | Done on staging (core-js, web, backend) |
| 5   | Rotate the user's own symmetric key: the only fix for an emergency access key that was already stolen. Share keys are already rotated in phase 4.                                                                               | Optional                                |
| 6   | Stop creating RSA ciphertexts, then stop decrypting them, then delete the RSA key pairs                                                                                                                                         |                                         |

## Testing on prod

There is no feature flag yet, so phase 2 is tested on prod with `kdf_version == 2` as the gate. Every account is at version 1 today. The backend sets chosen internal accounts to 2, and real KDF versions continue from 3. Why this gate was chosen is in [decisions.md](decisions.md).

- **The gate only decides whether a client creates the key pair on unlock.** Storing, decrypting, re-encrypting on key change and (in phase 3) using a PQ key must work for every account that has one, gated or not.
- **Exact match, not `>= 2`.** A later real KDF version must not turn the test on.
- **No turning it off.** A key on the server stays there: `POST /users/me/pq_keys` never overwrites, and phase 3 wraps to any recipient with a PQ key. Use internal accounts only, and treat them as committed to PQ.
- **Membership can end.** The backend rewrites `kdf_version` itself, so a tester can drop back to another version. Their key stays and keeps working; only creation stops.
- **The value is read at login.** core-js stores `kdfVersion` only from the login response, so a tester must log in again after the change. A device that still has an old value may try to create a key once more; the server then returns 409.
- **On 409, use the server's key.** Two devices can create a key at the same time. The one that gets 409 must discard its own pair and take the server's key on the next sync, or it holds a private key that does not match the public key on the server.
- **Web only for now.** Only web, and desktop and extension builds with a current `src/web-sh`, read type 7. `locker-mobile` and older desktop or extension builds don't, so a tester can't open PQ-wrapped shares or emergency access there. Mobile support comes later.

## Phase 4: move shares and emergency access to PQ

Nothing is re-wrapped in the background. The owner of a share (or the grantor of emergency access) sees a warning and chooses to update it. This way users learn about the new encryption, and the share key is rotated at the same time, not only re-wrapped. The backend changes are in [backend-phase4.md](backend-phase4.md).

Shares and emergency keys made under phase 3 already follow the rule below, so they need no migration.

### The rule: each copy has its own type, the server reports them

- Each copy of a share key is wrapped with the best key its holder has: PQ (type 7) if they have a PQ key, otherwise RSA. The owner's copy too. This is what phase 3 already does.
- A share is **PQ** if every copy is type 7, and **unsafe** if any copy is not. A share is only as strong as its weakest copy.
- The owner can't see members' copies, so `GET /sharing/my_share` returns `key_type` for each member and group member, including the owner. The client marks a share unsafe if any `key_type` is non-null and not 7. The server reads the stored keys, so a client bug can't hide an unsafe share.
- The rule applies to every account that has a PQ key, gated or not. Only the warning UI is gated (below).

### Sharing with someone who has no PQ key

Nothing is blocked. When the owner shares with people who have no PQ key, a dialog lists them and offers:

1. **Don't share with them** (default). The others are added; these people are left out.
2. **Clone.** The others are added to the original. The item is cloned, and the clone is shared with these people only. The clone has an RSA copy, so it shows in the warning.
3. **Share now, rotate later.** These people get an RSA copy, and the share shows in the warning until it is rotated.

The dialog says, in one line, what "share now" costs: a share is only as strong as its weakest copy, so whoever later breaks the RSA copy can read the item and **every edit until it is rotated**. It can only be rotated once these people have a PQ key, or after removing them. With a clone, later edits to the original stay safe, because the two items are separate. The default is "don't share" so the weak choice is never a click-through.

- Shown only when `kdf_version == 2` and the owner has a PQ key, like the warning. Everyone else keeps the silent RSA fallback, as in phase 3.
- Members with no key yet (invited but not registered) don't trigger it. The dialog shows when they are confirmed.
- Clone: check that cloning copies attachments. A shared folder is cloned item by item.

One shared dialog, used everywhere someone is added to a share. "Share now" uses the existing `encryptToRecipient` RSA fallback, so no new crypto:

| Where (`src/web-sh`)                                               | Today                                                  | Phase 4                                                                 |
| ------------------------------------------------------------------ | ------------------------------------------------------ | ----------------------------------------------------------------------- |
| New share: `Footer.jsx` (`share`, `sharing_multiple`, folder)      | each copy PQ if its holder has a PQ key, otherwise RSA | dialog                                                                  |
| Add a member: `ShareMembers.jsx` `addMember`                       | RSA fallback                                           | dialog                                                                  |
| Confirm a pending member: `ShareMembers.jsx` `handleConfirmMember` | RSA fallback                                           | dialog                                                                  |
| Add a group: `ShareMembers.jsx` `addGroup`                         | RSA fallback per group member                          | dialog for the group members without a PQ key                           |
| New group member: `Notifications.jsx` `shareKeyToNewMember`        | RSA fallback                                           | dialog; see [Someone joins a group later](#someone-joins-a-group-later) |

### Someone joins a group later

When someone joins an enterprise group, the share owner gets a `member_to_group_share` notification with the new emails. Today the owner clicks **Add**, every email is wrapped (with RSA if needed), and the notification is marked `clicked`, which disables the button for good.

If every new member has a PQ key, nothing changes. Otherwise **Add** opens the dialog:

- **Don't share with them.** Members with a PQ key are added. The notification stays open and lists the others as waiting for a PQ key. Clicking it again checks again, so the owner can add them once they have one. It is marked `clicked` once every email is added or the owner dismisses it. My Shares shows "N group members are waiting for a PQ key" on the share.
- **Clone.** Members with a PQ key are added. The clone is shared with each of the others **individually**, not with the group, which would give everyone else a duplicate. The notification is marked `clicked`.
- **Share now, rotate later.** Everyone is added, with RSA where needed. The notification is marked `clicked`, as today.

Only "don't share" needs the notification to remember who was added. See [backend-phase4.md](backend-phase4.md#4-new-group-member-notification).

The same goes for **Add a group** with "don't share": the left-out group members show as waiting in My Shares, with an **Add** action that checks again.

### Warning and My Shares

- Shown only when `kdf_version == 2` and the user has a PQ key.
- A notice says the user has items shared in an unsafe way. Clicking it opens My Shares.
- My Shares marks each unsafe share, shows which members hold an RSA copy, and offers **Update encryption**.
- **Readiness.** Every member who holds a key now must have a PQ key: `pq_public_key` from `/sharing/public_key`, or from the group members list. Members with no key yet (unregistered, or accepted but not confirmed) don't block.
- **One item.** If every member is ready, the owner confirms and the share key is rotated. Otherwise the members without a PQ key are listed, and the owner either cancels or removes them. A group can only be removed as a whole.
- **Several items.** The owner selects some or all and picks what to do with items that have unready members:

  - stop (change nothing)
  - only items whose members are all ready (default)
  - all items, removing members without a PQ key

  Items are rotated one at a time, with progress and a list of failures to retry.

### Rotating a share key

One request, `POST /sharing/:organization_id/rotate_key`, swaps the key in place. Stopping and sharing again is not used: it isn't atomic, every member would have to accept again, and groups and folder placement would be lost.

1. Sync, so the client has the latest item.
2. Make a new 64-byte share key. Wrap the owner's copy with the owner's PQ public key.
3. Re-encrypt the item, or the folder name and every item in the folder, with the new key. Send each cipher's `lastKnownRevisionDate`.
4. Wrap the new key with PQ for every member and group member who holds a key now.
5. List the members to remove, if the owner chose that.
6. Send the request. On 409 (members changed or an item was edited meanwhile), sync and start again.
7. Reload My Shares. Every `key_type` is now 7, so the warning goes away.

The server checks that every member who holds a key is covered and that every new key is type 7, then overwrites the old copies in one transaction. Members keep their access, status, role, groups and folder placement, and get no new invitation.

### Emergency access

The grantor's whole vault key is wrapped to the grantee. It can only be re-wrapped, not rotated (that is phase 5).

- `GET /emergency_access/trusted` returns `key_type` for each contact. The emergency access screen warns on contacts where it isn't 7.
- The action is offered once the grantee has a PQ key. It wraps the grantor's `encKey` to the grantee's PQ key and sends it to `PUT /emergency_access/:contact_id/key`. The status and wait time stay; the grantee does nothing.
- Not allowed while a recovery is in progress.
- New invites and confirms keep using RSA for a grantee without a PQ key. There is nothing to clone, so the warning shows.
- Same gate as the share warning.

### Code to change

- **core-js**
  - A helper for the rotation (new key, owner's copy, member copies).
  - Remove `generateMemberKey`. It is RSA-only and no longer called by web-sh.
- **web-sh**
  - The shared "no PQ key" dialog, used in the five places in the table above.
  - The notice, the My Shares marks (from `key_type`), the rotate dialog, the bulk flow and its retry list.
  - The new group member notification with the dialog's three choices, and the "waiting for a PQ key" count and **Add** action in My Shares.
  - The emergency access warning and re-wrap action.

## Work outside core-js

- **web-cloud / `src/web-sh`** (desktop and the extension use it through submodules). These call RSA directly and must move to the generic API in phase 3:
  - `utils/common/share.js` (`rsaEncrypt` for org keys and share keys)
  - emergency access
  - `ResetPassword.jsx`
  - the `makeKeyPair` call sites (registration, enterprise members)
- **locker-enterprise**: has its own RSA copy in `src/utils/crypto/functions.ts`. Migrate it, or switch it to core-js.
- **Backend:**
  - store the PQ public key and encrypted private key
  - add a "has PQ key" signal to public-key lookups
  - phase 4: rotate a share key in place, re-wrap an emergency access key, `key_type` on share members and emergency contacts ([backend-phase4.md](backend-phase4.md))
  - raise field size limits (public key about 1.7 KB as base64, wrapped key about 1.7 KB).
- **Mobile apps and CLI:** must follow [format.md](format.md) exactly and pass the official vector. Test that values wrapped on one platform unwrap on the others.
