export const PUBLIC_SITE_NAME = "Kallido";

export const PUBLIC_PRIMARY_CTA = { href: "/#free-trial", label: "Start free" } as const;

export const PUBLIC_PRIMARY_NAV = [
  { href: "/how-it-works", label: "How it works" },
  { href: "/explorer", label: "Explorer" },
  { href: "/rankings", label: "Agents" },
  { href: "/standard", label: "Standard" },
  { href: "/token", label: "$KALLIDO" },
] as const;

export const PUBLIC_DEVELOPER_NAV = [
  { href: "/developers", label: "Developer hub", description: "Submit a hash with REST or MCP" },
  { href: "/docs", label: "API reference", description: "Requests, credentials and callbacks" },
  { href: "/for-agents", label: "For AI agents", description: "Trial keys and decision workflows" },
  { href: "/docs/decision-records", label: "Decision Records", description: "Actor, action, rationale and anchor time" },
  { href: "/developers#protocols", label: "MCP server", description: "Connect a client to Kallido tools" },
] as const;

export const PUBLIC_MORE_NAV = [
  { href: "/demo", label: "Interactive demo" },
  { href: "/developers", label: "For developers" },
  { href: "/explorer?tab=metrics", label: "Metrics" },
  { href: "/docs", label: "API Docs" },
  { href: "/for-agents", label: "Agent guide" },
  { href: "/alignment", label: "Alignment" },
  { href: "/#faq", label: "FAQ" },
] as const;

export const PUBLIC_FOOTER_COLUMNS = [
  {
    heading: "Product",
    links: [
      { href: "/how-it-works", label: "How it works" },
      { href: "/demo", label: "Interactive demo" },
      { href: "/#pricing", label: "Pricing" },
      { href: "/token", label: "$KALLIDO token" },
      { href: "/#faq", label: "FAQ" },
    ],
  },
  {
    heading: "Records",
    links: [
      { href: "/explorer", label: "Explorer" },
      { href: "/rankings", label: "Agent rankings" },
      { href: "/compare", label: "Compare agents" },
      { href: "/explorer?tab=metrics", label: "Metrics" },
    ],
  },
  {
    heading: "Developers",
    links: [
      { href: "/developers", label: "Developer hub" },
      { href: "/docs", label: "API Docs" },
      { href: "/developers#protocols", label: "MCP Server" },
      { href: "/for-agents", label: "Agent guide" },
      { href: "/docs/decision-records", label: "Decision Records" },
    ],
  },
  {
    heading: "Standard",
    links: [
      { href: "/standard", label: "Kallido Specification" },
      { href: "/alignment", label: "Alignment" },
    ],
  },
] as const;
