import { Suspense, type ReactNode } from "react";
import { CinderMessagePagination } from "./CinderMessagePagination";

export default function CinderMessagesLayout({ children }: { children: ReactNode }) {
  return (
    <Suspense>
      <CinderMessagePagination>{children}</CinderMessagePagination>
    </Suspense>
  );
}
