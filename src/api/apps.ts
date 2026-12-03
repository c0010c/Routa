import { useQuery, useQueryClient } from "@tanstack/react-query";
import { commands, type DelayResult } from "../bindings";
import { make } from "./client";

export function useApps() {
  return useQuery({
    queryKey: ["apps"],
    queryFn: () => commands.appsList(),
    refetchInterval: 3000,
  });
}

// make() refreshes model/status/procroute on success; the card list refreshes by its own poll.
export const useEnableApp = make(() => commands.enableApp);
export const useDisableApp = make(() => commands.disableApp);
export const useLaunchApp = make(() => commands.launchApp);
export const useAppConflicts = make(() => commands.appConflicts);

/** Delay of an app's exit path, measured on demand and cached for a minute. */
export function useAppDelay(appId: string, proxyName: string | undefined) {
  const qc = useQueryClient();
  const key = ["appDelay", appId, proxyName];
  const q = useQuery({
    queryKey: key,
    enabled: !!proxyName,
    staleTime: 60_000,
    retry: false,
    queryFn: async (): Promise<DelayResult> => {
      const r = await commands.testAppDelay(appId, proxyName!);
      if (r.status === "error") throw new Error(r.error);
      return r.data;
    },
  });
  return {
    result: q.data,
    pending: q.isFetching,
    measure: () => void qc.invalidateQueries({ queryKey: key }),
  };
}
