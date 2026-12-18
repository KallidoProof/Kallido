import { usePolling } from "@/hooks/visible-polling";
import { apiRequest } from "@/lib/queryClient";
import { apiErrorMessage, requestErrorMessage } from "@/lib/api-error";
import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "wouter";
import { useToast } from "@/hooks/use-toast";
import { useWalletAuth } from "@/hooks/useWalletAuth";
import { WalletLoginModal } from "@/components/wallet-login-modal";
import { PvIcon } from "@/components/pv/icons";
import { CabinetPayBar } from "@/components/cabinet-pay-chrome";

type CreditPackage = {
  id: string;
  name: string;
  description: string;
  records: number;
  price_usdc: string;
  price_per_record: string;
};

type PackagesResponse = {
  packages: CreditPackage[];
};

export default function CreditsPage() {
  const { toast } = useToast();
  const { isAuthenticated } = useWalletAuth();
  const [loadingPackage, setLoadingPackage] = useState<string | null>(null);
  const [isLoginModalOpen, setIsLoginModalOpen] = useState(false);
  const [paymentStatus, setPaymentStatus] = useState<"waiting" | "paid" | null>(null);
  const params = new URLSearchParams(location.search);
  const sessionId = params.get("session_id");
  const returnState = params.get("stripe");

  const { data, isLoading } = useQuery<PackagesResponse>({
    queryKey: ["/api/credits/packages"],
  });

  useEffect(() => {
    if (returnState === "cancelled") {
      toast({ title: "Checkout canceled", description: "Your credit balance is unchanged." });
    }
    if (returnState === "success" && sessionId) setPaymentStatus("waiting");
  }, [returnState, sessionId, toast]);

  usePolling(returnState === "success" && !!sessionId && paymentStatus === "waiting", 1500, async signal => {
    const response = await fetch(`/api/credits/stripe/status/${encodeURIComponent(sessionId!)}`, { credentials: "include", signal });
    if (!response.ok) return;
    const receipt = await response.json();
    if (signal.aborted || receipt.status !== "paid") return;
    setPaymentStatus("paid");
    toast({ title: "Payment confirmed", description: `${receipt.credits.toLocaleString()} anchor credits were added.` });
    return false;
  }, true, sessionId ?? "");

  const startStripeCheckout = async (packageId: string) => {
    if (!isAuthenticated) {
      setIsLoginModalOpen(true);
      return;
    }
    setLoadingPackage(packageId);
    try {
      const response = await apiRequest("POST", "/api/credits/stripe/checkout", { package_id: packageId });
      const result = await response.json();
      if (!response.ok || !result.checkout_url) {
        throw new Error(apiErrorMessage(result) || "Stripe checkout is temporarily unavailable");
      }
      window.location.assign(result.checkout_url);
    } catch (error) {
      toast({
        title: "Checkout unavailable",
        description: requestErrorMessage(error, "Please try again."),
        variant: "destructive",
      });
      setLoadingPackage(null);
    }
  };

  const packs = data?.packages ?? [];
  const maxRecords = Math.max(1, ...packs.map((p) => p.records));

  return (
    <div className="cp-page">
      <CabinetPayBar brandHref="/dashboard">
        <Link href="/dashboard" className="pv-btn pv-btn--line pv-btn--sm">
          <span className="pv-arr" aria-hidden="true">←</span>
          <span className="zo-t">Dashboard</span>
        </Link>
      </CabinetPayBar>

      <main id="main-content">
        <header className="cp-hero">
          <div className="cp-wrap">
            <div className="cp-hero__in">
              <div>
                <span className="pv-tag pv-tag--q"><span className="zo-t">Prepaid credits</span></span>
                <h1 className="pv-display cp-hero__t">Choose a credit pack</h1>
                <p className="pv-lede cp-hero__p">
                  Pay for a pack through Stripe. Agents can also authorize individual USDC payments on Solana via the API.
                </p>
              </div>
            </div>
          </div>
        </header>

        <div className="cp-wrap cp-section">
          <div className="cp-col">
            {paymentStatus && (
              <div className={`cp-note ${paymentStatus === "paid" ? "cp-note--ok" : ""}`} role="status" aria-live="polite" data-testid="notice-payment-status">
                <PvIcon name={paymentStatus === "paid" ? "check" : "refresh"} className={paymentStatus === "paid" ? undefined : "cp-spin"} />
                <div>
                  <p className="cp-note__t">{paymentStatus === "paid" ? "Credits added" : "Confirming your payment"}</p>
                  <p className="cp-note__b">
                    {paymentStatus === "paid"
                      ? "You can use the updated balance to anchor files."
                      : "Waiting for Stripe to confirm the payment."}
                  </p>
                </div>
              </div>
            )}

            {isLoading ? (
              <div className="cp-packs" aria-busy="true" aria-label="Loading packs">
                <div className="cp-skel" /><div className="cp-skel" /><div className="cp-skel" />
              </div>
            ) : (
              <div className="cp-packs">
                {packs.map((pkg) => (
                  <article key={pkg.id} className="cp-pack" data-testid={`card-pack-${pkg.id}`}>
                    <div className="cp-pack__head">
                      <h2 className="cp-pack__name"><span className="zo-t">{pkg.name}</span></h2>
                      <PvIcon name="coins" />
                    </div>
                    <div className="cp-pack__b">
                      <p className="pv-stat cp-pack__price">${pkg.price_usdc}</p>
                      <p className="cp-pack__records">{pkg.records.toLocaleString("en-US")} records</p>
                      <div className="cp-pack__bar" aria-hidden="true"><span style={{ width: `${Math.max(4, (Math.log10(pkg.records) / Math.log10(maxRecords)) * 100)}%` }} /></div>
                      <p className="cp-pack__d">{pkg.description}</p>
                      <p className="cp-pack__per">{pkg.price_per_record}</p>
                    </div>
                    <div className="cp-pack__f">
                      <button
                        type="button"
                        className="pv-btn pv-btn--accent"
                        disabled={loadingPackage !== null}
                        onClick={() => startStripeCheckout(pkg.id)}
                      >
                        {loadingPackage === pkg.id
                          ? <PvIcon name="refresh" className="cp-spin" />
                          : <PvIcon name="coins" />}
                        <span className="zo-t">Pay with Stripe</span>
                      </button>
                    </div>
                  </article>
                ))}
              </div>
            )}

            <div className="cp-note">
              <PvIcon name="verify" />
              <p className="cp-note__b">
                Stripe hosts checkout. Kallido credits your balance when it verifies the signed payment notification.
              </p>
            </div>
          </div>
        </div>
      </main>
      <WalletLoginModal
        open={isLoginModalOpen}
        onOpenChange={setIsLoginModalOpen}
        redirectTo="/billing"
      />
    </div>
  );
}
