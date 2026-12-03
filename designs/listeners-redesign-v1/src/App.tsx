import { AppShell } from './components/AppShell';
import { RoutaProvider, useRouta } from './store/RoutaStore';
import { ConnectionsPage, LogsPage, OverviewPage } from './pages/OverviewPage';
import { ListenersCompare } from './pages/listeners/ListenersCompare';
import './pages/listeners/listeners-redesign.css';
import { AiAppsCompare } from './pages/ai/AiAppsCompare';
import './pages/ai/ai-cards.css';
import { ProcessRoutingPage } from './pages/ProcessRoutingPage';
import { SubscriptionsPage } from './pages/SubscriptionsPage';
import { NodesPage } from './pages/NodesPage';
import { DiagnosticsPage, SettingsPage } from './pages/SettingsPage';

function RoutaRouter() {
  const { route } = useRouta();

  return (
    <AppShell>
      {route === 'overview' && <OverviewPage />}
      {route === 'listeners' && <ListenersCompare />}
      {route === 'ai-apps' && <AiAppsCompare />}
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
      <RoutaRouter />
    </RoutaProvider>
  );
}
