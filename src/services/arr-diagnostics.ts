import { redactArrLogLine } from "./arr-logs.js";

type RecordValue = Record<string, unknown>;
type Request = (path: string, options?: { method?: string; body?: unknown }) => Promise<unknown>;

const SAFE_INDEXER_FIELDS = new Set([
  "baseUrl",
  "apiPath",
  "categories",
  "animeCategories",
  "multiLanguages",
  "minimumSeeders",
  "seedCriteria.seedRatio",
  "seedCriteria.seedTime",
  "seedCriteria.seasonPackSeedTime",
  "seedRatio",
  "seedTime",
  "seasonPackSeedTime",
  "earlyReleaseLimit",
  "animeStandardFormatSearch",
  "failDownloads",
  "rejectBlocklistedTorrentHashesWhileGrabbing",
]);

const SENSITIVE_PRIVACY = new Set(["apikey", "password", "username"]);
const MAX_RESULT_CHARS = 10_000;

export class ArrDiagnosticsClient {
  constructor(
    private readonly service: "sonarr" | "radarr",
    private readonly request: Request,
  ) {}

  async getIndexers(indexerId?: number, secrets: string[] = []) {
    if (indexerId !== undefined && (!Number.isInteger(indexerId) || indexerId <= 0)) {
      throw new Error("Indexer ID must be a positive integer");
    }

    const [indexersRaw, statusesResult, tagsResult, healthResult] = await Promise.all([
      this.request("/api/v3/indexer"),
      this.request("/api/v3/indexerstatus").then((value) => ({ ok: true as const, value }), () => ({ ok: false as const })),
      this.request("/api/v3/tag").then((value) => ({ ok: true as const, value }), () => ({ ok: false as const })),
      this.request("/api/v3/health").then((value) => ({ ok: true as const, value }), () => ({ ok: false as const })),
    ]);

    const indexersList = records(indexersRaw);
    const statusesById = new Map<number, RecordValue>();
    if (statusesResult.ok && Array.isArray(statusesResult.value)) {
      for (const entry of records(statusesResult.value)) {
        if (typeof entry.indexerId === "number") statusesById.set(entry.indexerId, entry);
      }
    }

    const tagMap = buildTagMap(tagsResult.ok ? tagsResult.value : undefined);
    const filtered = indexerId === undefined
      ? indexersList
      : indexersList.filter((item) => item.id === indexerId);

    if (indexerId !== undefined && filtered.length === 0) {
      throw new Error(`${this.service} indexer ID ${indexerId} was not found`);
    }

    const indexers = filtered.map((indexer) => compactIndexer(indexer, statusesById, tagMap, secrets));
    const health = healthResult.ok && Array.isArray(healthResult.value)
      ? records(healthResult.value).map((item) => ({
          source: stringProperty(item, "source"),
          type: stringProperty(item, "type"),
          message: typeof item.message === "string" ? redactArrLogLine(item.message, secrets) : undefined,
        }))
      : [];

    const result: RecordValue = {
      service: this.service,
      totalIndexers: indexersList.length,
      indexers,
      health,
      note: "Sensitive indexer credentials (API keys, passkeys, cookies, passwords, usernames, and unknown fields) are excluded by an allowlist. Base URLs strip query strings and userinfo.",
    };

    if (JSON.stringify(result).length > MAX_RESULT_CHARS && indexers.length > 1) {
      const kept: unknown[] = [];
      for (const entry of indexers) {
        kept.push(entry);
        result.indexers = kept;
        if (JSON.stringify(result).length > MAX_RESULT_CHARS) {
          kept.pop();
          break;
        }
      }
      result.indexers = kept;
      result.truncated = kept.length < indexers.length;
      if (result.truncated) {
        result.note = `${String(result.note)} Returned ${kept.length} of ${indexers.length} indexers; pass indexerId to inspect a specific indexer.`;
      }
    }

    return result;
  }

