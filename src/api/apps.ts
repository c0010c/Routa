import { useQuery } from "@tanstack/react-query";
import { commands } from "../bindings";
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
