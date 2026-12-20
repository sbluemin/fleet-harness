import modelsData from "../models.json" with { type: "json" };
import { z } from "zod";

import { canonicalModelId } from "@fleet-console/protocol/features/models/shared/models";
import { CATALOG_MODEL_SUCCESSORS, meetsRoleThreshold, recommendedRole, type ModelSpeed } from "@fleet-console/protocol/features/models/runtime/src/model-family";
import type { QuotaScope } from "./quota/types.js";
import { isQuotaScope, modelQuotaScope } from "./quota/windows.js";

export const CATALOG_PROVIDERS = ["codex", "antigravity", "anthropic", "claude"] as const;
export type CatalogProvider = typeof CATALOG_PROVIDERS[number];

/**
 * The one native provider. `models.json` marks it `native: true`: the installed
 * Claude Code serves it under family aliases, and
 * its versions and effort ladders arrive at runtime through
 * {@link applyClaudeNativeModels}. Every other provider is a registry provider
 * whose entries are served as declared.
 */
const NATIVE_PROVIDER = "claude" satisfies CatalogProvider;
/**
 * The one derived provider. It serves the native families' models over an API key instead of the subscription,
 * so `models.json` declares no entries for it: each is built from the native family it names, and its name,
 * description, metrics, effort ladder and version are the Claude row's own — one source, never two copies.
 */
const DERIVED_PROVIDER = "anthropic" satisfies CatalogProvider;
type RegistryProvider = Exclude<CatalogProvider, typeof NATIVE_PROVIDER | typeof DERIVED_PROVIDER>;
const REGISTRY_PROVIDERS = CATALOG_PROVIDERS.filter(
  (provider): provider is RegistryProvider => provider !== NATIVE_PROVIDER && provider !== DERIVED_PROVIDER,
);
/**
 * Agent runtimes a catalog model can run on — the Canonical contract's `RuntimeId` values. A provider that
 * declares `runtime` in `models.json` is run by that installed agent CLI directly; every other model runs on
 * the Claude Agent SDK with either CLI login or an API key.
 */
export const CATALOG_MODEL_RUNTIMES = ["claude", "codex", "antigravity"] as const;
export type CatalogModelRuntime = typeof CATALOG_MODEL_RUNTIMES[number];
/** Runtimes a provider can declare: every runtime but the default one. */
type DeclaredProviderRuntime = Exclude<CatalogModelRuntime, "claude">;

/** Providers whose models.json entries are their own (everything but the derived one). */
const DECLARING_PROVIDERS: readonly (RegistryProvider | typeof NATIVE_PROVIDER)[] = [...REGISTRY_PROVIDERS, NATIVE_PROVIDER];

export const CATALOG_REASONING_EFFORTS = [
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
  "persistent",
] as const;
export type ModelReasoningEffort = typeof CATALOG_REASONING_EFFORTS[number];

/**
 * Scoped model id → the reasoning rungs exposed as delegation identities.
 * An absent entry means that model's whole ladder.
 */
export type EffortExposure = Readonly<Record<string, readonly ModelReasoningEffort[]>>;

const CatalogModelEffortSchema = z.discriminatedUnion("supported", [
  z.object({
    supported: z.literal(true),
    levels: z.array(z.enum(CATALOG_REASONING_EFFORTS)).min(1),
    /**
     * The level the runtime starts a session on. Runtime providers only, where it is required: a runtime can
     * carry the previous model's level across a model switch, so the caller states this one instead of omitting it.
     */
    default: z.enum(CATALOG_REASONING_EFFORTS).optional(),
  }).strict(),
  z.object({
    supported: z.literal(false),
  }).strict(),
]);

export type ModelQuotaScope = QuotaScope;

const EffortMetricSchema = z.partialRecord(z.enum(CATALOG_REASONING_EFFORTS), z.number().nonnegative());

/** Published values per reasoning effort. Missing measurements stay unknown. */
const CatalogModelIntelligenceSchema = z.object({
  source: z.url(),
  /** When this entry's scores were read, if not on the registry-wide `intelligenceIndex.observedAt`. */
  observedAt: z.iso.date().optional(),
  metricsObservedAt: z.iso.date().optional(),
  scores: EffortMetricSchema,
  costPerTaskUsd: EffortMetricSchema.optional(),
  timePerTaskMinutes: EffortMetricSchema.optional(),
}).strict();

const CatalogModelEntrySchema = z.object({
  modelId: z.string().min(1),
  name: z.string().min(1),
  description: z.string().min(1).optional(),
  providerModelId: z.string().min(1).optional(),
  fastSupported: z.boolean().optional(),
  /** Whether this model also offers the Ultrafast service tier. Codex only. */
  ultrafastSupported: z.boolean().optional(),
  quotaScope: z.string().refine(isQuotaScope, { message: "invalid quotaScope" }).optional(),
  aliases: z.array(z.string().min(1)).optional(),
  contextWindow: z.number().int().positive().optional(),
  effort: CatalogModelEffortSchema.optional(),
  intelligence: CatalogModelIntelligenceSchema.optional(),
}).strict();

