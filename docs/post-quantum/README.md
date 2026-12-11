# Post-quantum key sharing migration

Replacing RSA-2048 key sharing with composite ML-KEM-768 + ECDH P-384, from the IETF draft that Bitwarden also targets. The exact byte format is in [format.md](format.md).

## Why

RSA is used only to wrap symmetric keys for another user:

- org keys for members
- item share keys
- emergency access keys
- admin password-reset keys
- the user's own share key (`makeShareKey`)

The server stores all of these ciphertexts. Anyone who copies them now could decrypt them once a large quantum computer exists ("harvest now, decrypt later"). The symmetric layer (AES-256, HMAC, PBKDF2/Argon2id) is already quantum-safe and stays as it is.

More about why pick these algorithms and Bitwarden references are in [decisions.md](decisions.md)

## Phases

| #   | Phase                                                                                                                                                           | Status                                  |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------- |
| 0   | Decide algorithm and format                                                                                                                                     | Done                                    |
| 1   | KEM primitives and an algorithm-neutral API in core-js                                                                                                          | Done                                    |
| 2   | Second key pair per user: server stores the PQ public key and encrypted private key. New users get one at signup, existing users on next unlock.                | Done on staging (core-js, web, backend) |
| 3   | Senders use the recipient's PQ key when they have one, otherwise RSA.                                                                                           | Done on staging (core-js, web, backend) |
| 4   | Whoever holds a key re-wraps the stored RSA ciphertexts to the PQ key (org keys, emergency access, reset keys, share keys). Server then deletes the RSA copies. |                                         |
| 5   | Rotate org and share keys. This is the only fix for ciphertexts that were already stolen.                                                                       | Optional                                |
| 6   | Stop creating RSA ciphertexts, then stop decrypting them, then delete the RSA key pairs                                                                         |                                         |

## Testing on prod

There is no feature flag yet, so phase 2 is tested on prod with `kdf_version == 2` as the gate. Every account is at version 1 today. The backend sets chosen internal accounts to 2, and real KDF versions continue from 3. Why this gate was chosen is in [decisions.md](decisions.md).

- **The gate only decides whether a client creates the key pair on unlock.** Storing, decrypting, re-encrypting on key change and (in phase 3) using a PQ key must work for every account that has one, gated or not.
- **Exact match, not `>= 2`.** A later real KDF version must not turn the test on.
- **No turning it off.** A key on the server stays there: `POST /users/me/pq_keys` never overwrites, and phase 3 wraps to any recipient with a PQ key. Use internal accounts only, and treat them as committed to PQ.
- **Membership can end.** The backend rewrites `kdf_version` itself, so a tester can drop back to another version. Their key stays and keeps working; only creation stops.
- **The value is read at login.** core-js stores `kdfVersion` only from the login response, so a tester must log in again after the change. A device that still has an old value may try to create a key once more; the server then returns 409.
- **On 409, use the server's key.** Two devices can create a key at the same time. The one that gets 409 must discard its own pair and take the server's key on the next sync, or it holds a private key that does not match the public key on the server.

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
  - endpoints for uploading re-wrapped keys
  - raise field size limits (public key about 1.7 KB as base64, wrapped key about 1.7 KB).
- **Mobile apps and CLI:** must follow [format.md](format.md) exactly and pass the official vector. Test that values wrapped on one platform unwrap on the others.
