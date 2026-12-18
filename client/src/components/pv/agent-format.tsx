import { formatDistanceToNow } from "date-fns";

export function formatAgentDate(value: string | null | undefined, fallback = "No activity recorded") {
  if (!value) return fallback;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? fallback : formatDistanceToNow(date, { addSuffix: true });
}