  async getProfiles() {
    const [tagsResult, qualityProfilesRaw, qualityDefsResult, releaseProfilesResult] = await Promise.all([
      this.request("/api/v3/tag").then((value) => ({ ok: true as const, value }), () => ({ ok: false as const })),
      this.request("/api/v3/qualityprofile"),
      this.request("/api/v3/qualitydefinition").then((value) => ({ ok: true as const, value }), () => ({ ok: false as const })),
      this.service === "sonarr"
        ? this.request("/api/v3/releaseprofile").then((value) => ({ ok: true as const, value }), () => ({ ok: false as const }))
        : Promise.resolve({ ok: false as const }),
    ]);

    const tagMap = buildTagMap(tagsResult.ok ? tagsResult.value : undefined);
    const tags = [...tagMap.entries()].map(([id, label]) => ({ id, label }));
    const qualityProfiles = records(qualityProfilesRaw).map(compactQualityProfile);
    const releaseProfiles = releaseProfilesResult.ok && Array.isArray(releaseProfilesResult.value)
      ? records(releaseProfilesResult.value).map((profile) => compactReleaseProfile(profile, tagMap))
      : undefined;
    const qualityDefinitions = qualityDefsResult.ok && Array.isArray(qualityDefsResult.value)
      ? records(qualityDefsResult.value).map(compactQualityDefinition)
      : undefined;

    const result: RecordValue = {
      service: this.service,
      tags,
      qualityProfiles,
      ...(releaseProfiles !== undefined ? { releaseProfiles } : {}),
      ...(qualityDefinitions !== undefined ? { qualityDefinitions } : {}),
    };

    if (JSON.stringify(result).length > MAX_RESULT_CHARS && Array.isArray(result.qualityDefinitions)) {
      const kept: unknown[] = [];
      for (const item of qualityDefinitions ?? []) {
        kept.push(item);
        result.qualityDefinitions = kept;
        if (JSON.stringify(result).length > MAX_RESULT_CHARS) {
          kept.pop();
          break;
        }
      }
      result.qualityDefinitions = kept;
      result.qualityDefinitionsTruncated = kept.length < (qualityDefinitions?.length ?? 0);
    }

    return result;
  }
}

export function sanitizeIndexerUrl(raw: string, secrets: string[] = []): string | undefined {
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  try {
    const parsed = new URL(trimmed);
    const safePath = parsed.pathname
      .split("/")
      .map((segment) => {
        if (!segment) return segment;
        if (secrets.some((secret) => secret && (segment.includes(secret) || segment.includes(encodeURIComponent(secret))))) {
          return "[REDACTED]";
        }
        if (/^[a-f0-9]{24,}$/i.test(segment) || /^[A-Za-z0-9_-]{32,}$/.test(segment)) {
          return "[REDACTED]";
        }
        return segment;
      })
      .join("/");
    return `${parsed.protocol}//${parsed.host}${safePath === "/" ? "" : safePath}`;
  } catch {
    return undefined;
  }
}

function sanitizeApiPath(raw: string, secrets: string[] = []): string | undefined {
  const withoutQuery = raw.trim().split("?")[0] ?? "";
  if (!withoutQuery) return undefined;
  return withoutQuery
    .split("/")
    .map((segment) => {
      if (!segment) return segment;
      if (secrets.some((secret) => secret && (segment.includes(secret) || segment.includes(encodeURIComponent(secret))))) {
        return "[REDACTED]";
      }
      if (/^[a-f0-9]{24,}$/i.test(segment) || /^[A-Za-z0-9_-]{32,}$/.test(segment)) {
        return "[REDACTED]";
      }
      return segment;
    })
    .join("/");
}

function compactIndexer(
  indexer: RecordValue,
  statusesById: Map<number, RecordValue>,
  tagMap: Map<number, string>,
  secrets: string[],
) {
  const id = typeof indexer.id === "number" ? indexer.id : undefined;
  const statusRecord = id !== undefined ? statusesById.get(id) : undefined;
  const settings: RecordValue = {};

  if (Array.isArray(indexer.fields)) {
    for (const field of indexer.fields) {
      if (!isRecord(field) || typeof field.name !== "string") continue;
      const privacy = typeof field.privacy === "string" ? field.privacy.toLowerCase() : "";
      if (SENSITIVE_PRIVACY.has(privacy)) continue;
      if (!SAFE_INDEXER_FIELDS.has(field.name)) continue;
      if (field.value === undefined || field.value === null || field.value === "") continue;

      if (field.name === "baseUrl" && typeof field.value === "string") {
        const sanitized = sanitizeIndexerUrl(field.value, secrets);
        if (sanitized) settings.baseUrl = sanitized;
        continue;
      }
      if (field.name === "apiPath" && typeof field.value === "string") {
        const sanitized = sanitizeApiPath(field.value, secrets);
        if (sanitized) settings.apiPath = sanitized;
        continue;
      }
      settings[field.name] = field.value;
    }
  }

  return {
    id,
    name: stringProperty(indexer, "name"),
    implementationName: stringProperty(indexer, "implementationName") ?? stringProperty(indexer, "implementation"),
    protocol: stringProperty(indexer, "protocol"),
    priority: numberProperty(indexer, "priority"),
    enableRss: booleanProperty(indexer, "enableRss"),
    enableAutomaticSearch: booleanProperty(indexer, "enableAutomaticSearch"),
    enableInteractiveSearch: booleanProperty(indexer, "enableInteractiveSearch"),
    supportsRss: booleanProperty(indexer, "supportsRss"),
    supportsSearch: booleanProperty(indexer, "supportsSearch"),
    downloadClientId: numberProperty(indexer, "downloadClientId"),
    tags: resolveTags(indexer.tags, tagMap),
    settings,
    ...(statusRecord
      ? {
          status: {
            disabledTill: stringProperty(statusRecord, "disabledTill"),
            mostRecentFailure: stringProperty(statusRecord, "mostRecentFailure"),
            initialFailure: stringProperty(statusRecord, "initialFailure"),
          },
        }
      : {}),
  };
}

