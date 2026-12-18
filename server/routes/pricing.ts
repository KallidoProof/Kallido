import { sendError } from "../http-error";
import { type Express } from "express";
import { getAnchorPriceKallido, getPricingInfo } from "../pricing";
import { getKallidoTokenProgram, getKallidoTreasury, isKallidoPaymentConfigured } from "../kallidoPrice";
import { getChainId } from "../solana";

export function registerPricingRoutes(app: Express) {
  app.get("/v1/pricing", async (req, res) => {
    try {
      const pricing = await getPricingInfo();
      let kallido: Record<string, unknown> = { available: false };
      if (isKallidoPaymentConfigured()) {
        try {
          const q = await getAnchorPriceKallido();
          kallido = {
            available: true,
            token: q.token,
            decimals: q.decimals,
            price_kallido: q.priceKallido,
            kallido_usd_rate: q.kallidoUsdRate,
            price_mode: q.priceMode,
            receiver_address: getKallidoTreasury(),
            token_program: await getKallidoTokenProgram(),
            chain_id: getChainId(),
          };
        } catch (e) {
          kallido = { available: false, reason: e instanceof Error ? e.message.split(":")[0] : "unavailable" };
        }
      }

      res.json({
        protocol: "kallido",
        version: "1.0",
        ...pricing,
        price_usd: pricing.current_price_usd,
        kallido,
        price_kallido: kallido.available ? kallido.price_kallido : null,
        receiver_address: kallido.available ? kallido.receiver_address : null,
        payment_methods: [
          { method: "KALLIDO", description: "Pay in $KALLIDO on Solana at the 30-minute median price from pump.fun" },
          { method: "USDC", description: "Pay in USDC on Solana via the x402 protocol" },
        ],
      });
    } catch (error) {
      sendError(res, 500, { message: "Failed to retrieve pricing information" });
    }
  });

}
