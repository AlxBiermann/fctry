import { createFileRoute } from "@tanstack/react-router";
import { AreaPage, validateAreaSearch } from "../lib/AreaPage.tsx";
import { titleHead } from "../lib/title.ts";

export const Route = createFileRoute("/build")({
  validateSearch: validateAreaSearch,
  head: titleHead("Build"),
  component: Board,
});

function Board() {
  const { project, process } = Route.useSearch();
  return <AreaPage area="build" project={project} process={process} />;
}
