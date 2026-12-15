"use client";

import type { ReactNode } from "react";
import {
  operatorAdvisoryGroupById,
  type OperatorAdvisoryId,
} from "@/lib/operator-advisory-policy";
import { useOperatorAdvisoryGroup } from "./CloudContext";

export function OperatorAdvisory({
  id,
  regionId,
  children,
}: {
  id: OperatorAdvisoryId;
  regionId: string;
  children: ReactNode;
}) {
  const group = operatorAdvisoryGroupById[id];
  if (!useOperatorAdvisoryGroup(group, regionId)) return null;

  return (
    <div data-operator-advisory={id} data-operator-advisory-group={group}>
      {children}
    </div>
  );
}
