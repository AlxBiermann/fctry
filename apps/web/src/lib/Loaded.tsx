import type { UseQueryResult } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { ActionError } from "../features/settings/AdminLayout.tsx";
import { errorText } from "./rpc.ts";

export interface LoadedProps<T> {
  query: UseQueryResult<T>;
  children: (data: T) => ReactNode;
}

/**
 * Renders a query's data; before the first answer a quiet loading line, after a failure the
 * daemon's message.
 */
export function Loaded<T>({ query, children }: LoadedProps<T>) {
  if (query.data !== undefined) return children(query.data);
  if (query.isError) return <ActionError message={errorText(query.error)} />;
  return (
    <p className="t-meta" role="status">
      Loading.
    </p>
  );
}
