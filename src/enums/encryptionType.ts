export enum EncryptionType {
  AesCbc256_B64 = 0,
  AesCbc128_HmacSha256_B64 = 1,
  AesCbc256_HmacSha256_B64 = 2,
  Rsa2048_OaepSha256_B64 = 3,
  Rsa2048_OaepSha1_B64 = 4,
  Rsa2048_OaepSha256_HmacSha256_B64 = 5,
  Rsa2048_OaepSha1_HmacSha256_B64 = 6,
  // Composite ML-KEM-768 + ECDH P-384 encapsulation, then AES-256-CBC + HMAC-SHA256 with a key
  // derived from the shared secret. Format: 7.<encapsulatedKey>|<iv>|<data>|<mac>
  MlKem768P384_AesCbc256_HmacSha256_B64 = 7,
}
