import { createFileRoute } from "@tanstack/react-router";
import { AreaPage, validateAreaSearch } from "../lib/AreaPage.tsx";
import { titleHead } from "../lib/title.ts";

export const Route = createFileRoute("/refine")({
  validateSearch: validateAreaSearch,
  head: titleHead("Refine"),
  component: Board,
});

function Board() {
  const { project, process } = Route.useSearch();
  return <AreaPage area="refine" project={project} process={process} />;
}
