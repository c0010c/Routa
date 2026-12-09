import semiLocale from "@douyinfe/semi-ui-19/lib/es/locale/source/tr_TR";
import apps from "../locales/tr-TR/apps.json";
import common from "../locales/tr-TR/common.json";
import connections from "../locales/tr-TR/connections.json";
import diagnostics from "../locales/tr-TR/diagnostics.json";
import listeners from "../locales/tr-TR/listeners.json";
import logs from "../locales/tr-TR/logs.json";
import nodes from "../locales/tr-TR/nodes.json";
import overview from "../locales/tr-TR/overview.json";
import processRouting from "../locales/tr-TR/processRouting.json";
import settings from "../locales/tr-TR/settings.json";
import subscriptions from "../locales/tr-TR/subscriptions.json";
import validation from "../locales/tr-TR/validation.json";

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
