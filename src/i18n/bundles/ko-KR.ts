import semiLocale from "@douyinfe/semi-ui-19/lib/es/locale/source/ko_KR";
import apps from "../locales/ko-KR/apps.json";
import common from "../locales/ko-KR/common.json";
import connections from "../locales/ko-KR/connections.json";
import diagnostics from "../locales/ko-KR/diagnostics.json";
import listeners from "../locales/ko-KR/listeners.json";
import logs from "../locales/ko-KR/logs.json";
import nodes from "../locales/ko-KR/nodes.json";
import overview from "../locales/ko-KR/overview.json";
import processRouting from "../locales/ko-KR/processRouting.json";
import settings from "../locales/ko-KR/settings.json";
import subscriptions from "../locales/ko-KR/subscriptions.json";
import validation from "../locales/ko-KR/validation.json";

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
