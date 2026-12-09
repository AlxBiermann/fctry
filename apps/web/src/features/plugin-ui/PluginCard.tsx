import type { CardTemplate } from "@fctry/core";
import { useQuery } from "@tanstack/react-query";
import { rpcQuery } from "../../lib/rpc.ts";
import { BUILTIN_CARD_RENDERERS, CardFrame, GenericCard } from "../cards/index.ts";
import type { CardViewProps } from "../cards/index.ts";
import { usePlugins } from "./context.tsx";
import { usePluginFctry } from "./host.ts";
import { PluginElement } from "./PluginElement.tsx";
import { rendersUi, type LoadedPlugin } from "./plugins.ts";

function isTemplate(card: string): card is CardTemplate {
  return Object.hasOwn(BUILTIN_CARD_RENDERERS, card);
}

/**
 * The plugin element for a stage's `card` id on a task of `process`: the card the process's own
 * plugin declares under that id, else, for an id that is not a built-in template (a stage a patch
 * inserted into another plugin's process), the first enabled plugin declaring it.
 */
export function cardElementFor(
  plugins: readonly LoadedPlugin[],
  process: string,
  card: string,
): { plugin: string; tag: string } | null {
  const owner = process.split("/")[0];
  const candidates = plugins.filter(rendersUi);
  const own = candidates.find((plugin) => plugin.id === owner && plugin.manifest.cards?.[card]);
  const found =
    own ??
    (isTemplate(card) ? undefined : candidates.find((plugin) => plugin.manifest.cards?.[card]));
  const tag = found?.manifest.cards?.[card];
  return found === undefined || tag === undefined ? null : { plugin: found.id, tag };
}

/**
 * The card renderer registered for every card id a plugin declares. It renders the shared card
 * frame with the plugin's element inside, given the task's `task.get` result; without a matching
 * element it renders the built-in template of that id or the generic card.
 */
export function PluginCard(props: CardViewProps) {
  const { plugins } = usePlugins();
  const element = cardElementFor(plugins, props.card.process, props.card.card);
  if (element === null) {
    const Template = isTemplate(props.card.card)
      ? BUILTIN_CARD_RENDERERS[props.card.card]
      : GenericCard;
    return <Template {...props} />;
  }
  return <PluginCardBody {...props} plugin={element.plugin} tag={element.tag} />;
}

function PluginCardBody({
  plugin,
  tag,
  ...frame
}: CardViewProps & { plugin: string; tag: string }) {
  const task = useQuery(rpcQuery("task.get", { id: frame.card.id }));
  const fctry = usePluginFctry();
  return (
    <CardFrame {...frame}>
      <PluginElement
        plugin={plugin}
        tag={tag}
        fctry={fctry}
        {...(task.data === undefined ? {} : { task: task.data })}
      />
    </CardFrame>
  );
}
