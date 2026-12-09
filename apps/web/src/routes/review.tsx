import { createFileRoute } from "@tanstack/react-router";
import { AreaPage, validateAreaSearch } from "../lib/AreaPage.tsx";

export const Route = createFileRoute("/review")({
  validateSearch: validateAreaSearch,
  component: Board,
});

function Board() {
  const { project, process } = Route.useSearch();
  return <AreaPage area="review" project={project} process={process} />;
}
