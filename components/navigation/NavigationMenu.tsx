import Link from "next/link";
import { SunriseBrand } from "@/components/Brand/SunriseBrand";
import { MessageCenter } from "@/components/operations/MessageCenter";
import { ServicesMenu } from "./ServicesMenu";
import { GlobalCommandPalette } from "./GlobalCommandPalette";
import { CloudContextControls } from "./CloudContextControls";
import { UserMenu } from "./UserMenu";
import { ThemeToggle } from "./ThemeToggle";
import { HeaderLayout } from "./HeaderLayout";

export function NavigationMenu() {
  return (
    <HeaderLayout
      leading={(
        <>
          <Link
            href="/"
            aria-label="Sunrise overview"
            className="flex items-center transition-opacity hover:opacity-80 max-[383px]:hidden"
          >
            <SunriseBrand compact />
          </Link>

          <div className="hidden h-6 w-px bg-border sm:block" />

          <ServicesMenu />
        </>
      )}
      search={<GlobalCommandPalette />}
      controls={(
        <>
          <CloudContextControls />
          <ThemeToggle />
          <MessageCenter />
          <UserMenu />
        </>
      )}
    />
  );
}
