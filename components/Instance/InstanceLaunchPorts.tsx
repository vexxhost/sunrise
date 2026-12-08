"use client";

import { useState } from "react";
import { RefreshCw, Search } from "lucide-react";
import { MutationAlert } from "@/components/mutations/MutationAlert";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@/components/ui/input-group";
import { MAX_NOVA_LAUNCH_NETWORKS } from "@/lib/openstack/nova-launch";
import type { Port } from "@/types/openstack";

type InstanceLaunchPortsProps = {
  availablePorts: Port[];
  unavailableIds: string[];
  networkNames: Map<string, string>;
  selectedIds: string[];
  disabled: boolean;
  loading: boolean;
  refreshing: boolean;
  error: boolean;
  onRefresh: () => void;
  onToggle: (id: string) => void;
};

export function InstanceLaunchPorts({
  availablePorts,
  unavailableIds,
  networkNames,
  selectedIds,
  disabled,
  loading,
  refreshing,
  error,
  onRefresh,
  onToggle,
}: InstanceLaunchPortsProps) {
  const [search, setSearch] = useState("");
  const query = search.trim().toLowerCase();
  const ports = availablePorts.filter(
    (port) =>
      !query ||
      [
        port.name,
        port.id,
        networkNames.get(port.network_id),
        port.network_id,
        ...port.fixed_ips.map(({ ip_address }) => ip_address),
      ].some((value) => value?.toLowerCase().includes(query)),
  );

  return (
    <fieldset className="min-w-0 space-y-2">
      <legend className="text-sm font-medium">Available ports</legend>
      <div className="flex items-center gap-2">
        <InputGroup className="min-w-0">
          <InputGroupAddon>
            <Search />
          </InputGroupAddon>
          <InputGroupInput
            aria-label="Search ports"
            placeholder="Search ports"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            disabled={disabled}
          />
        </InputGroup>
        <Button
          type="button"
          size="icon"
          variant="outline"
          aria-label="Refresh ports"
          title="Refresh ports"
          disabled={disabled}
          loading={refreshing}
          onClick={onRefresh}
        >
          <RefreshCw />
        </Button>
      </div>
      {error ? (
        <MutationAlert>Unable to load project ports.</MutationAlert>
      ) : loading ? (
        <p role="status" className="text-sm text-muted-foreground">
          Loading ports...
        </p>
      ) : (
        <div className="max-h-64 space-y-1 overflow-y-auto rounded-md border p-2">
          {ports.length ? (
            ports.map((port) => {
              const checked = selectedIds.includes(port.id);
              const label = `${port.name || "Unnamed port"} (${port.id.slice(0, 8)})`;
              const network =
                networkNames.get(port.network_id) || port.network_id;
              const addresses = port.fixed_ips
                .map(({ ip_address }) => ip_address)
                .join(", ");

              return (
                <label
                  key={port.id}
                  className="flex min-w-0 cursor-pointer items-start gap-2 rounded p-2 text-sm hover:bg-muted"
                >
                  <Checkbox
                    aria-label={label}
                    className="mt-0.5"
                    checked={checked}
                    disabled={
                      disabled ||
                      refreshing ||
                      (!checked &&
                        selectedIds.length >= MAX_NOVA_LAUNCH_NETWORKS)
                    }
                    onCheckedChange={() => onToggle(port.id)}
                  />
                  <span className="min-w-0">
                    <span className="block [overflow-wrap:anywhere]">
                      {label}
                    </span>
                    <span className="text-xs text-muted-foreground [overflow-wrap:anywhere]">
                      {network} · {addresses || "No fixed IP"}
                    </span>
                  </span>
                </label>
              );
            })
          ) : (
            <p className="px-2 py-1 text-sm text-muted-foreground">
              {query
                ? "No ports match your search."
                : "No unbound project ports are available."}
            </p>
          )}
        </div>
      )}
      {!loading && !error && unavailableIds.length > 0 ? (
        <div className="space-y-2 rounded-md border p-3 text-sm">
          <p className="font-medium">Unavailable selections</p>
          {unavailableIds.map((id) => (
            <label
              key={id}
              className="flex min-w-0 cursor-pointer items-start gap-2"
            >
              <Checkbox
                checked
                disabled={disabled}
                onCheckedChange={() => onToggle(id)}
              />
              <span className="min-w-0 [overflow-wrap:anywhere]">{id}</span>
            </label>
          ))}
        </div>
      ) : null}
      {selectedIds.length ? (
        <p className="text-xs text-muted-foreground">
          {selectedIds.length} selected
        </p>
      ) : null}
    </fieldset>
  );
}