const CatalogProviderSchema = z.object({
  name: z.string().min(1),
  /** Claude Code resolves family aliases at runtime. */
  native: z.literal(true).optional(),
  /** CLI that owns the model and effort vocabulary. */
  runtime: z.enum(CATALOG_MODEL_RUNTIMES).exclude(["claude"]).optional(),
  defaultModel: z.string().min(1),
  source: z.string().min(1),
  models: z.array(CatalogModelEntrySchema).min(1),
}).strict();

/** A provider that serves a subset of the native families under its own credential; it declares no models itself. */
const DerivedProviderSchema = z.object({
  name: z.string().min(1),
  derivedFrom: z.literal("claude"),
  /** Native family aliases it serves. Only a family the pricing table knows belongs here. */
  families: z.array(z.string().min(1)).min(1),
  defaultModel: z.string().min(1),
  source: z.string().min(1),
}).strict();

/** Minimum intelligence score at which a model × effort is recommended for each role. */
const CatalogRoleThresholdsSchema = z.object({
  lead: z.number().nonnegative(),
  overseer: z.number().nonnegative(),
  admiral: z.number().nonnegative(),
}).strict();

const CatalogModelsRegistrySchema = z.object({
  version: z.number().int().positive(),
  updatedAt: z.iso.datetime(),
  intelligenceIndex: z.object({
    name: z.string().min(1),
    observedAt: z.iso.date(),
    metricsSource: z.url().optional(),
    metricsObservedAt: z.iso.date().optional(),
    note: z.string().min(1),
  }).strict(),
  roleThresholds: CatalogRoleThresholdsSchema,
  providers: z.object({
    codex: CatalogProviderSchema,
    antigravity: CatalogProviderSchema,
    anthropic: DerivedProviderSchema,
    claude: CatalogProviderSchema,
  }).strict(),
}).strict();

export type CatalogModelsRegistry = z.infer<typeof CatalogModelsRegistrySchema>;
type CatalogModelEntry = z.infer<typeof CatalogModelEntrySchema>;

export type CatalogModelEffort =
  | { readonly supported: false }
  | {
      readonly supported: true;
      readonly levels: readonly ModelReasoningEffort[];
      /** Declared start level (runtime providers only). */
      readonly default?: ModelReasoningEffort;
    };

const UNSUPPORTED_CATALOG_MODEL_EFFORT = Object.freeze({ supported: false as const });

export interface CatalogModel {
  /** Stable provider-scoped model id. */
  readonly id: string;
  /** Provider-prefixed label shown by Fleet. */
  readonly displayName: string;
  readonly provider: CatalogProvider;
  /** Model id sent to the selected upstream provider. */
  readonly upstreamId?: string;
  readonly serviceTier?: "priority" | "ultrafast";
  /** Whether this model offers an optional priority service tier. */
  readonly fastSupported?: boolean;
  /** Whether this model also offers the Ultrafast service tier (catalog flag; Codex only). */
  readonly ultrafastSupported?: boolean;
  /** Selected service tier; never a separate model identity. */
  readonly fast?: boolean;
  /**
   * Optional declared sub-pool: the allowance pool this catalog entry spends
   * (e.g. `pool:shared`). Its own `model:` limit is derived from
   * the entry either way — see {@link resolveModelQuotaScopes}.
   */
  readonly quotaScope?: ModelQuotaScope;
  readonly description?: string;
  /** Authoritative input context window reported by the provider/reference catalog. */
  readonly contextWindow?: number;
  /** Model-specific reasoning ladder. Missing registry metadata is treated as unsupported. */
  readonly effort: CatalogModelEffort;
  /** Additional accepted input spellings, not separate picker entries. */
  readonly aliases?: readonly string[];
  /**
   * Claude only: the Claude Code alias this entry launches as. The CLI resolves
   * it to its own latest version, so the launch path never pins a version.
   */
  readonly claudeAlias?: string;
}

/**
 * Claude Code's model aliases come from the registry's native provider. Each
 * alias stands for its family's latest version, which only the installed CLI
 * knows; the version, wire id, and effort ladder arrive through
 * {@link applyClaudeNativeModels}, and the registry's effort levels are the
 * ladder assumed until then.
 *
 * Every current family runs natively on a 1M window, so each family is exactly
 * one catalog entry: `claude--<alias>-1m`, launched as `<alias>[1m]`. The bare
 * alias and the retired 200k scoped id (`claude--<alias>`) are accepted request
 * spellings of that same entry, never entries of their own.
 */
const CLAUDE_ONE_MILLION_SUFFIX = /\[1m\]$/i;
const CLAUDE_ONE_MILLION_ID_SUFFIX = "-1m";
const CLAUDE_ONE_MILLION_MARKER = "[1m]";

