import { ConfigProvider } from "@douyinfe/semi-ui-19";
import en_US from "@douyinfe/semi-ui-19/lib/es/locale/source/en_US";
import zh_CN from "@douyinfe/semi-ui-19/lib/es/locale/source/zh_CN";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { HashRouter, Navigate, Route, Routes } from "react-router-dom";
import { useDesktopState } from "./api/desktop";
import { useRuntimeEvents } from "./api/events";
import { ApplyResultProvider } from "./components/ApplyResultSnackbar";
import { AppShell } from "./components/AppShell";
import { ExitConfirmDialog } from "./components/ExitConfirmDialog";
import { syncResolvedLanguage } from "./i18n";
import { OverviewPage } from "./pages/OverviewPage";
import { ListenersPage } from "./pages/ListenersPage";
import { AppsPage } from "./pages/AppsPage";
import { ProcessRoutingPage } from "./pages/ProcessRoutingPage";
import { SubscriptionsPage } from "./pages/SubscriptionsPage";
import { NodesPage } from "./pages/NodesPage";
import { ConnectionsPage } from "./pages/ConnectionsPage";
import { LogsPage } from "./pages/LogsPage";
import { SettingsPage } from "./pages/SettingsPage";
import { DiagnosticsPage } from "./pages/DiagnosticsPage";

function Events() {
  useRuntimeEvents();
  const { data: desktop } = useDesktopState();
  useEffect(() => {
    if (desktop?.resolved_language) {
      syncResolvedLanguage(desktop.resolved_language);
    }
  }, [desktop?.resolved_language]);
  return null;
}

function ApplicationShell() {
  return (
    <AppShell>
      <ExitConfirmDialog />
      <Routes>
        <Route path="/" element={<OverviewPage />} />
        <Route path="/listeners" element={<ListenersPage />} />
        <Route path="/apps" element={<AppsPage />} />
        <Route path="/process-routing" element={<ProcessRoutingPage />} />
        <Route path="/subscriptions" element={<SubscriptionsPage />} />
        <Route path="/nodes" element={<NodesPage />} />
        <Route path="/connections" element={<ConnectionsPage />} />
        <Route path="/logs" element={<LogsPage />} />
        <Route path="/settings" element={<SettingsPage />} />
        <Route path="/diagnostics" element={<DiagnosticsPage />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </AppShell>
  );
}

export default function App() {
  // Keep the client with its query observers when Fast Refresh re-evaluates this module.
  const [queryClient] = useState(() => new QueryClient());
  const { i18n } = useTranslation();
  const semiLocale = i18n.language === "en-US" ? en_US : zh_CN;

  return (
    <ConfigProvider locale={semiLocale}>
      <QueryClientProvider client={queryClient}>
        <ApplyResultProvider>
          <Events />
          <HashRouter>
            <ApplicationShell />
          </HashRouter>
        </ApplyResultProvider>
      </QueryClientProvider>
    </ConfigProvider>
  );
}
