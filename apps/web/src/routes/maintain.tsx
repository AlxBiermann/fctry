import { createFileRoute } from "@tanstack/react-router";
import { AreaPage, validateAreaSearch } from "../lib/AreaPage.tsx";
import { titleHead } from "../lib/title.ts";

export const Route = createFileRoute("/maintain")({
  validateSearch: validateAreaSearch,
  head: titleHead("Maintain"),
  component: Board,
});

function Board() {
  const { project, process } = Route.useSearch();
  return <AreaPage area="maintain" project={project} process={process} />;
}
