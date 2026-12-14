"use client";

import { useState } from "react";
import { useSearchParams } from "next/navigation";
import {
  createActionIntentClearedHref,
  type CreateActionId,
} from "@/lib/create-actions";

export function useCreateDialogIntent(
  action: CreateActionId,
  resetDraft: () => void,
) {
  const requested = useSearchParams().get("create") === action;
  const [intent, setIntent] = useState({ requested, dismissed: false });
  const [manuallyOpen, setManuallyOpen] = useState(false);

  // A new URL intent starts a fresh draft without remounting the trigger.
  if (intent.requested !== requested) {
    setIntent({ requested, dismissed: false });
    if (requested) {
      setManuallyOpen(false);
      resetDraft();
    }
  }

  function setOpen(next: boolean) {
    setManuallyOpen(next);
    if (next) {
      resetDraft();
    } else if (requested && !intent.dismissed) {
      setIntent({ requested, dismissed: true });
      const current = new URL(window.location.href);
      const href =
        current.searchParams.get("create") === action
          ? createActionIntentClearedHref(current.href)
          : null;
      // Only dialog state changed; do not re-fetch the resource list.
      if (href) window.history.replaceState(null, "", href);
    }
  }

  return { open: manuallyOpen || (requested && !intent.dismissed), setOpen };
}
