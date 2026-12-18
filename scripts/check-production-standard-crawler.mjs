async function main() {
  const input = process.argv[2];
  if (!input) {
    throw new Error("Provide the verified production origin: npm run smoke:standard-crawler -- https://kallido.xyz");
  }

  const origin = new URL(input);
  if (
    origin.protocol !== "https:" ||
    origin.pathname !== "/" ||
    origin.search ||
    origin.hash ||
    origin.username ||
    origin.password ||
    origin.hostname === "localhost"
  ) {
    throw new Error("Expected a public HTTPS production origin, without a path, query, or credentials");
  }

  const url = new URL("/standard", origin);
  const response = await fetch(url, {
    headers: {
      "user-agent": "Googlebot/2.1 (+http://www.google.com/bot.html)",
      accept: "text/html",
    },
    signal: AbortSignal.timeout(20_000),
  });
  if (response.status !== 200) {
    throw new Error(`${url} returned HTTP ${response.status}, expected 200`);
  }
  if (new URL(response.url).pathname !== "/standard") {
    throw new Error(`${url} resolved to ${response.url}, not /standard`);
  }
  if (!response.headers.get("content-type")?.includes("text/html")) {
    throw new Error(`${url} did not return HTML`);
  }

  const html = await response.text();
  if (!html.includes('<link rel="canonical" href="https://kallido.xyz/standard">') ||
      !html.includes("<h1>Kallido</h1>")) {
    throw new Error(`${url} did not return the prerendered canonical specification`);
  }
  if (!html.includes('href="https://x.com/kallidoproof">@kallidoproof</a>')) {
    throw new Error(`${url} is missing the canonical https://x.com/kallidoproof social link`);
  }
  if (/@kallido(?!proof\b)/i.test(html)) {
    throw new Error(`${url} links an X handle other than @kallidoproof`);
  }
  console.log(`PASS: ${response.url} serves the canonical crawler social link (HTTP 200, raw HTML)`);
}

main().catch((error) => {
  console.error(`FAIL: production /standard crawler smoke check: ${error.message}`);
  process.exitCode = 1;
});