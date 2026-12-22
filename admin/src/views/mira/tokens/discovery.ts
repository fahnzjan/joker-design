import type { DiscoveredModel, MiraModel, ModelPreset } from "@/api/mira/index.ts";

export interface DiscoveryDraft {
  before?: MiraModel;
  generated: string;
  suggestions: ModelPreset[];
  confirmed?: boolean;
}

export function untouched(draft: DiscoveryDraft | undefined, model: MiraModel) {
  return draft && draft.generated === JSON.stringify(model);
}

// Keep suggestions outside the strict save payload. A deliberately empty
// profile and an explicit "off" both count as manual configuration.
export function mergeDiscovery(
  choices: MiraModel[],
  selected: string[],
  incoming: DiscoveredModel[],
  previous: Map<string, DiscoveryDraft>,
  creating: boolean,
) {
  const returned = new Set(incoming.map((m) => m.id));
  const removed = new Map(
    [...previous].filter(([id, draft]) => !returned.has(id) && !draft.confirmed),
  );
  const clean = discardDiscovery(choices, selected, removed);
  const models = new Map(clean.choices.map((m) => [m.id, m]));
  const ids = new Set(clean.selected);
  const drafts = new Map([...previous].filter(([id]) => !removed.has(id)));
  for (const { suggestions = [], ...model } of incoming) {
    const current = models.get(model.id);
    const prior = previous.get(model.id);
    if (
      prior?.confirmed ||
      (current && !untouched(prior, current) && (prior || current.profile || current.video_route))
    )
      continue;
    const before = prior ? prior.before : current;
    // Never expand the endpoint permissions of an existing model.
    const allowed = before?.supported_endpoint_types;
    if (
      allowed?.length &&
      (!model.supported_endpoint_types?.length ||
        model.supported_endpoint_types.some((route) => !allowed.includes(route)))
    )
      continue;
    const compatible = suggestions.filter(
      (p) =>
        p.model.id === model.id &&
        (!allowed?.length ||
          p.model.supported_endpoint_types?.every((route) => allowed.includes(route))),
    );
    const ready = !!(model.profile?.rules.length || model.video_route);
    if (creating && ready && !current && !compatible.length) ids.add(model.id);
    models.set(model.id, model);
    drafts.set(model.id, { before, generated: JSON.stringify(model), suggestions: compatible });
  }
  return { choices: [...models.values()], selected: [...ids], drafts };
}

export function discardDiscovery(
  choices: MiraModel[],
  selected: string[],
  drafts: Map<string, DiscoveryDraft>,
) {
  const keep = choices.flatMap((model) => {
    const draft = drafts.get(model.id);
    if (!draft || !untouched(draft, model)) return [model];
    return draft.before ? [draft.before] : [];
  });
  const ids = new Set(keep.map((m) => m.id));
  return { choices: keep, selected: selected.filter((id) => ids.has(id)) };
}
