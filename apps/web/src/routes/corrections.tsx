import { createFileRoute } from "@tanstack/react-router";
import { useQuery } from "@tanstack/react-query";
import { AppLink } from "../features/cards/index.ts";
import { ImprovePage } from "../features/improve/ImprovePage.tsx";
import { useAction } from "../lib/action.ts";
import { Loaded } from "../lib/Loaded.tsx";
import { rpc, rpcQuery } from "../lib/rpc.ts";
import { titleHead } from "../lib/title.ts";

export const Route = createFileRoute("/corrections")({
  head: titleHead("Corrections"),
  component: CorrectionsRoute,
});

function CorrectionsRoute() {
  const { project } = Route.useSearch();
  const scope = project === undefined ? {} : { project };
  const report = useQuery(rpcQuery("correction.report", scope));
  const unclassified = useQuery(rpcQuery("correction.list", { ...scope, class: "unclassified" }));
  const errors = useQuery(rpcQuery("error.list", scope));
  const action = useAction([
    ["correction.report"],
    ["correction.list"],
    ["error.list"],
    ["dashboard.get"],
  ]);
  return (
    <Loaded query={report}>
      {(data) => (
        <ImprovePage
          report={data}
          unclassified={(unclassified.data ?? []).toSorted((a, b) => b.date.localeCompare(a.date))}
          errors={errors.data ?? []}
          onClassify={(id, cls) =>
            action.runAsync(() => rpc("correction.classify", { id, class: cls }))
          }
          onResolveError={(id) => action.runAsync(() => rpc("error.resolve", { id }))}
          renderLink={(href, children) => <AppLink href={href}>{children}</AppLink>}
        />
      )}
    </Loaded>
  );
}
