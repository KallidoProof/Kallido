import { useQuery } from "@tanstack/react-query";
import { getChainConfig, type ChainConfig } from "@/lib/solanaWallet";

export function useChainConfig() {
  return useQuery<ChainConfig>({ queryKey: ["/v1/chain"], queryFn: getChainConfig, staleTime: 60 * 60_000 });
}