/** The single catalog id of a Claude family (`claude--sonnet-1m`). */
function claudeFamilyModelId(alias: string): string {
  return scopedModelId("claude", `${alias}${CLAUDE_ONE_MILLION_ID_SUFFIX}`);
}

/** Request spellings that reach a family's single entry: the 1M alias, the bare alias, the retired 200k scoped id. */
function claudeFamilyAliases(alias: string): readonly string[] {
  return [`${alias}${CLAUDE_ONE_MILLION_MARKER}`, alias, scopedModelId("claude", alias)];
}

/**
 * The single catalog id of an Anthropic API-key model (`anthropic--sonnet-1m`). It follows the Claude family's
 * id (`claude--sonnet-1m`) with another provider scope, so it names the family, not a version: a version change
 * the Claude Code sync reports moves the wire id and the label, never this id, and every stored selection,
 * client subtitle and score keyed by family keeps matching.
 */
function anthropicFamilyModelId(alias: string): string {
  return scopedModelId(DERIVED_PROVIDER, `${alias}${CLAUDE_ONE_MILLION_ID_SUFFIX}`);
}

/** Request spellings of that entry: the bare scoped id. The bare alias belongs to the subscription entry. */
function anthropicFamilyAliases(alias: string): readonly string[] {
  return [scopedModelId(DERIVED_PROVIDER, alias)];
}

export function parseCatalogModelsRegistry(value: unknown): CatalogModelsRegistry {
  const parsed = CatalogModelsRegistrySchema.parse(value);
  validateRegistry(parsed);
  return parsed;
}

const registry = parseCatalogModelsRegistry(modelsData);
const nativeProvider = registry.providers[NATIVE_PROVIDER];
const nativeFamilies = nativeProvider.models;
const derivedProvider = registry.providers[DERIVED_PROVIDER];
/** The native families the derived provider serves, in the native order. */
const derivedFamilies = nativeFamilies.filter((family) => derivedProvider.families.includes(family.modelId));

export const CATALOG_MODELS_UPDATED_AT = registry.updatedAt;

/** Human-readable provider names as declared by the model registry. */
export const CATALOG_PROVIDER_NAMES: Readonly<Record<CatalogProvider, string>> = Object.freeze({
  ...Object.fromEntries(
    REGISTRY_PROVIDERS.map((provider) => [provider, registry.providers[provider].name]),
  ) as Record<RegistryProvider, string>,
  claude: nativeProvider.name,
  anthropic: derivedProvider.name,
});

/** Registry providers that declare their own agent runtime, and which runtime each declares. */
const PROVIDER_RUNTIMES: ReadonlyMap<CatalogProvider, DeclaredProviderRuntime> = new Map(
  REGISTRY_PROVIDERS.flatMap((provider) => {
    const runtime = registry.providers[provider].runtime;
    return runtime === undefined ? [] : [[provider, runtime] as const];
  }),
);

/**
 * The agent runtime that runs a catalog model: the runtime its provider declares,
 * otherwise `claude` — including for an id the catalog does not know, which keeps
 * the Claude path's own handling of unknown and legacy ids.
 */
export function catalogModelRuntime(modelId: string): CatalogModelRuntime {
  const model = findCatalogModel(modelId);
  return (model && PROVIDER_RUNTIMES.get(model.provider)) ?? "claude";
}

/** The coordinate a declared runtime takes for one catalog model. */
export interface RuntimeNativeModel {
  readonly runtime: CatalogModelRuntime;
  /** The runtime's own model value (`agy` `configOptions.model`, e.g. `gemini-4-neon`). */
  readonly model: string;
  /**
   * The runtime's own effort value (`agy` `thought_level`). A level outside the model's ladder is moved onto
   * it, and a missing or unknown one is the catalog's declared default; absent only when the model has no ladder.
   */
  readonly effort?: ModelReasoningEffort;
}

/**
 * The native model and effort a declared runtime is launched with, or `undefined` when the model is not one
 * a declared runtime runs (the Claude path resolves those itself).
 */
export function runtimeNativeModel(modelId: string, effort?: string): RuntimeNativeModel | undefined {
  const model = findCatalogModel(modelId);
  const runtime = model && PROVIDER_RUNTIMES.get(model.provider);
  if (!model || !runtime) return undefined;
  if (!model.effort.supported) return { runtime, model: upstreamModelId(model) };
  const ladder = model.effort.levels;
  const rank = CATALOG_REASONING_EFFORTS.findIndex((level) => level === effort);
  const resolved = rank < 0
    ? model.effort.default
    : CATALOG_REASONING_EFFORTS.slice(0, rank + 1).reverse().find((level) => ladder.includes(level));
  if (!resolved) throw new RangeError(`No supported effort at or below ${effort} for ${model.id}`);
  return {
    runtime,
    model: upstreamModelId(model),
    effort: resolved,
  };
}

/** A role the registry's thresholds can recommend a model × effort for. */
export type CatalogRole = keyof CatalogModelsRegistry["roleThresholds"];

