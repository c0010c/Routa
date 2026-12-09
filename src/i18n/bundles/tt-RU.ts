// Semi Design 2.105 does not ship a dedicated Tatar locale; fall back to Russian (Cyrillic).
import semiLocale from "@douyinfe/semi-ui-19/lib/es/locale/source/ru_RU";
import apps from "../locales/tt-RU/apps.json";
import common from "../locales/tt-RU/common.json";
import connections from "../locales/tt-RU/connections.json";
import diagnostics from "../locales/tt-RU/diagnostics.json";
import listeners from "../locales/tt-RU/listeners.json";
import logs from "../locales/tt-RU/logs.json";
import nodes from "../locales/tt-RU/nodes.json";
import overview from "../locales/tt-RU/overview.json";
import processRouting from "../locales/tt-RU/processRouting.json";
import settings from "../locales/tt-RU/settings.json";
import subscriptions from "../locales/tt-RU/subscriptions.json";
import validation from "../locales/tt-RU/validation.json";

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
