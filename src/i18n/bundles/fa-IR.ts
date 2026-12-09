import semiLocale from "@douyinfe/semi-ui-19/lib/es/locale/source/fa_IR";
import apps from "../locales/fa-IR/apps.json";
import common from "../locales/fa-IR/common.json";
import connections from "../locales/fa-IR/connections.json";
import diagnostics from "../locales/fa-IR/diagnostics.json";
import listeners from "../locales/fa-IR/listeners.json";
import logs from "../locales/fa-IR/logs.json";
import nodes from "../locales/fa-IR/nodes.json";
import overview from "../locales/fa-IR/overview.json";
import processRouting from "../locales/fa-IR/processRouting.json";
import settings from "../locales/fa-IR/settings.json";
import subscriptions from "../locales/fa-IR/subscriptions.json";
import validation from "../locales/fa-IR/validation.json";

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
