"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Download, KeyRound, Plus } from "lucide-react";

import { MutationAlert } from "@/components/mutations/MutationAlert";
import { Button } from "@/components/ui/button";
import { CopyButton } from "@/components/ui/copy-button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { createKeypairAction } from "@/lib/openstack/nova-actions";
import { useClearCreateActionIntent } from "@/hooks/useClearCreateActionIntent";
import { useDialogFocusReturn } from "@/hooks/useDialogFocusReturn";
import { KEY_PAIR_LIST_ID } from "@/lib/resource-detail-paths";

interface KeypairActionsProps {
  initiallyOpen?: boolean;
  projectId?: string;
  regionId?: string;
}

export function KeypairActions({
  initiallyOpen = false,
  projectId,
  regionId,
}: KeypairActionsProps) {
  const queryClient = useQueryClient();
  const clearCreateActionIntent = useClearCreateActionIntent();
  const { triggerRef, onCloseAutoFocus } = useDialogFocusReturn(() =>
    document.getElementById(KEY_PAIR_LIST_ID),
  );
  const privateKeyRef = useRef<HTMLTextAreaElement>(null);
  const doneRef = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(initiallyOpen);
  const [mode, setMode] = useState<"generate" | "import">("generate");
  const [name, setName] = useState("");
  const [publicKey, setPublicKey] = useState("");
  const [generation, setGeneration] = useState<{ privateKey?: string } | null>(
    null,
  );
  const [error, setError] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();

  const privateKey = generation?.privateKey;

  useEffect(() => {
    if (generation && !isPending) {
      (privateKeyRef.current ?? doneRef.current)?.focus();
    }
  }, [generation, isPending]);

  const close = () => {
    setOpen(false);
    setMode("generate");
    setName("");
    setPublicKey("");
    setGeneration(null);
    setError(null);
    clearCreateActionIntent();
  };

  const submit = () => {
    if (isPending || generation || !projectId || !regionId) return;
    startTransition(async () => {
      setError(null);
      const result = await createKeypairAction(
        { projectId, regionId },
        {
          name,
          publicKey: mode === "import" ? publicKey : undefined,
        },
      );
      if (!result.ok) {
        setError(result.error.message);
        return;
      }

      const refresh = queryClient.invalidateQueries({
        queryKey: [regionId, projectId, "keypairs"],
      });
      if (mode === "generate") {
        setGeneration({ privateKey: result.data.private_key || undefined });
        void refresh;
      } else {
        await refresh;
        close();
      }
    });
  };

  const downloadPrivateKey = () => {
    if (!privateKey) return;
    const url = URL.createObjectURL(
      new Blob([privateKey.endsWith("\n") ? privateKey : `${privateKey}\n`], {
        type: "application/x-pem-file",
      }),
    );
    const link = document.createElement("a");
    link.href = url;
    link.download = `${name}.pem`;
    link.click();
    URL.revokeObjectURL(url);
  };

  return (
    <>
      <Button
        disabled={!projectId || !regionId}
        aria-haspopup="dialog"
        onClick={(event) => {
          triggerRef.current = event.currentTarget;
          setOpen(true);
        }}
        size="lg"
      >
        <Plus className="size-4" />
        Add key pair
      </Button>

      <Dialog
        open={open}
        onOpenChange={(next) => !next && !isPending && close()}
      >
        <DialogContent
          className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-2xl"
          showCloseButton={!isPending}
          onCloseAutoFocus={onCloseAutoFocus}
        >
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <KeyRound className="size-5" />
              Add key pair
            </DialogTitle>
            <DialogDescription>
              Generate a new SSH key or import an existing public key.
            </DialogDescription>
          </DialogHeader>

          {privateKey ? (
            <div className="space-y-4">
              <MutationAlert
                variant="warning"
                title="Save this private key now"
              >
                Nova will not return the private key again. Store it securely
                before closing this dialog.
              </MutationAlert>
              <Textarea
                ref={privateKeyRef}
                className="min-h-52 font-mono text-xs"
                readOnly
                value={privateKey}
                aria-label="Generated private key"
              />
              <div className="flex flex-wrap gap-2">
                <Button type="button" onClick={downloadPrivateKey}>
                  <Download className="size-4" />
                  Download {name}.pem
                </Button>
                <CopyButton
                  value={privateKey}
                  label="Copy"
                  showLabel
                  variant="outline"
                />
              </div>
            </div>
          ) : generation ? (
            <MutationAlert variant="warning">
              Nova created the key pair but did not return private key material.
            </MutationAlert>
          ) : (
            <Tabs
              value={mode}
              onValueChange={(value) => setMode(value as typeof mode)}
            >
              <TabsList className="grid w-full grid-cols-2">
                <TabsTrigger value="generate" disabled={isPending}>
                  Generate
                </TabsTrigger>
                <TabsTrigger value="import" disabled={isPending}>
                  Import public key
                </TabsTrigger>
              </TabsList>
              <div className="mt-4 space-y-4">
                <div className="space-y-1.5">
                  <Label htmlFor="keypair-name">Name</Label>
                  <Input
                    id="keypair-name"
                    autoFocus
                    maxLength={255}
                    value={name}
                    onChange={(event) => setName(event.target.value)}
                    placeholder="operator-key"
                    disabled={isPending}
                  />
                  <p className="text-xs text-muted-foreground">
                    Use letters, numbers, periods, underscores, or hyphens.
                  </p>
                </div>
                <TabsContent
                  value="generate"
                  className="mt-0 text-sm text-muted-foreground"
                >
                  Nova will generate an SSH key and return its private key once.
                </TabsContent>
                <TabsContent value="import" className="mt-0 space-y-1.5">
                  <Label htmlFor="keypair-public-key">Public key</Label>
                  <Textarea
                    id="keypair-public-key"
                    className="min-h-36 font-mono text-xs"
                    value={publicKey}
                    onChange={(event) => setPublicKey(event.target.value)}
                    placeholder="ssh-ed25519 AAAA…"
                    disabled={isPending}
                  />
                </TabsContent>
              </div>
            </Tabs>
          )}

          {error ? <MutationAlert>{error}</MutationAlert> : null}

          <DialogFooter>
            <Button
              ref={doneRef}
              type="button"
              variant="outline"
              disabled={isPending}
              onClick={close}
            >
              {generation ? "Done" : "Cancel"}
            </Button>
            {!generation ? (
              <Button
                type="button"
                disabled={
                  !name.trim() ||
                  (mode === "import" && !publicKey.trim()) ||
                  isPending
                }
                onClick={submit}
                loading={isPending}
              >
                {isPending
                  ? mode === "generate"
                    ? "Generating"
                    : "Importing"
                  : mode === "generate"
                    ? "Generate key pair"
                    : "Import key pair"}
              </Button>
            ) : null}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