/** Minimum intelligence score per role, as declared by the registry. */
export const CATALOG_ROLE_THRESHOLDS: Readonly<Record<CatalogRole, number>> = Object.freeze({
  ...registry.roleThresholds,
});

/** Registry-wide provenance for scores and task metrics. */
export const CATALOG_INTELLIGENCE_INDEX: Readonly<CatalogModelsRegistry["intelligenceIndex"]> = Object.freeze({
  ...registry.intelligenceIndex,
});

type EffortMetric = Readonly<z.infer<typeof EffortMetricSchema>>;

export interface CatalogModelIntelligence {
  readonly source: string;
  readonly scores: EffortMetric;
  readonly costPerTaskUsd?: EffortMetric;
  readonly timePerTaskMinutes?: EffortMetric;
}

/**
 * The dates the catalog's scores were read, as one display value: a single date when every entry was read on
 * the same day, otherwise `<earliest>–<latest>`. An entry without its own date was read on the registry-wide one.
 */
export const CATALOG_INTELLIGENCE_OBSERVED_SPAN: string = (() => {
  // The derived provider's scores are the native families' own, so they add no date of their own.
  const dates = DECLARING_PROVIDERS.flatMap((provider) => registry.providers[provider].models.flatMap((entry) =>
    entry.intelligence ? [entry.intelligence.observedAt ?? registry.intelligenceIndex.observedAt] : []));
  if (dates.length === 0) return registry.intelligenceIndex.observedAt;
  const sorted = [...dates].sort();
  const earliest = sorted[0]!;
  const latest = sorted.at(-1)!;
  return earliest === latest ? earliest : `${earliest}–${latest}`;
})();

/** Catalog id → intelligence data. Claude families key by their single catalog id. */
const CATALOG_MODEL_INTELLIGENCE: ReadonlyMap<string, CatalogModelIntelligence> = new Map(
  DECLARING_PROVIDERS.flatMap((provider) => registry.providers[provider].models.flatMap((entry) => {
    if (!entry.intelligence) return [];
    const { source, scores, costPerTaskUsd, timePerTaskMinutes } = entry.intelligence;
    const intelligence = Object.freeze({
      source,
      scores: Object.freeze({ ...scores }),
      ...(costPerTaskUsd && { costPerTaskUsd: Object.freeze({ ...costPerTaskUsd }) }),
      ...(timePerTaskMinutes && { timePerTaskMinutes: Object.freeze({ ...timePerTaskMinutes }) }),
    });
    const id = provider === NATIVE_PROVIDER ? claudeFamilyModelId(entry.modelId) : scopedModelId(provider, entry.modelId);
    // The API-key entry of a native family shares the same immutable measurements.
    const derived = provider === NATIVE_PROVIDER && derivedFamilies.some((family) => family.modelId === entry.modelId)
      ? [[anthropicFamilyModelId(entry.modelId), intelligence] as const]
      : [];
    return [[id, intelligence] as const, ...derived];
  })),
);

/** The intelligence data of a catalog model, or undefined when no score is published for it. */
export function catalogModelIntelligence(modelId: string): CatalogModelIntelligence | undefined {
  return CATALOG_MODEL_INTELLIGENCE.get(modelId);
}

/**
 * Check one role independently of other roles, exposure and automatic effort limits.
 */
export function catalogModelQualifiesForRole(
  modelId: string,
  effort: ModelReasoningEffort,
  role: CatalogRole,
): boolean {
  return meetsRoleThreshold(catalogModelIntelligence(modelId)?.scores[effort], CATALOG_ROLE_THRESHOLDS[role]);
}

/**
 * The role with the highest qualifying threshold. Computed, never stored:
 * the registry holds only scores and thresholds.
 */
export function recommendedModelRole(score: number | undefined): CatalogRole | undefined {
  return recommendedRole(score, CATALOG_ROLE_THRESHOLDS);
}

/** The recommended role of a catalog model at one reasoning effort. */
export function recommendedCatalogModelRole(
  modelId: string,
  effort: ModelReasoningEffort,
): CatalogRole | undefined {
  return recommendedModelRole(catalogModelIntelligence(modelId)?.scores[effort]);
}

/** One row of the installed Claude Code's model picker (`supportedModels()`). */
export interface ClaudeNativeModelRow {
  readonly value: string;
  readonly resolvedModel: string | null;
  readonly displayName: string;
  readonly effortLevels: readonly string[];
}

/** What one Claude alias currently resolves to. */
export interface ClaudeNativeResolution {
  readonly alias: string;
  readonly model: string;
  readonly displayName: string;
  readonly effortLevels: readonly ModelReasoningEffort[];
}

const STATIC_CATALOG_MODELS: readonly CatalogModel[] = Object.freeze(
  REGISTRY_PROVIDERS.flatMap((provider) => {
    const definition = registry.providers[provider];
    return definition.models.map((entry) => Object.freeze(toCatalogModel(provider, definition.name, entry)));
  }),
);

