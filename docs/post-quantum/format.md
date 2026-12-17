# ML-KEM-768 + P-384 key wrap format (EncryptionType 7)

This is the format every Locker client must follow to interoperate.

- KEM reference implementation: `src/misc/kem.ts`
- Wrap layer: `CryptoService.mlKemEncrypt` / `mlKemDecrypt` in `src/services/crypto.service.ts`
- Spec: `id-MLKEM768-ECDH-P384-SHA3-256` in draft-ietf-lamps-pq-composite-kem-24. Section 3 has the functions, Section 4 the serialization, Section 6 the label.

## Keys

All concatenations below have no length prefixes. ML-KEM always comes first.

| Item | Layout | Bytes |
|---|---|---|
| Public key | ML-KEM-768 public key (1184) ‖ P-384 public key as an uncompressed point `0x04‖X‖Y` (97) | 1281 |
| Private key | ML-KEM seed `d‖z` (64) ‖ P-384 `ECPrivateKey` (64) | 128 |
| Encapsulated key | ML-KEM ciphertext (1088) ‖ ephemeral P-384 public key, uncompressed (97) | 1185 |
| Shared secret | | 32 |

**P-384 private key encoding.** RFC 5915 `ECPrivateKey` in DER, with the curve OID 1.3.132.0.34 and no `publicKey` field. For P-384 it is always exactly 64 bytes:

```
30 3e 02 01 01 04 30 <48-byte scalar> a0 07 06 05 2b 81 04 00 22
```

**Storage.** The whole 128-byte private key is encrypted with the user's symmetric key and stored under `encPqPrivateKey`, the same way as the RSA private key. The public key is sent as base64.

## KEM

**Encapsulate(pk):**
1. Split `pk` into `mlkemPK ‖ tradPK`. Reject `tradPK` unless it is an uncompressed point (starts with `0x04`).
2. `(mlkemCT, mlkemSS) = ML-KEM-768.Encaps(mlkemPK)`
3. Generate an ephemeral P-384 key `(skE, pkE)`, then:
   - `tradCT = pkE`, encoded uncompressed
   - `tradSS = Z`, the x-coordinate of `skE·tradPK` (48 bytes, SP 800-56A ECC CDH)
4. `ss = SHA3-256(mlkemSS ‖ tradSS ‖ tradCT ‖ tradPK ‖ "MLKEM768-P384")`. The label is 13 bytes of ASCII.
5. The encapsulated key is `mlkemCT ‖ tradCT`.

**Decapsulate(sk, ct):**
- Rebuild the ML-KEM key from the seed and derive `tradPK` from the P-384 scalar.
- Then run the same steps in reverse: `ML-KEM-768.Decaps`, and `Z` from `sk·tradCT`.
- Reject a malformed private key DER, wrong lengths, or a compressed or invalid point.

## Wrapping `data` (usually a 64-byte symmetric key)

1. Run `Encapsulate` with the recipient's public key to get `(encapsulatedKey, ss)`.
2. Derive the wrap key: `HKDF-SHA256(ikm = ss, salt = "locker-kem-key-wrap", info = "mlkem768-p384-aes256cbc-hmacsha256-v1", length = 64)`. Salt and info are UTF-8.
3. Bytes 0–31 are the AES-256 key, bytes 32–63 the HMAC-SHA256 key.
4. Encrypt exactly as EncryptionType 2 does:
   - generate a random 16-byte IV
   - `data = AES-256-CBC-PKCS7(plaintext)`
   - `mac = HMAC-SHA256(iv ‖ data)`

The result is a string:

```
7.<b64(encapsulatedKey)>|<b64(iv)>|<b64(data)>|<b64(mac)>
```

Standard base64 with padding. A wrapped 64-byte key comes to about 1.7 KB.

**Unwrapping:**
1. Parse the four pieces. Fail if the type isn't 7 or there aren't exactly 4 pieces.
2. Decapsulate and derive the wrap key as above.
3. Check the HMAC in constant time before decrypting.

## Test vector

[test-vector-mlkem768-p384.json](test-vector-mlkem768-p384.json) holds the official vectors from draft-24 and draft-23 (`ek`, `dk`, `c`, `k`, base64). Both drafts define the same algorithm, and Bitwarden's SDK uses the draft-23 one. Every implementation must, for each vector:
- derive `ek` from `dk`
- get `k` from `Decapsulate(dk, c)`

Encapsulation is randomized, so test it with a round trip instead.

## Share key ID

Sent as `key_id` with every write to a share, so the server can reject a write made with a key the share was rotated away from ([README.md](README.md#stale-share-keys)).

```
keyId = b64( HKDF-SHA256(ikm = share key (64 bytes), salt = "locker-share-key-id", info = "v1", length = 16) )
```

Salt and info are UTF-8. Standard base64 with padding, 24 characters. It is one-way and reveals nothing about the key. core-js: `CryptoService.getShareKeyId`.

Test value: for the 64-byte key `00 01 02 … 3f`, `keyId` is `WXTGxJIStBUPByucTiCclQ==`.

## Compatibility rules

- RSA types 3–6 still decrypt. Strings with no type header are treated as type 3 (RSA-OAEP-SHA256), as before.
- Never change the meaning of type 7. A new algorithm or a newer draft label gets a new `EncryptionType` and a new HKDF `info` string.
- Never change the key ID derivation. A new one gets a new `info` string.
