import semiLocale from "@douyinfe/semi-ui-19/lib/es/locale/source/zh_TW";
import apps from "../locales/zh-TW/apps.json";
import common from "../locales/zh-TW/common.json";
import connections from "../locales/zh-TW/connections.json";
import diagnostics from "../locales/zh-TW/diagnostics.json";
import listeners from "../locales/zh-TW/listeners.json";
import logs from "../locales/zh-TW/logs.json";
import nodes from "../locales/zh-TW/nodes.json";
import overview from "../locales/zh-TW/overview.json";
import processRouting from "../locales/zh-TW/processRouting.json";
import settings from "../locales/zh-TW/settings.json";
import subscriptions from "../locales/zh-TW/subscriptions.json";
import validation from "../locales/zh-TW/validation.json";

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
