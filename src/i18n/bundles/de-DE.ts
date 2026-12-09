import semiLocale from "@douyinfe/semi-ui-19/lib/es/locale/source/de";
import apps from "../locales/de-DE/apps.json";
import common from "../locales/de-DE/common.json";
import connections from "../locales/de-DE/connections.json";
import diagnostics from "../locales/de-DE/diagnostics.json";
import listeners from "../locales/de-DE/listeners.json";
import logs from "../locales/de-DE/logs.json";
import nodes from "../locales/de-DE/nodes.json";
import overview from "../locales/de-DE/overview.json";
import processRouting from "../locales/de-DE/processRouting.json";
import settings from "../locales/de-DE/settings.json";
import subscriptions from "../locales/de-DE/subscriptions.json";
import validation from "../locales/de-DE/validation.json";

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
