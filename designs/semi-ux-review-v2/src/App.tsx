import { AppShell } from './components/AppShell';
import { DiffAnnotationsProvider } from './components/DiffAnnotations';
import { RoutaProvider, useRouta } from './store/RoutaStore';
import { ConnectionsPage, LogsPage, OverviewPage } from './pages/OverviewPage';
import { ListenersPage } from './pages/ListenersPage';
import { AiAppsPage } from './pages/AiAppsPage';
import { ProcessRoutingPage } from './pages/ProcessRoutingPage';
import { SubscriptionsPage } from './pages/SubscriptionsPage';
import { NodesPage } from './pages/NodesPage';
import { DiagnosticsPage, SettingsPage } from './pages/SettingsPage';

function RoutaRouter() {
  const { route } = useRouta();

  return (
    <AppShell>
      {route === 'overview' && <OverviewPage />}
      {route === 'listeners' && <ListenersPage />}
      {route === 'ai-apps' && <AiAppsPage />}
      {route === 'process-routing' && <ProcessRoutingPage />}
      {route === 'subscriptions' && <SubscriptionsPage />}
      {route === 'nodes' && <NodesPage />}
      {route === 'connections' && <ConnectionsPage />}
      {route === 'logs' && <LogsPage />}
      {route === 'settings' && <SettingsPage />}
      {route === 'diagnostics' && <DiagnosticsPage />}
    </AppShell>
  );
}

export default function App() {
  return (
    <RoutaProvider>
      <DiffAnnotationsProvider>
        <RoutaRouter />
      </DiffAnnotationsProvider>
    </RoutaProvider>
  );
}
