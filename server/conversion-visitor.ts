import crypto from "crypto";
import type { Request, Response } from "express";

export type TrafficSegment = "human_browser" | "declared_agent" | "crawler_scanner" | "api_client";
const rules: [TrafficSegment, RegExp][] = [
  ["crawler_scanner", /semrush|ahrefs|zgrab|masscan|nmap|nikto|sqlmap|scanner|crawler|spider|googlebot|bingbot|yandexbot|baiduspider|duckduckbot/i],
  ["declared_agent", /chatgpt|gptbot|claudebot|anthropic|perplexity|amazonbot/i],
  ["api_client", /^$|curl|wget|python-requests|axios|node-fetch|httpx|scrapy|postmanruntime/i],
];
export function classifyTrafficSegment(req: Request): TrafficSegment {
  if (/(^|\/)(\.env|\.git|wp-|phpinfo|xmlrpc|cgi-bin|server-status|graphql)(\/|$)/i.test(req.path)) return "crawler_scanner";
  const agent = req.get("user-agent") ?? "";
  return rules.find(([, pattern]) => pattern.test(agent))?.[0] ?? "human_browser";
}

const cookie = "kallido_visitor";
const lifetime = 30 * 86_400_000;
const visitors = new WeakMap<Request, string>();
export const visitorKey = (req: Request) => visitors.get(req) ?? null;

function digest(scope: "cookie" | "visitor", value: string) {
  const key = process.env.SESSION_SECRET;
  if (!key) throw new Error("SESSION_SECRET is required for conversion telemetry");
  return crypto.createHmac("sha256", key).update("kallido-conversion-" + scope + "\0").update(value).digest("hex");
}

function session(req: Request) {
  const token = req.get("cookie")?.split(";").map(pair => pair.trim()).find(pair => pair.startsWith(cookie + "="));
  const parts = token?.slice(cookie.length + 1).match(/^(v2\.([0-9a-z]+)\.([0-9a-f]{32}))\.([0-9a-f]{64})$/);
  if (!parts) return;
  const [, payload, date, id, mac] = parts;
  const age = Date.now() - parseInt(date, 36);
  if (!Number.isSafeInteger(age) || age < -60_000 || age > lifetime) return;
  if (crypto.timingSafeEqual(Buffer.from(mac), Buffer.from(digest("cookie", payload)))) return id;
}

export function attachVisitor(req: Request, res: Response) {
  let id = session(req);
  if (!id && req.method === "GET" && req.path === "/api/conversion-visitor" && classifyTrafficSegment(req) === "human_browser") {
    id = crypto.randomBytes(16).toString("hex");
    const payload = ["v2", Date.now().toString(36), id].join(".");
    res.cookie(cookie, payload + "." + digest("cookie", payload), {
      path: "/", maxAge: lifetime, sameSite: "lax", httpOnly: true, secure: process.env.NODE_ENV === "production",
    });
  }
  if (id) visitors.set(req, digest("visitor", id));
}
