# Decisions

| Topic        | Choice                                                                                                                                            | Reason                                                                                                                                                 |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| KEM          | `id-MLKEM768-ECDH-P384-SHA3-256` from [draft-ietf-lamps-pq-composite-kem-24](https://datatracker.ietf.org/doc/draft-ietf-lamps-pq-composite-kem/) | Every part is FIPS-approved: ML-KEM (FIPS 203), ECDH P-384 (SP 800-56A), SHA3-256 combiner (SP 800-56C). A hybrid stays safe if either half is broken. |
| Wrap cipher  | HKDF-SHA256 → existing AES-256-CBC + HMAC-SHA256                                                                                                  | No new symmetric primitive on any platform. All FIPS-approved.                                                                                         |
| JS libraries | `@noble/post-quantum` (ML-KEM), `@noble/curves` (P-384), `@noble/hashes` (SHA3), pure JS for both Node and Web                                    | WebCrypto has no reliable ML-KEM support yet                                                                                                           |
| Rollout      | RSA and ML-KEM side by side, for good. Rotating the user's vault key and removing RSA were dropped.                                                  | No flag day across clients. Users without a PQ key keep working.                                                                                       |
| Prod test gate | `kdf_version >= 2` gates key pair creation and the migration UI. Decided 2026-12-08 as `== 2`, changed to `>= 2` on 2026-12-17.                          | No feature flag yet. Every account is at 1, and the backend can set 2 per account. Every client check on `kdf_version` (`>= 1` / `< 1`) treats 2 like 1, so nothing else changes for testers. Rules in [README.md](README.md#test-gate-kdf_version--2). |

**Rejected:** X-Wing (X25519 + ML-KEM-768). It was the first choice, then dropped on 2026-12-08 because it is not FIPS-approved. It never shipped.

**Bitwarden reference (PM-48050 / PM-48054, as of 2026-12-08).**

- [sdk-internal#1893](https://github.com/bitwarden/sdk-internal/pull/1893) implements the same composite combiner, from draft-23. It declares MLKEM768-P384, MLKEM1024-P384 and MLKEM1024-P521.
  - The serialization, label, combiner and DER private key without `publicKey` all match ours.
  - core-js passes their draft-23 vector, so the KEM layer is byte-compatible with theirs.
- [sdk-internal#1892](https://github.com/bitwarden/sdk-internal/pull/1892) and [#1927](https://github.com/bitwarden/sdk-internal/pull/1927) add the ML-KEM and P-384/P-521 primitives. [#1926](https://github.com/bitwarden/sdk-internal/pull/1926) tests them against Wycheproof.
- [sdk-internal#1888](https://github.com/bitwarden/sdk-internal/pull/1888) (merged) and [clients#25338](https://github.com/bitwarden/clients/pull/25338) replace RSA-specific calls with a generic API: `make_public_key_encryption_private_key(PublicKeyEncryptionAlgorithm)` and `derive_public_key_encryption_public_key(privateKey)`. That is the same idea as our `encryptToPublicKey(AsymmetricPublicKey)`.
- Their envelope format, meaning what wraps the shared secret and their string format, is not public yet. We don't aim for interop at that layer.
- Their [PQC post](https://bitwarden.com/blog/delivering-post-quantum-cryptography/) targets 2027 for hybrid ML-KEM key sharing.

**FIPS caveat.** The algorithms are approved, but noble is not a FIPS 140-3 validated module. If you need strict validation, the ECDH, SHA3 and AES parts can move to a validated provider (WebCrypto, OS crypto) behind `CryptoFunctionService` without changing the format.
