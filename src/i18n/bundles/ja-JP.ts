import semiLocale from "@douyinfe/semi-ui-19/lib/es/locale/source/ja_JP";
import apps from "../locales/ja-JP/apps.json";
import common from "../locales/ja-JP/common.json";
import connections from "../locales/ja-JP/connections.json";
import diagnostics from "../locales/ja-JP/diagnostics.json";
import listeners from "../locales/ja-JP/listeners.json";
import logs from "../locales/ja-JP/logs.json";
import nodes from "../locales/ja-JP/nodes.json";
import overview from "../locales/ja-JP/overview.json";
import processRouting from "../locales/ja-JP/processRouting.json";
import settings from "../locales/ja-JP/settings.json";
import subscriptions from "../locales/ja-JP/subscriptions.json";
import validation from "../locales/ja-JP/validation.json";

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