function compactQualityProfile(profile: RecordValue) {
  return {
    id: numberProperty(profile, "id"),
    name: stringProperty(profile, "name"),
    upgradeAllowed: booleanProperty(profile, "upgradeAllowed"),
    cutoff: numberProperty(profile, "cutoff"),
    minFormatScore: numberProperty(profile, "minFormatScore"),
    cutoffFormatScore: numberProperty(profile, "cutoffFormatScore"),
    allowedQualities: extractAllowedQualities(profile.items),
  };
}

function extractAllowedQualities(items: unknown): string[] {
  if (!Array.isArray(items)) return [];
  const allowed: string[] = [];
  for (const item of items) {
    if (!isRecord(item) || item.allowed !== true) continue;
    if (isRecord(item.quality) && typeof item.quality.name === "string") {
      allowed.push(item.quality.name);
    } else if (typeof item.name === "string") {
      const nested = Array.isArray(item.items)
        ? item.items.flatMap((child) => isRecord(child) && isRecord(child.quality) && typeof child.quality.name === "string" ? [child.quality.name] : [])
        : [];
      allowed.push(nested.length ? `${item.name} (${nested.join(", ")})` : item.name);
    }
  }
  return allowed;
}

function compactReleaseProfile(profile: RecordValue, tagMap: Map<number, string>) {
  return {
    id: numberProperty(profile, "id"),
    name: stringProperty(profile, "name"),
    enabled: booleanProperty(profile, "enabled"),
    indexerId: numberProperty(profile, "indexerId"),
    tags: resolveTags(profile.tags, tagMap),
    required: stringOrList(profile.required),
    ignored: stringOrList(profile.ignored),
  };
}

function compactQualityDefinition(definition: RecordValue) {
  return {
    id: numberProperty(definition, "id"),
    title: stringProperty(definition, "title"),
    qualityName: isRecord(definition.quality) ? stringProperty(definition.quality, "name") : undefined,
    minSize: numberProperty(definition, "minSize"),
    maxSize: numberProperty(definition, "maxSize"),
    preferredSize: numberProperty(definition, "preferredSize"),
  };
}

function buildTagMap(raw: unknown): Map<number, string> {
  const map = new Map<number, string>();
  if (!Array.isArray(raw)) return map;
  for (const item of raw) {
    if (isRecord(item) && typeof item.id === "number" && typeof item.label === "string") {
      map.set(item.id, item.label);
    }
  }
  return map;
}

function resolveTags(raw: unknown, tagMap: Map<number, string>): Array<{ id: number; label?: string }> {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((id): id is number => typeof id === "number")
    .map((id) => ({ id, ...(tagMap.has(id) ? { label: tagMap.get(id) } : {}) }));
}

function stringOrList(value: unknown): string[] {
  if (typeof value === "string") return value.trim() ? [value.trim()] : [];
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    if (typeof item === "string" && item.trim()) return [item.trim()];
    if (isRecord(item) && typeof item.key === "string" && item.key.trim()) return [item.key.trim()];
    return [];
  });
}

function isRecord(value: unknown): value is RecordValue {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function records(value: unknown): RecordValue[] {
  if (!Array.isArray(value) || !value.every(isRecord)) {
    throw new Error("Expected a complete Arr record list");
  }
  return value;
}

function stringProperty(record: RecordValue, key: string): string | undefined {
  return typeof record[key] === "string" ? record[key] : undefined;
}

function numberProperty(record: RecordValue, key: string): number | undefined {
  return typeof record[key] === "number" ? record[key] : undefined;
}

function booleanProperty(record: RecordValue, key: string): boolean | undefined {
  return typeof record[key] === "boolean" ? record[key] : undefined;
}