let claudeNativeResolutions: ReadonlyMap<string, ClaudeNativeResolution> = new Map();

/**
 * The whole catalog. Claude entries are rebuilt whenever the installed CLI
 * reports a different lineup, so read this binding at call time rather than
 * capturing it.
 */
export let CATALOG_MODELS: readonly CatalogModel[] = buildCatalogModels();

function buildCatalogModels(): readonly CatalogModel[] {
  const familyEntry = (family: CatalogModelEntry, provider: CatalogProvider) => {
    const alias = family.modelId;
    const resolution = claudeNativeResolutions.get(alias);
    const levels = resolution
      ? resolution.effortLevels
      : family.effort?.supported ? family.effort.levels : [];
    const effort: CatalogModelEffort = levels.length > 0
      ? Object.freeze({ supported: true as const, levels: Object.freeze([...levels]) })
      : UNSUPPORTED_CATALOG_MODEL_EFFORT;
    return {
      alias,
      displayName: `${CATALOG_PROVIDER_NAMES[provider]}-${resolution?.displayName ?? family.name}`,
      ...(resolution ? { upstreamId: resolution.model } : {}),
      ...(family.description ? { description: family.description } : {}),
      ...(family.contextWindow ? { contextWindow: family.contextWindow } : {}),
      effort,
    };
  };
  const claude = nativeFamilies.map((family) => {
    const { alias, ...entry } = familyEntry(family, NATIVE_PROVIDER);
    return Object.freeze<CatalogModel>({
      id: claudeFamilyModelId(alias),
      provider: NATIVE_PROVIDER,
      ...entry,
      aliases: Object.freeze([...claudeFamilyAliases(alias)]),
      claudeAlias: alias,
    });
  });
  // The API-key twin of each served family: same label, description, window and ladder as the Claude row, the
  // wire id the sync reports for it. It carries no `claudeAlias` — that would bind it to the subscription's
  // quota scope and auto-compact names, and it is never launched as a bare alias.
  const anthropic = derivedFamilies.map((family) => {
    const { alias, ...entry } = familyEntry(family, DERIVED_PROVIDER);
    return Object.freeze<CatalogModel>({
      id: anthropicFamilyModelId(alias),
      provider: DERIVED_PROVIDER,
      ...entry,
      aliases: Object.freeze([...anthropicFamilyAliases(alias)]),
    });
  });
  return Object.freeze([...STATIC_CATALOG_MODELS, ...anthropic, ...claude]);
}

/**
 * Pick each alias's latest version from the installed CLI's model picker.
 *
 * An alias row is authoritative: it is exactly what the CLI launches for that
 * alias. The picker may list a family only by its 1M coordinate (Opus today) or
 * only by explicit ids (Fable today); those take the highest version reported.
 * The `default` row names the account's default family, not a family of its own.
 * The wire id and label never carry the 1M marker — the family's single 1M
 * entry adds it back at launch.
 */
export function resolveClaudeNativeModels(rows: readonly ClaudeNativeModelRow[]): readonly ClaudeNativeResolution[] {
  return nativeFamilies.flatMap((family) => {
    const alias = family.modelId;
    const candidates = rows.flatMap((row) => {
      if (row.value === "default" || !row.resolvedModel) return [];
      const model = row.resolvedModel.replace(CLAUDE_ONE_MILLION_SUFFIX, "");
      const version = claudeFamilyVersion(model, alias);
      return version ? [{ row, model, version }] : [];
    });
    const aliasCandidate = candidates.find(({ row }) => row.value === alias)
      ?? candidates.find(({ row }) => row.value === `${alias}${CLAUDE_ONE_MILLION_MARKER}`);
    const picked = aliasCandidate
      ?? [...candidates].sort((left, right) => compareVersions(right.version, left.version))[0];
    if (!picked) return [];
    return [{
      alias,
      model: picked.model,
      displayName: `${family.name} ${picked.version.join(".")}`,
      effortLevels: picked.row.effortLevels.filter(
        (level): level is ModelReasoningEffort => level !== "persistent" && CATALOG_REASONING_EFFORTS.includes(level as ModelReasoningEffort),
      ),
    }];
  });
}

/**
 * Install the installed CLI's lineup. Returns whether the catalog changed.
 * An alias the CLI no longer reports keeps its entry but loses its wire id.
 */
export function applyClaudeNativeModels(rows: readonly ClaudeNativeModelRow[]): boolean {
  const next = new Map(resolveClaudeNativeModels(rows).map((resolution) => [resolution.alias, resolution]));
  if (JSON.stringify([...next]) === JSON.stringify([...claudeNativeResolutions])) return false;
  claudeNativeResolutions = next;
  CATALOG_MODELS = buildCatalogModels();
  return true;
}

