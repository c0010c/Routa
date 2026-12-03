import { CssBaseline, ThemeProvider } from "@mui/material";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { StrictMode, useState } from "react";
import { createRoot } from "react-dom/client";
import { HashRouter, Navigate, Route, Routes } from "react-router-dom";
import { ApplyResultProvider } from "../../src/components/ApplyResultSnackbar";
import { ExitConfirmDialog } from "../../src/components/ExitConfirmDialog";
import { InterfaceProvider } from "../../src/components/InterfaceProvider";
import { initMockBackend } from "./mockBackend";
import { AiAppsPage } from "./pages/AiAppsPage";
import { ConnectionsPage } from "./pages/ConnectionsPage";
import { DiagnosticsPage } from "./pages/DiagnosticsPage";
import { ListenersPage } from "./pages/ListenersPage";
import { LogsPage } from "./pages/LogsPage";
import { NodesPage } from "./pages/NodesPage";
import { OverviewPage } from "./pages/OverviewPage";
import { ProcessRoutingPage } from "./pages/ProcessRoutingPage";
import { SettingsPage } from "./pages/SettingsPage";
import { SubscriptionsPage } from "./pages/SubscriptionsPage";
import { reviewTheme } from "./theme";
import { UnifiedLayout } from "./ui/Layout";

initMockBackend();

function ReviewApp() {
  const [queryClient] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: {
            retry: false,
            refetchOnWindowFocus: false,
          },
        },
      }),
  );

  return (
    <ThemeProvider theme={reviewTheme}>
      <QueryClientProvider client={queryClient}>
        <ApplyResultProvider>
          <ExitConfirmDialog />
          <InterfaceProvider>
            <HashRouter>
              <CssBaseline enableColorScheme />
              <UnifiedLayout>
                <Routes>
                  <Route path="/" element={<OverviewPage />} />
                  <Route path="/listeners" element={<ListenersPage />} />
                  <Route path="/ai-apps" element={<AiAppsPage />} />
                  <Route path="/process-routing" element={<ProcessRoutingPage />} />
                  <Route path="/subscriptions" element={<SubscriptionsPage />} />
                  <Route path="/nodes" element={<NodesPage />} />
                  <Route path="/connections" element={<ConnectionsPage />} />
                  <Route path="/logs" element={<LogsPage />} />
                  <Route path="/settings" element={<SettingsPage />} />
                  <Route path="/diagnostics" element={<DiagnosticsPage />} />
                  <Route path="*" element={<Navigate to="/" replace />} />
                </Routes>
              </UnifiedLayout>
            </HashRouter>
          </InterfaceProvider>
        </ApplyResultProvider>
      </QueryClientProvider>
    </ThemeProvider>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ReviewApp />
  </StrictMode>,
);
