import com.android.apksig.ApkVerifier;
import java.io.File;

// Only for invocation via a captured pipe, never a CI log.
class ApkSignerCert {
    public static void main(String[] args) throws Exception {
        var result = new ApkVerifier.Builder(new File(args[0])).build().verify();
        if (!result.isVerified() || result.getSignerCertificates().size() != 1) {
            throw new SecurityException("Expected one verified APK signer");
        }
        var cert = result.getSignerCertificates().get(0);
        cert.checkValidity();
        if (cert.getSubjectX500Principal().getName().contains("CN=Android Debug")) {
            throw new SecurityException("Debug certificate");
        }
        System.out.write(cert.getEncoded());
        System.out.flush();
    }
}