/** `claude-opus-5-5` → [5, 5]; `claude-haiku-4-5-20251001` → [4, 5]. Other families → undefined. */
function claudeFamilyVersion(model: string, family: string): readonly number[] | undefined {
  const prefix = `claude-${family}-`;
  if (!model.startsWith(prefix)) return undefined;
  const parts = model.slice(prefix.length).split("-");
  const version: number[] = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) break;
    version.push(Number(part));
  }
  return version.length > 0 ? version : undefined;
}

function compareVersions(left: readonly number[], right: readonly number[]): number {
  for (let index = 0; index < Math.max(left.length, right.length); index += 1) {
    const delta = (left[index] ?? 0) - (right[index] ?? 0);
    if (delta !== 0) return delta;
  }
  return 0;
}

export function toClaudeModelId(model: CatalogModel): string {
  return model.claudeAlias ? `${model.claudeAlias}[1m]` : model.id;
}

export interface ModelSpeedChoice {
  readonly model: string;
  readonly speed: ModelSpeed;
}

export const CODEX_SUBSCRIPTION_MODELS = providerModels("codex");

/** Accept persisted launch spellings at the catalog boundary; never emit the retired prefix. */
export function findCatalogModel(
  id: string,
  catalog: readonly CatalogModel[] = CATALOG_MODELS,
): CatalogModel | undefined {
  const canonical = canonicalModelId(id);
  return catalog.find((model) => model.id === canonical || model.aliases?.includes(canonical));
}

/**
 * Apply the selected speed without creating a second catalog identity.
 *
 * `fast` and `ultrafast` are service tiers, not model ids: Fast rides Codex's
 * `priority` tier, Ultrafast its `ultrafast` tier (`standard` omits the field).
 * A tier the model does not declare is dropped rather than forwarded.
 */
export function withCatalogModelSpeed(model: CatalogModel, selected: ModelSpeed | undefined): CatalogModel {
  const { serviceTier: _previousTier, ...base } = model;
  const fast = selected === "fast" && model.fastSupported === true;
  const ultrafast = selected === "ultrafast" && model.ultrafastSupported === true;
  return {
    ...base,
    fast,
    ...(ultrafast ? { serviceTier: "ultrafast" as const } : fast && model.provider === "codex" ? { serviceTier: "priority" as const } : {}),
  };
}

export function upstreamModelId(model: CatalogModel): string {
  return model.upstreamId ?? model.id;
}

/**
 * Facts a caller must respect when routing work to a model. Everything here is
 * derived from the catalog, so a newly added model carries them without further
 * declaration.
 */
export interface CatalogModelConstraints {
  readonly provider: CatalogProvider;
  readonly contextWindow?: number;
  /** Reasoning levels the selected CLI supports. */
  readonly effortLadder: readonly ModelReasoningEffort[];
  readonly effortSupported: boolean;
  /**
   * Every sub-budget this model spends, most specific last: the pool its
   * `models.json` entry declares and its own `model:` limit. A live window binds
   * to the model when it carries no scope (provider-wide) or one of these. Empty
   * means the model reads only provider-wide windows.
   */
  readonly quotaScopes: readonly ModelQuotaScope[];
}

/**
 * The scopes a model spends. A declared `quotaScope` is the pool its catalog
 * entry belongs to (`pool:shared`); the model's own `model:` limit comes from
 * its id (or Claude family alias), so a catalog entry that declares a pool keeps
 * its model-scoped window too.
 */
export function resolveModelQuotaScopes(model: Pick<CatalogModel, "id" | "provider" | "claudeAlias" | "quotaScope">): readonly ModelQuotaScope[] {
  const scopes: ModelQuotaScope[] = [];
  if (model.quotaScope !== undefined) scopes.push(model.quotaScope);
  const owned = model.provider === "claude" && model.claudeAlias
    ? modelQuotaScope(model.claudeAlias)
    : modelQuotaScope(model.id.startsWith(`${model.provider}--`)
      ? model.id.slice(model.provider.length + 2)
      : model.id);
  if (owned !== undefined && !scopes.includes(owned)) scopes.push(owned);
  return scopes;
}

export function buildCatalogModelConstraints(model: CatalogModel): CatalogModelConstraints {
  const ladder = model.effort.supported
    ? model.effort.levels
    : [];
  return {
    provider: model.provider,
    ...(model.contextWindow !== undefined ? { contextWindow: model.contextWindow } : {}),
    effortLadder: Object.freeze([...ladder]),
    effortSupported: ladder.length > 0,
    quotaScopes: Object.freeze(resolveModelQuotaScopes(model)),
  };
}

/**
 * Baseline allowance-pool identity exposed on the catalog; the routing loadout
 * narrows `quotaPool` to `${provider}:${scope}` when live quota reports a
 * matching scoped window. A model that declares no pool spends the provider's
 * shared allowance, so its baseline identity stays `${provider}:shared`.
 */
