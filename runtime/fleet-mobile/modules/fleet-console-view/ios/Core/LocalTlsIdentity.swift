import Foundation
import Security
#if !os(iOS)
import Darwin
#endif

// GatewaySupport.kt LocalTlsIdentity / LocalCertificatePolicy와 같은 규칙.
// Android는 BouncyCastle로 자체서명 인증서를 만들지만 Security.framework에는 인증서 빌더가
// 없으므로 ASN.1 DER을 직접 조립한다: P-256 키, CN=host, 랜덤 160비트 시리얼, notBefore
// now-60s / notAfter +30d, basicConstraints CA:false(critical), SAN iPAddress=host(non-critical),
// SHA256withECDSA 서명. iOS 추가: KeyUsage digitalSignature(critical) — iPadOS 18.4가
// digitalSignature 없는 로컬 인증서를 WKWebView에서 거부한 회귀 대응.
//
// identity는 키체인을 거치지 않는다. 키는 메모리에만 있고(SecKeyCreateRandomKey, 비영구)
// SecIdentityCreate가 그 키와 인증서를 짝지어 준다 — Android가 인메모리 KeyStore로 SSLContext를
// 만드는 것과 같은 구조다. 키체인에 쓰려던 이전 구현은 application-identifier 엔타이틀먼트가
// 없는 빌드에서 errSecMissingEntitlement(-34018)로 죽었고, 애초에 이 단명 신원을 시스템
// 키체인에 남길 이유도 없다(메모리 전용 30일 루프백 인증서다).
//
// matches는 iOS에서 SecCertificateCopyValues가 없으므로 DER을 직접 파싱해 SAN/유효기간/leaf를
// 확인한다. 실제 서버 identity와 WKWebView 핀은 물리 iPad 페어링으로 검증했고, CI는
// encode+parse 왕복(matches 테스트)을 별도로 증명한다.

public struct LocalTlsIdentity {
  /// 규격 3절: 로컬 루프백 리프 인증서 수명 30일(메모리 전용 키, 기동마다 새로 생성).
  public static let validityDuration: TimeInterval = 30 * 24 * 60 * 60

  public let certificate: SecCertificate
  public let privateKey: SecKey
  public let certificateDer: Data

  public enum CreateError: Error { case keyGeneration(String); case signing(String); case encoding(String) }

  public static func create(_ host: String, now: Date = Date()) throws -> LocalTlsIdentity {
    // 비영구 키다. 키체인에 넣지 않으므로 엔타이틀먼트가 필요 없고 정리할 것도 남지 않는다.
    let attributes: [String: Any] = [
      kSecAttrKeyType as String: kSecAttrKeyTypeECSECPrimeRandom,
      kSecAttrKeySizeInBits as String: 256,
    ]
    var error: Unmanaged<CFError>?
    guard let privateKey = SecKeyCreateRandomKey(attributes as CFDictionary, &error) else {
      throw CreateError.keyGeneration(String(describing: error?.takeRetainedValue()))
    }
    guard let publicKey = SecKeyCopyPublicKey(privateKey),
          let pubData = SecKeyCopyExternalRepresentation(publicKey, &error) as Data? else {
      throw CreateError.keyGeneration("public key export failed")
    }
    // pubData는 ANSI X9.63 비압축 점(0x04 || X || Y), P-256이면 65바이트 → SPKI BIT STRING 내용.

    let tbs = try buildTbsCertificate(host: host, now: now, publicKeyPoint: [UInt8](pubData))
    // ECDSA(SHA-256) 서명, 결과는 X9.62 DER(SEQUENCE{r,s}) → signatureValue BIT STRING 내용.
    guard let signature = SecKeyCreateSignature(
      privateKey, .ecdsaSignatureMessageX962SHA256, Data(tbs) as CFData, &error) as Data? else {
      throw CreateError.signing(String(describing: error?.takeRetainedValue()))
    }
    let certDer = Der.sequence(
      tbs
        + Der.algIdentifier(Der.OID.ecdsaWithSHA256)
        + Der.bitString([UInt8](signature))
    )
    guard let certificate = SecCertificateCreateWithData(nil, Data(certDer) as CFData) else {
      throw CreateError.encoding("SecCertificateCreateWithData rejected the DER")
    }
    return LocalTlsIdentity(certificate: certificate, privateKey: privateKey, certificateDer: Data(certDer))
  }

