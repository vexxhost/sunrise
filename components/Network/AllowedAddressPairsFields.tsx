"use client";

import { Plus, Trash2 } from "lucide-react";

import { MutationAlert } from "@/components/mutations/MutationAlert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  getAllowedAddressPairMulticastErrors,
  isEntireIpv4AddressSpace,
} from "@/lib/openstack/neutron-allowed-address-pairs";
import { usePortFieldRows } from "./usePortFieldRows";

export interface AllowedAddressPairInput {
  ipAddress: string;
  macAddress: string;
}

interface AllowedAddressPairsFieldsProps {
  disabled: boolean;
  idPrefix: string;
  onValueChange: (value: AllowedAddressPairInput[]) => void;
  portSecurityEnabled: boolean;
  rejectMulticast: boolean;
  value: AllowedAddressPairInput[];
}

export function AllowedAddressPairsFields({
  disabled,
  idPrefix,
  onValueChange,
  portSecurityEnabled,
  rejectMulticast,
  value,
}: AllowedAddressPairsFieldsProps) {
  const { sectionRef, addButtonRef, addRow, removeRow } = usePortFieldRows(
    value,
    onValueChange,
  );
  const headingId = `${idPrefix}-allowed-address-pairs`;
  const fieldsDisabled = disabled || !portSecurityEnabled;
  const updatePair = (
    index: number,
    field: keyof AllowedAddressPairInput,
    nextValue: string,
  ) => {
    onValueChange(
      value.map((pair, pairIndex) =>
        pairIndex === index ? { ...pair, [field]: nextValue } : pair,
      ),
    );
  };
  const hasAnyIpv4Pair = value.some((pair) =>
    isEntireIpv4AddressSpace(pair.ipAddress),
  );

  return (
    <section
      ref={sectionRef}
      aria-labelledby={headingId}
      className="@container/address-pairs min-w-0 space-y-3 sm:col-span-2"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h3 id={headingId} className="text-sm font-medium">
            Allowed address pairs
          </h3>
          <p className="mt-0.5 text-xs text-muted-foreground">
            Additional IP or CIDR and MAC combinations that may send traffic
            through this port. An empty MAC uses the port MAC. Cloud policy may
            require the values to match another port you own on this network.
            {rejectMulticast
              ? " This cloud rejects multicast IP and MAC addresses, plus CIDRs that overlap multicast ranges."
              : ""}
          </p>
        </div>
        <Button
          ref={addButtonRef}
          className="scroll-my-3"
          type="button"
          size="sm"
          variant="outline"
          disabled={fieldsDisabled}
          onClick={() => addRow({ ipAddress: "", macAddress: "" })}
        >
          <Plus className="size-4" />
          Add pair
        </Button>
      </div>

      {!portSecurityEnabled ? (
        <p className="text-xs text-muted-foreground">
          Enable port security to configure allowed address pairs.
        </p>
      ) : null}

      {value.length ? (
        <div className="space-y-2">
          {value.map((pair, index) => {
            const errors = rejectMulticast
              ? getAllowedAddressPairMulticastErrors(pair)
              : {};
            const ipErrorId = `${idPrefix}-pair-ip-${index}-error`;
            const macErrorId = `${idPrefix}-pair-mac-${index}-error`;
            return (
              <fieldset
                key={`${idPrefix}-pair-${index}`}
                aria-label={`Address pair ${index + 1}`}
                className="grid min-w-0 items-start gap-2 border-b pb-3 last:border-b-0 last:pb-0 @min-[33rem]/address-pairs:grid-cols-[minmax(0,1.8fr)_minmax(0,1fr)_auto] @min-[33rem]/address-pairs:gap-x-3"
              >
                <div className="min-w-0 space-y-1.5">
                  <Label
                    className="leading-5"
                    htmlFor={`${idPrefix}-pair-ip-${index}`}
                  >
                    IP address or CIDR
                  </Label>
                  <Input
                    className="scroll-my-3"
                    data-port-row-focus=""
                    id={`${idPrefix}-pair-ip-${index}`}
                    required
                    placeholder="192.0.2.10 or 192.0.2.0/24"
                    value={pair.ipAddress}
                    disabled={fieldsDisabled}
                    aria-invalid={Boolean(errors.ipAddress)}
                    aria-describedby={errors.ipAddress ? ipErrorId : undefined}
                    onChange={(event) =>
                      updatePair(index, "ipAddress", event.target.value)
                    }
                  />
                  {errors.ipAddress ? (
                    <p
                      id={ipErrorId}
                      className="text-xs text-destructive"
                      role="alert"
                    >
                      {errors.ipAddress}
                    </p>
                  ) : null}
                </div>
                <div className="min-w-0 space-y-1.5">
                  <Label
                    className="leading-5"
                    htmlFor={`${idPrefix}-pair-mac-${index}`}
                  >
                    MAC address (optional)
                  </Label>
                  <Input
                    id={`${idPrefix}-pair-mac-${index}`}
                    placeholder="fa:16:3e:00:00:01"
                    value={pair.macAddress}
                    disabled={fieldsDisabled}
                    aria-invalid={Boolean(errors.macAddress)}
                    aria-describedby={
                      errors.macAddress ? macErrorId : undefined
                    }
                    onChange={(event) =>
                      updatePair(index, "macAddress", event.target.value)
                    }
                  />
                  {errors.macAddress ? (
                    <p
                      id={macErrorId}
                      className="text-xs text-destructive"
                      role="alert"
                    >
                      {errors.macAddress}
                    </p>
                  ) : null}
                </div>
                <Button
                  type="button"
                  size="icon"
                  variant="ghost"
                  className="justify-self-end @min-[33rem]/address-pairs:mt-6.5"
                  aria-label={`Remove allowed address pair ${index + 1}`}
                  disabled={fieldsDisabled}
                  onClick={() => removeRow(index)}
                  tone="danger"
                >
                  <Trash2 className="size-4" />
                </Button>
              </fieldset>
            );
          })}
        </div>
      ) : null}

      {hasAnyIpv4Pair ? (
        <MutationAlert title="Broad address pair" variant="warning">
          An IPv4 /0 pair can bypass source-address restrictions from remote
          security group rules. Use it only when that behavior is intentional.
        </MutationAlert>
      ) : null}
    </section>
  );
}
