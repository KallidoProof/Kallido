import { afterEach, expect, it, vi } from "vitest";
import { getPaymentRequirements, isX402Configured } from "../../server/x402";
import { walletAddress } from "../support";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

it("tracks recipient and chain changes without reloading the payment module", async () => {
  for (const [i, recipient] of [undefined, walletAddress(), "", walletAddress(), undefined].entries()) {
    const network = i % 2 ? "solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1" : "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp";
    vi.stubEnv("X402_NETWORK", network);
    vi.stubEnv("X402_PAY_TO", recipient);
    expect(isX402Configured()).toBe(Boolean(recipient));
    expect(await getPaymentRequirements("record")).toMatchObject({ payTo: recipient ?? "", network });
  }
});

const base = "https://billing.example.test";
const standard = "Solana (solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp)";

it("sets the current one-time USD price as default for every Stripe product", async () => {
  const amounts = new Map<string, number>();
  const update = vi.fn();
  const list = async () => ({ data: [] });
  vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_catalog");
  vi.doMock("../../server/pricing", () => ({ getAnchorPriceUsd: async () => 0.01 }));
  vi.doMock("stripe", () => ({
    default: class {
      products = { list, update, create: async ({ metadata }: { metadata: { kallido_package_id: string } }) =>
        ({ id: metadata.kallido_package_id }) };
      prices = { list, create: async ({ product, unit_amount, currency }: {
        product: string; unit_amount: number; currency: string;
      }) => {
        expect(currency).toBe("usd");
        amounts.set(product, unit_amount);
        return { id: "price_" + product };
      } };
    },
  }));
  try {
    vi.resetModules();
    const { initializeStripe } = await import("../../server/stripe");
    await initializeStripe();
    expect(Object.fromEntries(amounts)).toEqual({ starter: 100, pro: 1000, business: 10000 });
    for (const id of amounts.keys()) expect(update).toHaveBeenCalledWith(id, { default_price: "price_" + id });
  } finally {
    vi.doUnmock("stripe");
    vi.doUnmock("../../server/pricing");
  }
});

it.each([
  [undefined, undefined], ["", ""], ["  ", "  "], ["no suffix", "unknown"], ["Lab (solana:localnet)", "0.12"],
  [standard, "$0.06"], ["Solana Devnet (solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1)", "0.01"],
] as const)("validates label and price configuration %# while always linking live rates", async (label, price) => {
  vi.stubEnv("X402_NETWORK_LABEL", label);
  vi.stubEnv("X402_NETWORK_NAME", undefined);
  vi.stubEnv("X402_PRICE_USD", price);
  vi.resetModules();
  const config = await import("../../server/routes/helpers");
  const valid = label === standard || label?.startsWith("Solana Devnet");
  if (label !== undefined && !valid) {
    expect(config.x402NetworkConfigWarning).toContain(label);
    expect(config.x402NetworkConfigWarning).toContain("solana:");
  } else expect(config.x402NetworkConfigWarning).toBeNull();
  if (price !== undefined && (!price.trim() || price === "unknown")) {
    expect(config.x402PriceConfigWarning).toContain(price);
    expect(config.x402PriceConfigWarning).toContain("X402_PRICE_USD");
  } else expect(config.x402PriceConfigWarning).toBeNull();
  const guide = config.buildX402Block(base);
  const network = valid ? label! : standard;
  expect(guide.network).toBe(network);
  expect(guide.price).toContain(base + "/v1/pricing");
  expect(guide.doc).toBe(base + "/llms.txt");
  const short = network.split(" (")[0];
  expect(guide.steps[2]).toContain(short);
  if (!valid && label?.trim()) expect(guide.steps[2]).not.toContain(label);
  expect(guide.curl_example.step1_get_payment_details).toContain(base);
  expect(guide.curl_example.step4_resend_with_payment).toContain(base);
  const credits = config.buildPrepaidCreditsBlock(base);
  expect(credits.endpoint).toContain(base + "/api/credits/purchase");
  expect(credits.network).toMatch(/\S/);
  expect(Object.keys(credits.packs)).toHaveLength(3);
  const trial = config.buildTrialExhaustedMessage(base, 10);
  expect(trial).toContain("10");
  for (const message of [trial, config.buildPaymentRequiredMessage(base)]) {
    for (const text of [short, guide.doc, "x402", base + "/v1/pricing"]) expect(message).toContain(text);
  }
});
