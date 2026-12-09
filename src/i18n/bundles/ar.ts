import semiLocale from "@douyinfe/semi-ui-19/lib/es/locale/source/ar";
import apps from "../locales/ar/apps.json";
import common from "../locales/ar/common.json";
import connections from "../locales/ar/connections.json";
import diagnostics from "../locales/ar/diagnostics.json";
import listeners from "../locales/ar/listeners.json";
import logs from "../locales/ar/logs.json";
import nodes from "../locales/ar/nodes.json";
import overview from "../locales/ar/overview.json";
import processRouting from "../locales/ar/processRouting.json";
import settings from "../locales/ar/settings.json";
import subscriptions from "../locales/ar/subscriptions.json";
import validation from "../locales/ar/validation.json";

export const messages = {
  common,
  validation,
  overview,
  listeners,
  apps,
  processRouting,
  subscriptions,
  nodes,
  connections,
  logs,
  settings,
  diagnostics,
} as const;

export { semiLocale };
