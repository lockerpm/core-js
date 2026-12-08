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

## Decisions

| Topic        | Choice                                                                                                                                            | Reason                                                                                                                                                 |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| KEM          | `id-MLKEM768-ECDH-P384-SHA3-256` from [draft-ietf-lamps-pq-composite-kem-24](https://datatracker.ietf.org/doc/draft-ietf-lamps-pq-composite-kem/) | Every part is FIPS-approved: ML-KEM (FIPS 203), ECDH P-384 (SP 800-56A), SHA3-256 combiner (SP 800-56C). A hybrid stays safe if either half is broken. |
| Wrap cipher  | HKDF-SHA256 → existing AES-256-CBC + HMAC-SHA256                                                                                                  | No new symmetric primitive on any platform. All FIPS-approved.                                                                                         |
| JS libraries | `@noble/post-quantum` (ML-KEM), `@noble/curves` (P-384), `@noble/hashes` (SHA3), pure JS for both Node and Web                                    | WebCrypto has no reliable ML-KEM support yet                                                                                                           |
| Rollout      | RSA and ML-KEM side by side, RSA removed at the end                                                                                               | No flag day across clients                                                                                                                             |

**Rejected:** X-Wing (X25519 + ML-KEM-768). It was the first choice, then dropped on 2026-12-08 because it is not FIPS-approved. It never shipped.

**Bitwarden reference (PM-48050 / PM-48054, open PRs as of 2026-12-08).**

- [sdk-internal#1893](https://github.com/bitwarden/sdk-internal/pull/1893) implements the same composite combiner, from draft-23. It declares MLKEM768-P384, MLKEM1024-P384 and MLKEM1024-P521.
  - The serialization, label, combiner and DER private key without `publicKey` all match ours.
  - core-js passes their draft-23 vector, so the KEM layer is byte-compatible with theirs.
- [sdk-internal#1892](https://github.com/bitwarden/sdk-internal/pull/1892) and [#1927](https://github.com/bitwarden/sdk-internal/pull/1927) add the ML-KEM and P-384/P-521 primitives. [#1926](https://github.com/bitwarden/sdk-internal/pull/1926) tests them against Wycheproof.
- [sdk-internal#1888](https://github.com/bitwarden/sdk-internal/pull/1888) (merged) and [clients#25338](https://github.com/bitwarden/clients/pull/25338) replace RSA-specific calls with a generic API: `make_public_key_encryption_private_key(PublicKeyEncryptionAlgorithm)` and `derive_public_key_encryption_public_key(privateKey)`. That is the same idea as our `encryptToPublicKey(AsymmetricPublicKey)`.
- Their envelope format, meaning what wraps the shared secret and their string format, is not public yet. We don't aim for interop at that layer.
- Their [PQC post](https://bitwarden.com/blog/delivering-post-quantum-cryptography/) targets 2027 for hybrid ML-KEM key sharing.

**FIPS caveat.** The algorithms are approved, but noble is not a FIPS 140-3 validated module. If you need strict validation, the ECDH, SHA3 and AES parts can move to a validated provider (WebCrypto, OS crypto) behind `CryptoFunctionService` without changing the format.

**Still open:**

- signed public keys (ML-DSA or a transparency log)
- how long the RSA fallback lasts
- whether phase 5 is mandatory
- following later revisions of the draft (the label and format are fixed by the draft version)

## Phases

| #   | Phase                                                                                                                                                           | Status   |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------- |
| 0   | Decide algorithm and format                                                                                                                                     | Done     |
| 1   | KEM primitives and an algorithm-neutral API in core-js                                                                                                          | Done     |
| 2   | Second key pair per user: server stores the PQ public key and encrypted private key. New users get one at signup, existing users on next unlock.                | Next     |
| 3   | Senders use the recipient's PQ key when they have one, otherwise RSA. Block downgrade: once a user is seen with a PQ key, never fall back to RSA for them.      |          |
| 4   | Whoever holds a key re-wraps the stored RSA ciphertexts to the PQ key (org keys, emergency access, reset keys, share keys). Server then deletes the RSA copies. |          |
| 5   | Rotate org and share keys. This is the only fix for ciphertexts that were already stolen.                                                                       | Optional |
| 6   | Stop creating RSA ciphertexts, then stop decrypting them, then delete the RSA key pairs                                                                         |          |

## What phase 1 added (core-js)

- `src/misc/kem.ts`: `KemUtils`, the composite KEM. It checks every length and encoding, wipes temporary secrets, and takes randomness from the caller.
- `CryptoFunctionService`: `kemGenerateKeyPair`, `kemExtractPublicKey`, `kemEncapsulate`, `kemDecapsulate` (algorithm `'mlkem768-p384'`), implemented in both the Node and Web services.
- `EncryptionType.MlKem768P384_AesCbc256_HmacSha256_B64 = 7`. `EncString` has a new `encapsulatedKey` field.
- `AsymmetricKeyType { Rsa2048, MlKem768P384 }` and `AsymmetricPublicKey` (a public key plus its type).
- `CryptoService` key-pair API takes the algorithm as a parameter, the same shape as Bitwarden's generic API:
  - `makeAsymmetricKeyPair(type, key?)` returns `[AsymmetricPublicKey, encrypted private key]`.
  - `setEncPrivateKey(enc, type?)`, `getPrivateKey(type?)` and `getPublicKey(type?)` take a `type` that defaults to `Rsa2048`, so existing callers don't change.
  - Each type has its own storage slot: `encPrivateKey` for RSA, `encPqPrivateKey` for ML-KEM. During the migration a user holds both.
  - `makeKeyPair(key?)` is kept as a deprecated RSA shortcut that returns `[publicKeyB64, EncString]`, because web-sh calls it.
- Other new `CryptoService` methods:
  - `encryptToPublicKey(data, AsymmetricPublicKey)`, which picks RSA or ML-KEM from the key's type
  - `decryptWithPrivateKey(encValue)`, which picks the algorithm from the encryption type. RSA strings with or without a type header still work.
- Behavior changes:
  - `getOrgKeys` uses `decryptWithPrivateKey`, so org keys wrapped with either algorithm decrypt.
  - `clearKeyPair` clears every key type.
  - `setEncPrivateKey` now also drops the cached public key for that type.
  - `getFingerprint` also accepts an `AsymmetricPublicKey`.
- Unchanged on purpose: `makeKeyPair`, `makeShareKey`, `rsaEncrypt` and `rsaDecrypt` still use RSA. Switching senders is phase 3.

**How phase 1 was verified.** core-js has no test runner, so I used a temporary script that is not in the repo. It checked:

- the official vectors from draft-24 and draft-23, the latter being the one Bitwarden uses ([test-vector-mlkem768-p384.json](test-vector-mlkem768-p384.json)): the derived public key and the decapsulated secret both match
- Wycheproof, the same suites Bitwarden runs, all against the noble primitives:
  - `ecdh_secp384r1_ecpoint` (790 cases), run through the same uncompressed-only, x-coordinate path as `kem.ts`
  - `mlkem_768_keygen_seed` (100), `mlkem_768_encaps` (265, including rejection of invalid public keys) and `mlkem_768` (201)
  - all 1,356 cases pass
- bad input is rejected: wrong lengths, compressed points, malformed private key DER
- round trips on the Node and Web services
- RSA and ML-KEM org keys mixed together
- tampered ciphertexts fail, and the wrong key fails
- wrapping on Web then unwrapping on Node works

When the repo gets a test runner, the first tests should be the official vectors and the Wycheproof suites, from [C2SP/wycheproof](https://github.com/C2SP/wycheproof) `testvectors_v1/`.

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
  - raise field size limits (public key about 1.7 KB as base64, wrapped key about 1.7 KB)
- **Mobile apps and CLI:** must follow [format.md](format.md) exactly and pass the official vector. Test that values wrapped on one platform unwrap on the others.
