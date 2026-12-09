"use client";

import { useTransition } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Building2 } from "lucide-react";

import { Button } from "@/components/ui/button";
import {
  GLANCE_IMAGE_OWNERSHIP_PARAM,
  GLANCE_IMAGE_OWNERSHIP_PROJECT,
} from "@/lib/openstack/glance-image-catalog";

export function ImageOwnershipFilter({ active }: { active: boolean }) {
  const pathname = usePathname();
  const router = useRouter();
  const searchParams = useSearchParams();
  const [pending, startTransition] = useTransition();

  function toggle() {
    const params = new URLSearchParams(searchParams.toString());
    params.delete("create");
    if (active) params.delete(GLANCE_IMAGE_OWNERSHIP_PARAM);
    else params.set(GLANCE_IMAGE_OWNERSHIP_PARAM, GLANCE_IMAGE_OWNERSHIP_PROJECT);
    const query = params.toString();
    startTransition(() => {
      router.replace(query ? `${pathname}?${query}` : pathname, { scroll: false });
    });
  }

  return (
    <Button
      type="button"
      size="lg"
      variant={active ? "default" : "outline"}
      aria-pressed={active}
      loading={pending}
      onClick={toggle}
    >
      <Building2 /> Owned by this project
    </Button>
  );
}
