import { TableCell, TableRow } from "@/components/ui/table";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";

export type TableEmptyDetails = {
  description?: string;
  role?: "status" | "alert";
};

interface TableEmptyProps extends TableEmptyDetails {
  columns: number;
  message?: string;
  icon: React.ComponentType<{ className?: string }>;
}

export function TableEmpty({
  columns,
  message = "No results.",
  description,
  role,
  icon: Icon,
}: TableEmptyProps) {
  return (
    <TableRow className="hover:bg-transparent">
      <TableCell colSpan={columns} className="h-64 p-0 whitespace-normal">
        <Empty
          role={role}
          className="sticky left-0 w-full max-w-[100cqw] border-0 px-3 py-0"
        >
          <EmptyHeader>
            <EmptyMedia variant="icon" aria-hidden="true">
              <Icon />
            </EmptyMedia>
            <EmptyTitle>{message}</EmptyTitle>
            {description && <EmptyDescription>{description}</EmptyDescription>}
          </EmptyHeader>
        </Empty>
      </TableCell>
    </TableRow>
  );
}