export function buildCatalogModelQuota(model: CatalogModel) {
  const { quotaScopes } = buildCatalogModelConstraints(model);
  return {
    quotaPool: model.quotaScope ? `${model.provider}:${model.quotaScope}` : `${model.provider}:shared`,
    ...(quotaScopes.length === 0 ? {} : { quotaScopes }),
  };
}

/**
 * 카탈로그가 관리하는 한 줄 모델 요약(성능 보증이 아닌 관리 메타데이터).
 */
export function catalogModelSummary(model: CatalogModel): string {
  if (model.description && model.description.trim().length > 0) return model.description.trim();
  return `${model.displayName}.`;
}

export function catalogProviderDefault(provider: CatalogProvider): CatalogModel {
  const defaultId = provider === NATIVE_PROVIDER
    ? claudeFamilyModelId(nativeProvider.defaultModel)
    : provider === DERIVED_PROVIDER
      ? anthropicFamilyModelId(derivedProvider.defaultModel)
      : scopedModelId(provider, registry.providers[provider].defaultModel);
  const resolved = CATALOG_MODELS.find((model) => model.provider === provider && model.id === defaultId);
  if (!resolved) {
    throw new Error(`Model registry has no default for provider "${provider}"`);
  }
  return resolved;
}

function scopedModelId(provider: CatalogProvider, modelId: string): string {
  return `${provider}--${modelId}`;
}

function toCatalogModel(
  provider: RegistryProvider,
  providerName: string,
  entry: CatalogModelEntry,
): CatalogModel {
  const id = scopedModelId(provider, entry.modelId);
  const aliases = catalogAliases(id, entry.aliases);
  return {
    id,
    displayName: `${providerName}-${entry.name}`,
    provider,
    upstreamId: entry.providerModelId ?? entry.modelId,
    ...(entry.fastSupported ? { fastSupported: true } : {}),
    ...(entry.ultrafastSupported ? { ultrafastSupported: true } : {}),
    ...(entry.quotaScope ? { quotaScope: entry.quotaScope as ModelQuotaScope } : {}),
    ...(entry.description ? { description: entry.description } : {}),
    ...(entry.contextWindow ? { contextWindow: entry.contextWindow } : {}),
    effort: freezeCatalogModelEffort(entry.effort),
    ...(aliases.length > 0 ? { aliases: Object.freeze(aliases) } : {}),
  };
}

/** A catalog entry's own aliases plus the retired ids it carries forward, each scoped and bare. */
function catalogAliases(scopedId: string, own: readonly string[] | undefined): string[] {
  const retired = [...CATALOG_MODEL_SUCCESSORS]
    .filter(([, successor]) => successor === scopedId)
    .flatMap(([id]) => [id, id.slice(id.indexOf("--") + 2)]);
  return [...(own ?? []), ...retired];
}

function providerModels(provider: CatalogProvider): readonly CatalogModel[] {
  return Object.freeze(CATALOG_MODELS.filter((model) => model.provider === provider));
}

