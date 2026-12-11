"use client";

import { useId, useState, type FormEvent } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { notificationOutcomeLabels } from "@/lib/notification-history";
import {
  notificationMuteOutcomes,
  notificationServiceIds,
  notificationServiceNames,
  type NotificationMuteRules,
} from "@/lib/notification-preferences";
import { useOperations } from "./OperationsProvider";

const services = notificationServiceIds.toSorted((left, right) =>
  notificationServiceNames[left].localeCompare(notificationServiceNames[right]),
);

function toggle<T>(values: T[], value: T, checked: boolean) {
  return checked ? [...values, value] : values.filter((entry) => entry !== value);
}

function sameSelection<T>(left: T[], right: T[]) {
  return left.length === right.length && left.every((value) => right.includes(value));
}

function MuteRulesForm({ onClose }: { onClose: () => void }) {
  const { muteRules, muteChangePending, canSaveMute, saveMuteRules } = useOperations();
  const [draft, setDraft] = useState(muteRules);
  const [error, setError] = useState(false);
  const id = useId();
  const unchanged = sameSelection(draft.services, muteRules.services) &&
    sameSelection(draft.outcomes, muteRules.outcomes);
  const disabled = !canSaveMute || muteChangePending;

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (disabled || unchanged) return;
    setError(false);
    if (await saveMuteRules(draft)) onClose();
    else setError(true);
  }

  function setSelection<K extends keyof NotificationMuteRules>(kind: K, selection: NotificationMuteRules[K]) {
    setDraft((current) => ({ ...current, [kind]: selection }));
    setError(false);
  }

  return (
    <form className="flex min-h-0 flex-col" onSubmit={(event) => void submit(event)}>
      <div className="min-h-0 space-y-4 overflow-y-auto overscroll-contain px-4 py-4 sm:px-6">
        <fieldset disabled={disabled} className="min-w-0">
          <legend className="mb-1 text-sm font-semibold">Mute by service</legend>
          <div className="grid gap-x-4 sm:grid-cols-2">
            {services.map((service) => (
              <Label key={service} htmlFor={`${id}-${service}`} className="flex min-h-8 items-center gap-2 py-1.5">
                <Checkbox
                  id={`${id}-${service}`}
                  checked={draft.services.includes(service)}
                  onCheckedChange={(checked) => setSelection("services", toggle(draft.services, service, checked === true))}
                />
                {notificationServiceNames[service]}
              </Label>
            ))}
          </div>
        </fieldset>
        <fieldset disabled={disabled} className="min-w-0 border-t pt-3">
          <legend className="pr-2 text-sm font-semibold">Mute by outcome</legend>
          <div className="grid gap-x-4 sm:grid-cols-2">
            {notificationMuteOutcomes.map((outcome) => (
              <Label key={outcome} htmlFor={`${id}-${outcome}`} className="flex min-h-8 items-center gap-2 py-1.5">
                <Checkbox
                  id={`${id}-${outcome}`}
                  checked={draft.outcomes.includes(outcome)}
                  onCheckedChange={(checked) => setSelection("outcomes", toggle(draft.outcomes, outcome, checked === true))}
                />
                {notificationOutcomeLabels[outcome]}
              </Label>
            ))}
          </div>
        </fieldset>
        {error ? <p role="alert" className="text-sm text-status-danger">Could not save notification preferences.</p> : null}
      </div>
      <DialogFooter className="shrink-0 flex-row flex-wrap justify-end border-t px-4 py-3 sm:px-6">
        <Button type="button" variant="outline" disabled={muteChangePending} onClick={onClose}>Cancel</Button>
        <Button type="submit" disabled={!canSaveMute || unchanged} loading={muteChangePending}>Save preferences</Button>
      </DialogFooter>
    </form>
  );
}

export function NotificationPreferencesDialog({
  open,
  onOpenChange,
  onRestoreFocus,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onRestoreFocus: () => void;
}) {
  const { notificationsMuted, muteChangePending } = useOperations();
  return (
    <Dialog open={open} onOpenChange={(next) => !muteChangePending && onOpenChange(next)}>
      <DialogContent
        className="flex max-h-[min(90dvh,42rem)] flex-col gap-0 overflow-hidden p-0 sm:max-w-lg"
        showCloseButton={false}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          onRestoreFocus();
        }}
      >
        <DialogHeader className="shrink-0 border-b px-4 py-4 text-left sm:px-6">
          <DialogTitle>Notification preferences</DialogTitle>
          <DialogDescription className="sr-only">Choose which toasts to mute.</DialogDescription>
          {notificationsMuted ? <Badge variant="outline">All toasts muted</Badge> : null}
        </DialogHeader>
        {open ? <MuteRulesForm onClose={() => onOpenChange(false)} /> : null}
      </DialogContent>
    </Dialog>
  );
}
