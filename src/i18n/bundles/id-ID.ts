import semiLocale from "@douyinfe/semi-ui-19/lib/es/locale/source/id_ID";
import apps from "../locales/id-ID/apps.json";
import common from "../locales/id-ID/common.json";
import connections from "../locales/id-ID/connections.json";
import diagnostics from "../locales/id-ID/diagnostics.json";
import listeners from "../locales/id-ID/listeners.json";
import logs from "../locales/id-ID/logs.json";
import nodes from "../locales/id-ID/nodes.json";
import overview from "../locales/id-ID/overview.json";
import processRouting from "../locales/id-ID/processRouting.json";
import settings from "../locales/id-ID/settings.json";
import subscriptions from "../locales/id-ID/subscriptions.json";
import validation from "../locales/id-ID/validation.json";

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