function validateRegistry(value: CatalogModelsRegistry): void {
  const lookupIds = new Set<string>();
  const native = value.providers[NATIVE_PROVIDER];
  if (native.native !== true || native.runtime !== undefined) {
    throw new Error(`Provider must be marked native: ${NATIVE_PROVIDER}`);
  }
  const nativeIds = new Set<string>();
  for (const family of native.models) {
    const alias = family.modelId;
    const owner = `${NATIVE_PROVIDER}/${alias}${CLAUDE_ONE_MILLION_ID_SUFFIX}`;
    if (!/^[a-z]+$/.test(alias)) {
      throw new Error(`Native model id must be a bare family alias: ${owner}`);
    }
    if (nativeIds.has(alias)) throw new Error(`Duplicate model id: ${NATIVE_PROVIDER}/${alias}`);
    nativeIds.add(alias);
    // A native entry is judgment data for an alias the CLI resolves; serving fields would never be read.
    if (
      family.providerModelId || family.fastSupported || family.ultrafastSupported
      || family.quotaScope || family.aliases || (family.effort?.supported && family.effort.default)
    ) {
      throw new Error(`Native model declares a serving field: ${owner}`);
    }
    registerLookupId(lookupIds, claudeFamilyModelId(alias), owner);
    for (const spelling of claudeFamilyAliases(alias)) registerLookupId(lookupIds, spelling, owner);
  }
  if (!nativeIds.has(native.defaultModel)) {
    throw new Error(`Catalog default model is missing: ${NATIVE_PROVIDER}/${native.defaultModel}`);
  }
  const derived = value.providers[DERIVED_PROVIDER];
  const derivedOwner = `${DERIVED_PROVIDER}/${derived.defaultModel}`;
  for (const family of derived.families) {
    if (!nativeIds.has(family)) {
      throw new Error(`Derived provider names a family that is not native: ${DERIVED_PROVIDER}/${family}`);
    }
    if (derived.families.indexOf(family) !== derived.families.lastIndexOf(family)) {
      throw new Error(`Duplicate model id: ${DERIVED_PROVIDER}/${family}`);
    }
    registerLookupId(lookupIds, anthropicFamilyModelId(family), `${DERIVED_PROVIDER}/${family}`);
    for (const spelling of anthropicFamilyAliases(family)) registerLookupId(lookupIds, spelling, `${DERIVED_PROVIDER}/${family}`);
  }
  if (!derived.families.includes(derived.defaultModel)) {
    throw new Error(`Catalog default model is missing: ${derivedOwner}`);
  }
  for (const provider of REGISTRY_PROVIDERS) {
    const definition = value.providers[provider];
    if (definition.native) {
      throw new Error(`Only ${NATIVE_PROVIDER} can be a native provider: ${provider}`);
    }
    if (definition.runtime !== provider) throw new Error(`Missing or mismatched runtime: ${provider}`);
    const modelIds = new Set<string>();
    for (const model of definition.models) {
      if (model.modelId.includes("--")) {
        throw new Error(`Model id contains reserved separator: ${provider}/${model.modelId}`);
      }
      if (modelIds.has(model.modelId)) {
        throw new Error(`Duplicate model id: ${provider}/${model.modelId}`);
      }
      modelIds.add(model.modelId);
      if (model.fastSupported && provider !== "codex") {
        throw new Error(`Fast selection is only supported by Codex: ${provider}/${model.modelId}`);
      }
      if (model.ultrafastSupported) {
        if (provider !== "codex") {
          throw new Error(`Ultrafast selection is only supported by Codex: ${provider}/${model.modelId}`);
        }
        if (!model.fastSupported) {
          throw new Error(`Ultrafast selection requires the fast tier: ${provider}/${model.modelId}`);
        }
      }
      if (model.intelligence) {
        const levels = new Set<string>(model.effort?.supported ? model.effort.levels : []);
        for (const metric of ["scores", "costPerTaskUsd", "timePerTaskMinutes"] as const) {
          for (const effort of Object.keys(model.intelligence[metric] ?? {})) {
            if (!levels.has(effort)) {
              throw new Error(`Catalog intelligence ${metric} is not an advertised level: ${provider}/${model.modelId}/${effort}`);
            }
          }
        }
      }
      if (model.effort?.supported) {
        if (new Set(model.effort.levels).size !== model.effort.levels.length) {
          throw new Error(`Catalog effort levels contain duplicates: ${provider}/${model.modelId}`);
        }
        if (model.effort.default === undefined) {
          throw new Error(`Runtime model declares no default effort: ${provider}/${model.modelId}`);
        }
        if (!model.effort.levels.includes(model.effort.default)) {
          throw new Error(`Catalog default effort is not an advertised level: ${provider}/${model.modelId}/${model.effort.default}`);
        }
      }
      const scopedId = scopedModelId(provider, model.modelId);
      registerLookupId(lookupIds, scopedId, `${provider}/${model.modelId}`);
      for (const alias of catalogAliases(scopedId, model.aliases)) {
        registerLookupId(lookupIds, alias, `${provider}/${model.modelId}`);
      }
    }
    if (!modelIds.has(definition.defaultModel)) {
      throw new Error(`Catalog default model is missing: ${provider}/${definition.defaultModel}`);
    }
  }
  if (!value.intelligenceIndex.metricsObservedAt) {
    for (const provider of DECLARING_PROVIDERS) {
      for (const { modelId, intelligence } of value.providers[provider].models) {
        if ((intelligence?.costPerTaskUsd || intelligence?.timePerTaskMinutes) && !intelligence.metricsObservedAt) {
          throw new Error(`Catalog task metrics require metricsObservedAt: ${provider}/${modelId}`);
        }
      }
    }
  }
  // A retired id carries forward only to a model still in the catalog; otherwise the stored value would resolve to nothing.
  for (const [retired, successor] of CATALOG_MODEL_SUCCESSORS) {
    const separator = successor.indexOf("--");
    const provider = successor.slice(0, separator);
    const definition = (REGISTRY_PROVIDERS as readonly string[]).includes(provider)
      ? value.providers[provider as RegistryProvider]
      : undefined;
    if (!definition?.models.some((model) => model.modelId === successor.slice(separator + 2))) {
      throw new Error(`Model successor is missing: ${retired} -> ${successor}`);
    }
  }
}

function registerLookupId(lookupIds: Set<string>, id: string, owner: string): void {
  if (lookupIds.has(id)) {
    throw new Error(`Duplicate model lookup id "${id}" at ${owner}`);
  }
  lookupIds.add(id);
}

function freezeCatalogModelEffort(
  effort: CatalogModelEntry["effort"],
): CatalogModelEffort {
  if (!effort?.supported) return UNSUPPORTED_CATALOG_MODEL_EFFORT;
  return Object.freeze({
    supported: true as const,
    levels: Object.freeze([...effort.levels]),
    ...(effort.default === undefined ? {} : { default: effort.default }),
  });
}
