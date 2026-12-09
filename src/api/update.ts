import { useQuery } from "@tanstack/react-query";
import { commands, type UpdateView } from "../bindings";
import i18n from "../i18n";
import { errorMessage } from "./client";

export function useUpdate() {
  return useQuery({ queryKey: ["update"], queryFn: () => commands.updateStatus() });
}

export async function checkUpdate(): Promise<UpdateView> {
  const r = await commands.updateCheck();
  if (r.status === "error") throw new Error(i18n.t("common:update.checkFailed"));
  return r.data;
}

export async function installUpdate(): Promise<void> {
  const r = await commands.updateInstall();
  if (r.status === "error") throw new Error(errorMessage(r.error));
}
