import dns from "dns";
import https from "https";
import { isIP } from "node:net";

function isPrivateIp(ip: string): boolean {
  if (ip.includes(":")) {
    const lower = ip.toLowerCase();
    return (
      lower.startsWith("2002:") ||
      lower.startsWith("::") ||
      lower.startsWith("fc") ||
      lower.startsWith("fd") ||
      lower.startsWith("fe80") ||
      lower.startsWith("fe") ||
      lower.startsWith("ff") ||
      lower.startsWith("::ffff:") ||
      lower.startsWith("64:ff9b:")
    );
  }
  const parts = ip.split(".");
  if (parts.length !== 4) return true;
  const [a, b, , ] = parts.map(Number);
  if (parts.some(p => !Number.isInteger(Number(p)) || Number(p) < 0 || Number(p) > 255)) return true;
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    a >= 224 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168)
  );
}

export interface SafeWebhookFetchInit {
  method: "POST" | "PUT" | "PATCH";
  headers: Record<string, string>;
  body: string;
  timeoutMs: number;
}

export interface SafeWebhookFetchResult {
  status: number;
  ok: boolean;
}

function destination(raw: string) {
  const url = new URL(raw);
  if (url.protocol !== "https:") throw new Error("Webhook URL must use HTTPS");
  const host = url.hostname.replace(/^\[|\]$/g, "").replace(/\.$/, "");
  if (/(^|\.)(localhost|internal|local)$/i.test(host)) {
    throw new Error("Destination IP is private/reserved");
  }
  const literal = isIP(host);
  if (literal && isPrivateIp(host)) throw new Error("Destination IP is private/reserved");
  return { url, host, literal };
}

export function isValidWebhookUrl(raw: string): boolean {
  try { destination(raw); return true; } catch { return false; }
}

async function resolveAndPin(raw: string) {
  const { url, host, literal } = destination(raw);
  if (literal) return { url, host, address: host, family: literal };
  const answers = await dns.promises.lookup(host, { family: 0, all: true }).catch(() => {
    throw new Error("DNS resolution failed");
  });
  if (!answers?.length) throw new Error("DNS returned no addresses");
  if (answers.some(({ address }) => isPrivateIp(address))) throw new Error("Hostname resolves to a private/reserved IP");
  return { url, host, ...answers[0] };
}

export async function safeWebhookFetch(raw: string, init: SafeWebhookFetchInit): Promise<SafeWebhookFetchResult> {
  const { host, address, family, url } = await resolveAndPin(raw);
  const agent = new https.Agent({ keepAlive: false });
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), init.timeoutMs);
  try {
    return await new Promise<SafeWebhookFetchResult>((resolve, reject) => {
      const request = https.request({
        hostname: host, port: Number(url.port || 443), servername: host,
        path: url.pathname + url.search, method: init.method,
        headers: { ...init.headers, Host: url.host }, agent, signal: controller.signal,
        // A second lookup could connect to a different network.
        family, lookup: (_name, _options, callback) => callback(null, address, family),
      });
      request.on("error", reject);
      request.on("response", response => {
        const status = response.statusCode ?? 0;
        if (status >= 300 && status < 400) {
          reject(new Error("Webhook redirect refused (status " + status + ")"));
          response.destroy();
          request.destroy();
          return;
        }
        response.on("error", reject);
        response.on("end", () => resolve({ status, ok: status >= 200 && status < 300 }));
        response.resume();
      });
      request.write(init.body);
      request.end();
    });
  } finally {
    clearTimeout(timeout);
    agent.destroy();
  }
}
