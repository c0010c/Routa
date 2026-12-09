import semiLocale from "@douyinfe/semi-ui-19/lib/es/locale/source/es";
import apps from "../locales/es-ES/apps.json";
import common from "../locales/es-ES/common.json";
import connections from "../locales/es-ES/connections.json";
import diagnostics from "../locales/es-ES/diagnostics.json";
import listeners from "../locales/es-ES/listeners.json";
import logs from "../locales/es-ES/logs.json";
import nodes from "../locales/es-ES/nodes.json";
import overview from "../locales/es-ES/overview.json";
import processRouting from "../locales/es-ES/processRouting.json";
import settings from "../locales/es-ES/settings.json";
import subscriptions from "../locales/es-ES/subscriptions.json";
import validation from "../locales/es-ES/validation.json";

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
