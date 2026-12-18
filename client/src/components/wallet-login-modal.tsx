import { useEffect, useState, useSyncExternalStore } from "react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import { PvIcon, PvMark } from "@/components/pv/icons";
import "@/styles/cabinet-pay.css";
import { useToast } from "@/hooks/use-toast";
import { useLocation } from "wouter";
import { queryClient } from "@/lib/queryClient";
import { handleLogout, KALLIDO_AUTH_TOKEN_KEY } from "@/lib/auth-storage";
import { trackEvent } from "@/lib/analytics";
import { getSafeRedirectTo } from "@/lib/safe-redirect";
import { logger } from "@/lib/logger";
import {
  getWalletsSnapshot, startWalletDiscovery, subscribeWallets,
  signInWithWallet, WalletLoginError, isUserRejection, type DiscoveredWallet, SUGGESTED_WALLETS,
} from "@/lib/solanaWallet";

export { KALLIDO_AUTH_TOKEN_KEY, handleLogout };

type WalletLoginModalProps = {
  open: boolean;
  onOpenChange(open: boolean): void;
  redirectTo?: string;
};

function useWalletChoices() {
  const wallets = useSyncExternalStore(subscribeWallets, getWalletsSnapshot, getWalletsSnapshot);
  useEffect(() => { startWalletDiscovery(); }, []);
  return wallets;
}

export function WalletLoginModal({ open, onOpenChange, redirectTo }: WalletLoginModalProps) {
  const wallets = useWalletChoices();
  const { toast } = useToast();
  const [, navigate] = useLocation();
  const [loading, setLoading] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!open) setError(null);
  }, [open]);

  const login = async (choice: DiscoveredWallet) => {
    const providerName = choice.info.id;
    setLoading(choice.info.id);
    setError(null);
    trackEvent("wallet.start", { provider: providerName });
    try {
      const { address, user } = await signInWithWallet(choice);
      try {
        sessionStorage.setItem("walletAddress", address);
        localStorage.setItem("walletAddress", address);
      } catch { /* The session cookie also works without storage. */ }
      queryClient.setQueryData(["/api/auth/me"], user);
      await queryClient.invalidateQueries({ queryKey: ["/api/auth/me"] });
      trackEvent("wallet.connected", { provider: providerName });
      toast({ title: "Wallet connected", description: `Connected: ${address.slice(0, 4)}…${address.slice(-4)}` });
      onOpenChange(false);
      navigate(getSafeRedirectTo(redirectTo));
    } catch (e) {
      const stage = e instanceof WalletLoginError ? e.stage : "request";
      const message = e instanceof Error ? e.message : "Unexpected error.";
      logger.error("Sign-in failed", stage, message);
      trackEvent("wallet.failed", { provider: providerName, stage });
      setError(isUserRejection(e) ? "Connection canceled." : message);
    } finally {
      setLoading(null);
    }
  };

  const here = typeof window === "undefined" ? "" : window.location.href;
  const origin = typeof window === "undefined" ? "" : window.location.origin;
  const mobileLinks = [
    { name: "Phantom", url: `https://phantom.app/ul/browse/${encodeURIComponent(here)}?ref=${encodeURIComponent(origin)}` },
    { name: "Solflare", url: `https://solflare.com/ul/v1/browse/${encodeURIComponent(here)}?ref=${encodeURIComponent(origin)}` },
  ];

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <div className="cp-wallet">
          <div className="cp-wallet__head">
            <span className="cp-wallet__mark" aria-hidden="true"><PvMark /></span>
            <DialogTitle className="cp-wallet__t">Connect your wallet</DialogTitle>
            <DialogDescription className="cp-wallet__d">
              Choose a Solana wallet and sign the login message. Signing is free and sends no transaction.
            </DialogDescription>
          </div>

          <div className="cp-wallet__list">
            {wallets.map(wallet => ({ id: wallet.info.id, title: wallet.info.name, hint: "Detected in this browser", icon: wallet.info.icon, choose: () => login(wallet) }))
            .map(option => <button key={option.id} type="button" className="cp-wopt" disabled={loading !== null} onClick={option.choose}>
              <span className="cp-wopt__ic" aria-hidden="true">{loading === option.id ? <PvIcon name="refresh" className="cp-spin" /> : option.icon ? <img src={option.icon} alt="" /> : <PvIcon name="wallet" />}</span>
              <span className="cp-wopt__b"><span className="cp-wopt__n">{option.title}</span>
                <span className="cp-wopt__s">{loading !== option.id ? option.hint : "Confirm in your wallet…"}</span>
              </span><span className="cp-wopt__go" aria-hidden="true">→</span>
            </button>)}
          </div>

          {wallets.length === 0 && (
            <div className="cp-wallet__none">
              <p>No Solana wallet detected in this browser.</p>
              <p>
                Install{" "}
                {SUGGESTED_WALLETS.map((wallet, i) => (
                  <span key={wallet.name}>
                    <a href={wallet.url} target="_blank" rel="noopener noreferrer">{wallet.name} <PvIcon name="external" /></a>
                    {i < SUGGESTED_WALLETS.length - 2 ? ", " : i === SUGGESTED_WALLETS.length - 2 ? " or " : ""}
                  </span>
                ))}
                , then reload this page.
              </p>
              <p>
                On a phone, open Kallido inside your wallet:{" "}
                {mobileLinks.map((link, i) => (
                  <span key={link.name}>
                    <a href={link.url} rel="noopener noreferrer">{link.name}</a>{i === 0 ? " · " : ""}
                  </span>
                ))}
              </p>
            </div>
          )}

          {error && (
            <p className="cp-wallet__err" role="alert">{error}</p>
          )}

          <p className="cp-wallet__foot">
            <PvIcon name="lock" />
            <span>Sign In With Solana · message signature, no transaction</span>
          </p>
        </div>
      </DialogContent>
    </Dialog>
  );
}
