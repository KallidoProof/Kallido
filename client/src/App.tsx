import { matchRoute, Redirect, Route, Router as LocationRouter, Switch, useRouter } from "wouter";
import { Suspense, useCallback, useEffect } from "react";
import { useTheme } from "@/lib/theme";
import { queryClient } from "@/lib/queryClient";
import { PvMark } from "@/components/pv/icons";
import { PageTransitions } from "@/components/page-transition";
import { aroundNav, registerPreload } from "@/lib/navigation";
import { page } from "@/lib/page";
import { softenWheel } from "@/lib/smooth-scroll";
import { QueryClientProvider } from "@tanstack/react-query";
import { Toaster } from "@/components/ui/toaster";
import { TooltipProvider } from "@/components/ui/tooltip";
import { useWalletAuth } from "@/hooks/useWalletAuth";
import Landing from "@/pages/landing";

const NotFound = page(() => import("@/pages/not-found"));

const accountPages = {
  Dashboard: page(() => import("@/pages/dashboard")),
  Anchor: page(() => import("@/pages/anchor")),
  Settings: page(() => import("@/pages/settings")),
  AdminDashboard: page(() => import("@/pages/admin")),
  FleetOverviewPage: page(() => import("@/pages/fleet-overview")),
  FleetManagePage: page(() => import("@/pages/fleet-manage")),
  CreditsPage: page(() => import("@/pages/credits")),
};
const { Dashboard, Anchor, Settings, AdminDashboard, FleetOverviewPage, FleetManagePage, CreditsPage } = accountPages;

const RecordPage = page(() => import("@/pages/record"));
const AgentsPage = page(() => import("@/pages/agents"));
const Leaderboard = page(() => import("@/pages/rankings"));
const AgentProfilePage = page(() => import("@/pages/agent-profile"));
const EndorsementDetailPage = page(() => import("@/pages/endorsement-detail"));
const EndorserProfilePage = page(() => import("@/pages/endorser-profile"));
const AgentComparePage = page(() => import("@/pages/agent-compare"));
const DocsPage = page(() => import("@/pages/docs"));
const DocsTradingPage = page(() => import("@/pages/docs-trading"));
const DocsDecisionRecordsPage = page(() => import("@/pages/docs-decision-records"));
const DocsIncidentEventsPage = page(() => import("@/pages/docs-incident-events"));
const IncidentReportPage = page(() => import("@/pages/decision-trace"));
const AgentCalibrationPage = page(() => import("@/pages/agent-calibration"));
const AgentContextPage = page(() => import("@/pages/for-agents"));
const AlignmentPage = page(() => import("@/pages/alignment"));
const FleetPage = page(() => import("@/pages/fleet"));
const StandardPage = page(() => import("@/pages/standard"));
const LearnPage = page(() => import("@/pages/learn"));
const DemoPage = page(() => import("@/pages/demo"));
const ExplorerPage = page(() => import("@/pages/explorer"));
const TokenPage = page(() => import("@/pages/token"));

const publicPages = [
  ["/billing", CreditsPage],
  ["/record/:id", RecordPage],
  ["/agents", AgentsPage],
  ["/rankings", Leaderboard],
  ["/agent/:wallet/calibration", AgentCalibrationPage],
  ["/agent/:wallet", AgentProfilePage],
  ["/endorsement/:id", EndorsementDetailPage],
  ["/endorser/:wallet", EndorserProfilePage],
  ["/compare", AgentComparePage],
  ["/docs", DocsPage],
  ["/docs/trading", DocsTradingPage],
  ["/docs/decision-records", DocsDecisionRecordsPage],
  ["/docs/incident-events", DocsIncidentEventsPage],
  ["/trace/:wallet/:recordId", IncidentReportPage],
  ["/for-agents", AgentContextPage],
  ["/alignment", AlignmentPage],
  ["/standard", StandardPage],
  ["/how-it-works", LearnPage],
  ["/explorer", ExplorerPage],
  ["/developers", AgentsPage],
  ["/demo", DemoPage],
  ["/token", TokenPage],
  ["/fleet", FleetPage],
] as const;

