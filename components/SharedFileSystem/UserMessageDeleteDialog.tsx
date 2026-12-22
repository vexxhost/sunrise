"use client";

import { ResourceDeletionDialog } from "@/components/mutations/ResourceDeletionDialog";
import { deleteUserMessageAction } from "@/lib/openstack/manila-actions";
import type { MutationScope } from "@/lib/mutations";
import type { ManilaUserMessage } from "@/types/openstack";

export function UserMessageDeleteDialog({
  messages,
  onCloseAutoFocus,
  onComplete,
  onOpenChange,
  scope,
}: {
  messages: ManilaUserMessage[];
  onCloseAutoFocus: (event: Event) => void;
  onComplete: (acceptedIds: string[]) => Promise<void> | void;
  onOpenChange: () => void;
  scope: MutationScope;
}) {
  const multiple = messages.length > 1;

  return (
    <ResourceDeletionDialog
      resources={messages.map(({ id, user_message }) => ({ id, name: user_message?.trim() || "No message text" }))}
      scope={scope}
      remove={deleteUserMessageAction}
      onComplete={onComplete}
      onClose={onOpenChange}
      onCloseAutoFocus={onCloseAutoFocus}
      title={multiple ? "Delete user messages?" : "Delete user message?"}
      description={`This removes the selected diagnostic record${
        multiple ? "s" : ""
      } only. It does not change affected resources or retry failed operations.`}
      confirmLabel={multiple ? "Delete messages" : "Delete message"}
      unconfirmedMessage="Refresh User Messages and check whether this record is still present before trying again."
      showIds
      concurrency={4}
    />
  );
}
