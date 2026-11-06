import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { commands, type AiAppError, type AiAppView, type Result } from "../bindings";
import { useApplyResult } from "../components/ApplyResultSnackbar";
import { errorMessage, make } from "./client";

/** Carries the typed backend error so the page can branch on it. */
export class AiAppErrorException extends Error {
  constructor(public readonly error: AiAppError) {
    super(typeof error === "string" ? error : "Invalid" in error ? error.Invalid.message : "存在冲突的规则");
  }
}

const APPS_KEY = ["aiApps"];

function useInvalidate(extra: string[][] = []) {
  const qc = useQueryClient();
  // Resolves once the refetches finish, so callers see fresh data when the mutation settles.
  return () =>
    Promise.all([APPS_KEY, ["model"], ["procroute"], ...extra].map((k) => qc.invalidateQueries({ queryKey: k }))).then(() => {});
}

export function useAiApps() {
  return useQuery({ queryKey: APPS_KEY, queryFn: () => commands.aiAppsList(false), refetchInterval: 5000 });
}

export function useRescanAiApps() {
  const qc = useQueryClient();
  const apply = useApplyResult();
  return useMutation({
    mutationFn: () => commands.aiAppsList(true),
    onSuccess: (apps: AiAppView[]) => qc.setQueryData(APPS_KEY, apps),
    onError: (e) => apply.showError(errorMessage(e)),
  });
}

/**
 * Enable/disable an app. Failures are thrown as `AiAppErrorException` (never shown globally)
 * so the caller can handle Conflict / NeedsTarget / ComponentMissing / Invalid.
 */
export function useAiSetEnabled() {
  const invalidate = useInvalidate([["status"]]);
  const m = useMutation({
    mutationFn: async (a: Parameters<typeof commands.aiAppSetEnabled>) => {
      const r = await commands.aiAppSetEnabled(...a);
      if (r.status === "error") throw new AiAppErrorException(r.error);
    },
    onSuccess: invalidate,
  });
  return {
    ...m,
    mutate: (...a: Parameters<typeof commands.aiAppSetEnabled>) => m.mutate(a),
    mutateAsync: (...a: Parameters<typeof commands.aiAppSetEnabled>) => m.mutateAsync(a),
  };
}

/** `make` plus an `["aiApps"]` refresh once the command settles (these commands only return string errors). */
function makeAi<A extends unknown[], T>(get: () => (...a: A) => Promise<Result<T, string>>) {
  const hook = make(get);
  return (options?: Parameters<typeof hook>[0]) => {
    const base = hook(options);
    const invalidate = useInvalidate();
    const mutateAsync = (...a: A) => base.mutateAsync(...a).finally(invalidate);
    return {
      ...base,
      mutateAsync,
      mutate: (...a: A) => {
        mutateAsync(...a).catch(() => {}); // already reported by the mutation's onError
      },
    };
  };
}

export const useAiSetTarget = makeAi(() => commands.aiAppSetTarget);
export const useAiSave = makeAi(() => commands.aiAppSave);
export const useAiReset = makeAi(() => commands.aiAppReset);
export const useAiAddCustom = makeAi(() => commands.aiAppAddCustom);
export const useAiRemove = makeAi(() => commands.aiAppRemove);
export const useAiLaunch = makeAi(() => commands.aiAppLaunch);
export const useAiOpenLocation = makeAi(() => commands.aiAppOpenLocation);

export const aiProbe = (path: string) => commands.aiAppProbe(path);
