import semiLocale from "@douyinfe/semi-ui-19/lib/es/locale/source/ru_RU";
import apps from "../locales/ru-RU/apps.json";
import common from "../locales/ru-RU/common.json";
import connections from "../locales/ru-RU/connections.json";
import diagnostics from "../locales/ru-RU/diagnostics.json";
import listeners from "../locales/ru-RU/listeners.json";
import logs from "../locales/ru-RU/logs.json";
import nodes from "../locales/ru-RU/nodes.json";
import overview from "../locales/ru-RU/overview.json";
import processRouting from "../locales/ru-RU/processRouting.json";
import settings from "../locales/ru-RU/settings.json";
import subscriptions from "../locales/ru-RU/subscriptions.json";
import validation from "../locales/ru-RU/validation.json";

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
