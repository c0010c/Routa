import { useCallback } from "react";
import { invoke } from "@tauri-apps/api/core";
import { useQueryClient } from "@tanstack/react-query";
import type {
  ApplyOutcome,
  NodeRef,
  Subscription,
  SubscriptionPreview,
  ValidationError,
} from "../bindings";
import { errorMessage, isValidationError, validationText } from "./client";

async function command<T>(name: string, args: Record<string, unknown>): Promise<T> {
  try {
    return await invoke<T>(name, args);
  } catch (e) {
    if (Array.isArray(e)) throw { kind: "validation", errors: e as ValidationError[] };
    throw e;
  }
}

export function subscriptionError(error: unknown) {
  return isValidationError(error) ? validationText(error.errors) : errorMessage(error);
}

export function useSubscriptionCommands() {
  const qc = useQueryClient();
  const invalidate = useCallback(async () => {
    await Promise.all(
      ["model", "status", "procroute", "desktop", "aiApps"].map((key) =>
        qc.invalidateQueries({ queryKey: [key] }),
      ),
    );
  }, [qc]);
  return {
    invalidate,
    preview: async (s: Subscription) => {
      try {
        return await command<SubscriptionPreview>("preview_subscription", { s });
      } finally {
        await invalidate();
      }
    },
    commit: async (preview: SubscriptionPreview, replacement: NodeRef | null) => {
      try {
        return await command<ApplyOutcome>("commit_subscription_preview", {
          preview,
          replacement,
        });
      } finally {
        await invalidate();
      }
    },
    remove: async (id: string, replacement: NodeRef | null) => {
      try {
        return await command<{ token: string; outcome: ApplyOutcome }>(
          "delete_subscription_replacing",
          { id, replacement },
        );
      } finally {
        await invalidate();
      }
    },
    restore: async (token: string) => {
      try {
        return await command<ApplyOutcome>("restore_subscription", { token });
      } finally {
        await invalidate();
      }
    },
    retry: async (id: string) => {
      try {
        return await command<ApplyOutcome>("retry_subscription_apply", { id });
      } finally {
        await invalidate();
      }
    },
  };
}