const accountRoutes = [
  ["/dashboard", Dashboard],
  ["/anchor", Anchor],
  ["/settings", Settings],
  ["/credits", CreditsPage],
  ["/fleet/overview", FleetOverviewPage],
] as const;

/** Every path the client renders, with the code it needs. `null` is already in the main bundle or redirects. */
const clientRoutes = [
  ["/", null],
  ...publicPages,
  ...accountRoutes,
  ["/fleets", FleetManagePage],
  ["/admin", AdminDashboard],
  ["/checkout", null],
  ["/mcp", DocsPage],
] as const;

const MAIN_PAGES = ["/how-it-works", "/explorer", "/rankings", "/standard", "/token", "/developers"];

function ProtectedRouteRedirect() {
  const { pathname, search, hash } = window.location;
  const params = new URLSearchParams({ returnTo: pathname + search + hash });
  return <Redirect to={`/?${params}`} />;
}

function LoadingScreen({ session = false }: { session?: boolean }) {
  return (
    <div className="pv-loading flex min-h-[100dvh] items-center justify-center bg-background px-6" role="status" data-route-loading="">
      <div className="w-full max-w-xs space-y-5">
        <PvMark className="h-10 w-10 animate-pulse text-foreground" aria-label="Kallido" />
        <div className="space-y-2" aria-hidden="true">
          <div className="pv-placeholder h-2 w-full" />
          <div className="pv-placeholder h-2 w-2/3" />
          {!session && <div className="pv-placeholder h-20 w-full" />}
        </div>
        <p className="font-mono text-[0.68rem] uppercase tracking-[0.16em] text-muted-foreground">
          {session ? "Restoring secure session" : "Loading evidence surface"}
        </p>
      </div>
    </div>
  );
}

function Router() {
  const { isAuthenticated, isLoading } = useWalletAuth();
  if (isLoading) return <LoadingScreen />;

  const guarded = (page: React.ComponentType) => isAuthenticated ? page : ProtectedRouteRedirect;
  return (
    <Suspense fallback={<LoadingScreen />}>
      <Switch>
        <Route path="/" component={isAuthenticated ? Dashboard : Landing} />
        {publicPages.map(([path, page]) => <Route key={path} path={path} component={page} />)}
        {accountRoutes.map(([path, page]) => <Route key={path} path={path} component={guarded(page)} />)}
        <Route path="/fleets">{isAuthenticated ? <FleetManagePage /> : <Redirect to="/fleet" />}</Route>
        <Route path="/admin">{isAuthenticated ? <AdminDashboard /> : <Redirect to="/" />}</Route>
        <Route path="/checkout"><Redirect to="/billing" /></Route>
        <Route path="/mcp"><Redirect to="/docs" /></Route>
        <Route component={NotFound} />
      </Switch>
    </Suspense>
  );
}

function ThemeSync() {
  useTheme();
  return null;
}

function Navigation() {
  const { parser } = useRouter();
  const find = useCallback((path: string) => clientRoutes.find(([pattern]) => matchRoute(parser, pattern, path)[0]), [parser]);
  const isClientRoute = useCallback((path: string) => Boolean(find(path)), [find]);

  useEffect(() => {
    const load = async (path: string) => { await find(path)?.[1]?.preload(); };
    registerPreload(load);
    // Once the first page is idle, fetch the pages in the main menu so opening them is immediate.
    const connection = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection;
    if (connection?.saveData) return;
    const id = window.setTimeout(() => MAIN_PAGES.forEach((path) => void load(path).catch(() => undefined)), 2500);
    return () => window.clearTimeout(id);
  }, [find]);

  useEffect(() => softenWheel(), []);

  return <PageTransitions isClientRoute={isClientRoute} />;
}

function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <LocationRouter aroundNav={aroundNav}>
        <TooltipProvider>
          <ThemeSync />
          <Toaster />
          <Router />
          <Navigation />
        </TooltipProvider>
      </LocationRouter>
    </QueryClientProvider>
  );
}

export default App;
