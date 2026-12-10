import { Link } from "@tanstack/react-router";
import { AdminPage } from "../features/settings/AdminLayout.tsx";
import { useDocumentTitle } from "./title.ts";

/** An address no route matches, or a route that found nothing at it; rendered inside the shell. */
export function NotFound() {
  useDocumentTitle("Page not found");
  return (
    <AdminPage title="Page not found">
      <p>
        There is no page at this address. Open <Link to="/">Home</Link> or pick an area in the
        sidebar.
      </p>
    </AdminPage>
  );
}
