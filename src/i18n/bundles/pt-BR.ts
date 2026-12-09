import semiLocale from "@douyinfe/semi-ui-19/lib/es/locale/source/pt_BR";
import apps from "../locales/pt-BR/apps.json";
import common from "../locales/pt-BR/common.json";
import connections from "../locales/pt-BR/connections.json";
import diagnostics from "../locales/pt-BR/diagnostics.json";
import listeners from "../locales/pt-BR/listeners.json";
import logs from "../locales/pt-BR/logs.json";
import nodes from "../locales/pt-BR/nodes.json";
import overview from "../locales/pt-BR/overview.json";
import processRouting from "../locales/pt-BR/processRouting.json";
import settings from "../locales/pt-BR/settings.json";
import subscriptions from "../locales/pt-BR/subscriptions.json";
import validation from "../locales/pt-BR/validation.json";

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