  private static func buildTbsCertificate(host: String, now: Date, publicKeyPoint: [UInt8]) throws -> [UInt8] {
    let version = Der.explicit(0, Der.integer([2])) // v3
    let serial = Der.integerPositive(randomBytes(20))
    let sigAlg = Der.algIdentifier(Der.OID.ecdsaWithSHA256)
    let name = Der.name(commonName: host)
    let validity = Der.sequence(Der.utcTime(now.addingTimeInterval(-60)) + Der.utcTime(now.addingTimeInterval(Self.validityDuration)))
    let spki = Der.subjectPublicKeyInfoEC(point: publicKeyPoint)

    guard let ipBytes = Self.ipAddressBytes(host) else { throw CreateError.encoding("host is not an IP literal: \(host)") }
    let extensions = Der.explicit(3, Der.sequence(
      Der.extensionEntry(oid: Der.OID.basicConstraints, critical: true, value: Der.sequence([])) // CA 부재 = false
        + Der.extensionEntry(oid: Der.OID.keyUsage, critical: true, value: Der.keyUsageDigitalSignature())
        + Der.extensionEntry(oid: Der.OID.subjectAltName, critical: false, value: Der.subjectAltNameIP(ipBytes))
    ))

    return Der.sequence(version + serial + sigAlg + name + validity + name + spki + extensions)
  }

  private static func randomBytes(_ count: Int) -> [UInt8] {
    var bytes = [UInt8](repeating: 0, count: count)
    _ = SecRandomCopyBytes(kSecRandomDefault, count, &bytes)
    return bytes
  }

  /// NWListener에 넘길 TLS 서버 identity. 키체인을 거치지 않고 메모리의 키와 인증서를 묶는다.
  public func secIdentity() throws -> SecIdentity {
    guard let identity = Self.pairIdentity(certificate, privateKey) else {
      throw CreateError.encoding("SecIdentityCreate could not pair the loopback certificate with its key")
    }
    return identity
  }

  #if os(iOS)
  // 앱이 실제로 도는 경로. SecIdentityCreate는 iOS SDK가 공개 헤더로 노출하며,
  // mobile-ios-verify가 그 사실을 빌드마다 검사한다 — 비공개 API를 TestFlight에 올리지 않기 위해.
  private static func pairIdentity(_ certificate: SecCertificate, _ key: SecKey) -> SecIdentity? {
    SecIdentityCreate(nil, certificate, key)
  }
  #else
  // SPM 테스트는 macOS에서 도는데 macOS SDK는 같은 심볼을 헤더로 노출하지 않는다
  // (공개 대체재인 SecIdentityCreateWithCertificate는 키가 키체인에 있어야 해서, 지금
  // 없애려는 바로 그 경로다). 테스트가 iOS와 같은 함수를 실제로 호출하도록 동적으로 찾는다.
  // 이 분기는 기기에 올라가는 바이너리에 들어가지 않는다.
  private typealias SecIdentityCreateFn =
    @convention(c) (CFAllocator?, SecCertificate, SecKey) -> Unmanaged<SecIdentity>?

  private static func pairIdentity(_ certificate: SecCertificate, _ key: SecKey) -> SecIdentity? {
    // RTLD_DEFAULT — 이미 로드된 Security.framework에서 찾는다.
    guard let symbol = dlsym(UnsafeMutableRawPointer(bitPattern: -2), "SecIdentityCreate") else { return nil }
    let create = unsafeBitCast(symbol, to: SecIdentityCreateFn.self)
    // Create 규칙(+1 반환)이므로 소유권을 넘겨받는다.
    return create(nil, certificate, key)?.takeRetainedValue()
  }
  #endif

  // IPv4 점표기 → 4바이트, IPv6 → 16바이트. 아니면 nil.
  static func ipAddressBytes(_ host: String) -> [UInt8]? {
    var v4 = in_addr()
    if inet_pton(AF_INET, host, &v4) == 1 {
      return withUnsafeBytes(of: &v4.s_addr) { Array($0) }
    }
    var v6 = in6_addr()
    if inet_pton(AF_INET6, host, &v6) == 1 {
      return withUnsafeBytes(of: &v6) { Array($0) }
    }
    return nil
  }
}

// LocalCertificatePolicy: 제시된 인증서를 정확히 하나의 로컬 인증서로만 신뢰한다 —
// 유효기간 통과, leaf(CA 아님), DER 바이트 정확 일치, SAN이 host를 정확히 포함.
public enum LocalCertificatePolicy {
  public static func matches(_ presented: SecCertificate, _ expected: SecCertificate, _ host: String, now: Date = Date()) -> Bool {
    let presentedDer = SecCertificateCopyData(presented) as Data
    let expectedDer = SecCertificateCopyData(expected) as Data
    guard presentedDer == expectedDer else { return false }
    guard let parsed = CertFields.parse([UInt8](presentedDer)) else { return false }
    guard let notBefore = parsed.notBefore, let notAfter = parsed.notAfter else { return false }
    guard now >= notBefore && now <= notAfter else { return false }
    guard parsed.isLeaf else { return false }
    guard let ip = LocalTlsIdentity.ipAddressBytes(host) else { return false }
    return parsed.ipSans.contains(ip)
  }
}
