package example.kallido;

import com.fasterxml.jackson.databind.ObjectMapper;
import java.time.Instant;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import org.springframework.boot.SpringApplication;
import org.springframework.boot.autoconfigure.SpringBootApplication;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.http.HttpHeaders;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RestController;

@SpringBootApplication
@RestController
public class RecordWebhookReceiver {
    // Load the one-time webhook.secret from durable storage in production.
    private final Map<String, String> secrets = new ConcurrentHashMap<>();
    private final Map<String, com.fasterxml.jackson.databind.JsonNode> deliveries = new ConcurrentHashMap<>();
    private final ObjectMapper json;

    public RecordWebhookReceiver(ObjectMapper json) {
        this.json = json;
        String recordId = System.getenv("KALLIDO_RECORD_ID");
        String secret = System.getenv("KALLIDO_WEBHOOK_SECRET");
        if (recordId != null && secret != null) secrets.put(recordId, secret);
    }

    @PostMapping("/webhooks/kallido")
    public ResponseEntity<Void> receive(@RequestBody byte[] body,
            @RequestHeader HttpHeaders headers) {
        String id = headers.getFirst("webhook-id");
        String signature = headers.getFirst("webhook-signature");
        String timestamp = headers.getFirst("webhook-timestamp");
        if (id == null || signature == null || timestamp == null)
            return ResponseEntity.badRequest().build();
        if (!Signature.verify(body, signature, timestamp, secrets.get(id), id, Instant.now().getEpochSecond()))
            return ResponseEntity.status(401).build();
        try {
            var event = json.readTree(body);
            var data = event.path("data");
            if (!"record.final".equals(event.path("type").asText()) ||
                    !id.equals(data.path("record_id").asText()) || !"final".equals(data.path("status").asText()))
                return ResponseEntity.badRequest().build();
            deliveries.putIfAbsent(id, event); // Persist the ID with its effect in production.
            return ResponseEntity.ok().build();
        } catch (java.io.IOException malformed) {
            return ResponseEntity.badRequest().build();
        }
    }

    public static void main(String[] args) {
        SpringApplication.run(RecordWebhookReceiver.class, args);
    }
}
