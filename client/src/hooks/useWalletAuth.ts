import { disconnectWallet } from "@/lib/solanaWallet";
import { useQuery, useMutation } from '@tanstack/react-query';
import { queryClient } from '@/lib/queryClient';
import { handleLogout } from '@/lib/auth-storage';

import type { User } from "@shared/schema";

const sessionEndpoint = "/api/auth/me";

async function readSession(): Promise<User | null> {
  const response = await fetch(sessionEndpoint, { credentials: "include" });
  if (!response.ok) return null;
  const account: User = await response.json();
  try { if (account.walletAddress) sessionStorage.setItem("walletAddress", account.walletAddress); } catch { /* Storage is optional. */ }
  return account;
}

async function endSession() {
  await Promise.allSettled([
    disconnectWallet(),
    fetch("/api/auth/logout", { method: "POST", credentials: "include" }),
  ]);
}

export function useWalletAuth() {
  const session = useQuery({ queryKey: [sessionEndpoint], queryFn: readSession, retry: 1, retryDelay: 500, staleTime: 300_000 });
  const signOut = useMutation({
    mutationFn: endSession,
    onSettled() {
      try {
        sessionStorage.removeItem("walletAddress");
        localStorage.removeItem("walletAddress");
        localStorage.removeItem("kallido_wallet");
        handleLogout();
      } finally {
        queryClient.clear();
        window.location.assign("/");
      }
    },
  });
  const user = session.data;
  return {
    user, walletAddress: user?.walletAddress ?? "", isLoading: session.isLoading,
    isAuthenticated: !!user, isWalletConnected: !!user,
    logout: signOut.mutate, isLoggingOut: signOut.isPending,
  };
}
