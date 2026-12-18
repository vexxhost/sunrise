"use client";

import { useSearchParams } from "next/navigation";
import { createContext, useContext, useState, type Dispatch, type ReactNode, type SetStateAction } from "react";
import { useCloudContext } from "@/components/cloud/CloudContext";
import { messagePaginationScope } from "./message-pagination-scope";

type MessagePages = {
  history: string[];
  setHistory: Dispatch<SetStateAction<string[]>>;
};

const MessagePagesContext = createContext<MessagePages | null>(null);

function MessagePageState({ children }: { children: ReactNode }) {
  const [history, setHistory] = useState<string[]>([]);
  return (
    <MessagePagesContext.Provider value={{ history, setHistory }}>
      {children}
    </MessagePagesContext.Provider>
  );
}

export function CinderMessagePagination({ children }: { children: ReactNode }) {
  const { project, region } = useCloudContext();
  const params = useSearchParams();
  // Details keep the list filters in the URL but change the selected message ID.
  const scope = messagePaginationScope(region.id, project.id, params);
  return <MessagePageState key={scope}>{children}</MessagePageState>;
}

export function useCinderMessagePages() {
  const pages = useContext(MessagePagesContext);
  if (!pages) throw new Error("Missing Cinder message pagination provider");
  return pages;
}
