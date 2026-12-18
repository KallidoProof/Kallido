package example.kallido;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;

final class Signature {
    private Signature() {}

    public static boolean verify(byte[] raw, String signature, String timestamp, String key, String id, long now) {
        try {
            if (id.isEmpty() || key == null || !key.matches("whsec_[A-Za-z0-9+/]{43}=") ||
                    !timestamp.matches("[0-9]{1,12}") || Math.abs(Long.parseLong(timestamp) - now) > 300)
                return false;
            Mac mac = Mac.getInstance("HmacSHA256");
            mac.init(new SecretKeySpec(java.util.Base64.getDecoder().decode(key.substring(6)), mac.getAlgorithm()));
            mac.update((id + "." + timestamp + ".").getBytes(StandardCharsets.UTF_8));
            String expected = "v1," + java.util.Base64.getEncoder().encodeToString(mac.doFinal(raw));
            return java.util.Arrays.stream(signature.split(" ")).anyMatch(token -> MessageDigest.isEqual(
                expected.getBytes(StandardCharsets.US_ASCII), token.getBytes(StandardCharsets.US_ASCII)));
        } catch (Exception invalid) {
            return false;
        }
    }
}
