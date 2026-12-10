import { createFileRoute } from "@tanstack/react-router";
import { AreaPage, validateAreaSearch } from "../lib/AreaPage.tsx";
import { titleHead } from "../lib/title.ts";

export const Route = createFileRoute("/review")({
  validateSearch: validateAreaSearch,
  head: titleHead("Review"),
  component: Board,
});

function Board() {
  const { project, process } = Route.useSearch();
  return <AreaPage area="review" project={project} process={process} />;
}
