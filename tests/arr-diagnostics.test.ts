import assert from "node:assert/strict";
import http from "node:http";
import test from "node:test";
import { ArrClient } from "../src/services/arr-client.js";
import { sanitizeIndexerUrl } from "../src/services/arr-diagnostics.js";
import { isAllowedArrLogFilename, redactArrLogLine, selectArrLogFiles } from "../src/services/arr-logs.js";

test("Sonarr season releases query seriesId/seasonNumber, cache pages, and summarize byIndexer and fullSeason", async (t) => {
  const urls: string[] = [];
  const server = http.createServer((request, response) => {
    urls.push(request.url ?? "");
    response.setHeader("Content-Type", "application/json");
    response.end(JSON.stringify([
      {
        title: "Survivor S12 480p AMZN WEB-DL DDP2 0 H264-TEPES",
        guid: "td-pack-12",
        indexerId: 8,
        indexer: "TorrentDay",
        protocol: "torrent",
        quality: { quality: { name: "WEBDL-480p" } },
        languages: [{ name: "English" }],
        customFormats: [],
        size: 10_500_000_000,
        seeders: 12,
        seasonNumber: 12,
        fullSeason: true,
        downloadAllowed: true,
        rejected: false,
        rejections: [],
      },
      {
        title: "Australian Survivor S12 720p WEB-DL AAC2 0 H 264-WH",
        guid: "td-au-pack-12",
        indexerId: 8,
        indexer: "TorrentDay",
        protocol: "torrent",
        quality: { quality: { name: "WEBDL-720p" } },
        languages: [{ name: "English" }],
        customFormats: [],
        size: 34_600_000_000,
        seeders: 5,
        seasonNumber: 12,
        fullSeason: true,
        downloadAllowed: true,
        rejected: true,
        rejections: ["Wrong series"],
      },
      {
        title: "Australian Survivor S12E01 720p WEB-DL-MeGusta",
        guid: "td-au-ep-1",
        indexerId: 8,
        indexer: "TorrentDay",
        protocol: "torrent",
        quality: { quality: { name: "WEBDL-720p" } },
        languages: [{ name: "English" }],
        customFormats: [],
        size: 1_500_000_000,
        seeders: 0,
        seasonNumber: 12,
        fullSeason: false,
        downloadAllowed: true,
        rejected: true,
        rejections: ["Wrong series"],
      },
    ]));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const client = new ArrClient("sonarr", { url: `http://127.0.0.1:${address.port}`, apiKey: "test-key" });

  const page1 = await client.getSeasonReleases(1516, 12, { offset: 0, limit: 2 });
  assert.equal(urls.length, 1);
  assert.match(urls[0]!, /^\/api\/v3\/release\?seriesId=1516&seasonNumber=12$/);
  assert.equal(page1.total, 3);
  assert.equal(page1.hasMore, true);
  assert.equal(page1.candidates.length, 2);
  assert.equal(page1.candidates[0]?.seasonNumber, 12);
  assert.equal(page1.counts.fullSeason, 2);
  assert.deepEqual(page1.counts.byIndexer, {
    TorrentDay: { total: 3, fullSeason: 2, rejected: 2 },
  });

  const page2 = await client.getSeasonReleases(1516, 12, { offset: 2, limit: 2 });
  assert.equal(urls.length, 1);
  assert.equal(page2.hasMore, false);
  assert.equal(page2.candidates.length, 1);

  await client.getSeasonReleases(1516, 12, { offset: 2, limit: 2, refresh: true });
  assert.equal(urls.length, 2);
});

test("Sonarr grabSeasonRelease validates fullSeason, rejections, and posts seriesId + seasonNumber", async (t) => {
  const requests: Array<{ method?: string; url?: string; body?: unknown }> = [];
  const server = http.createServer((request, response) => {
    let body = "";
    request.on("data", (chunk) => { body += chunk; });
    request.on("end", () => {
      requests.push({ method: request.method, url: request.url, body: body ? JSON.parse(body) : undefined });
      response.setHeader("Content-Type", "application/json");
      if (request.method === "GET") {
        response.end(JSON.stringify([
          {
            title: "Survivor S12 480p AMZN WEB-DL DDP2 0 H264-TEPES",
            guid: "td-pack-12",
            indexerId: 8,
            indexer: "TorrentDay",
            fullSeason: true,
            rejected: true,
            rejections: ["Existing file on disk meets cutoff"],
          },
          {
            title: "Survivor S12E01 480p AMZN WEB-DL-TEPES",
            guid: "td-ep-1",
            indexerId: 8,
            indexer: "TorrentDay",
            fullSeason: false,
            rejected: false,
            rejections: [],
          },
          {
            title: "Survivor S12 480p BAD-GRP",
            guid: "td-pack-bad",
            indexerId: 8,
            indexer: "TorrentDay",
            fullSeason: true,
            rejected: true,
            rejections: ["Release is blocklisted"],
          },
        ]));
        return;
      }
      response.end(JSON.stringify({ guid: "td-pack-12", indexerId: 8 }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const client = new ArrClient("sonarr", { url: `http://127.0.0.1:${address.port}`, apiKey: "test-key" });

  await assert.rejects(
    client.grabSeasonRelease(1516, 12, {
      guid: "td-ep-1",
      indexerId: 8,
      title: "Survivor S12E01 480p AMZN WEB-DL-TEPES",
      allowRejected: false,
    }),
    /not a full-season release/,
  );

  await assert.rejects(
    client.grabSeasonRelease(1516, 12, {
      guid: "td-pack-bad",
      indexerId: 8,
      title: "Survivor S12 480p BAD-GRP",
      allowRejected: true,
    }),
    /blocklisted/,
  );

  await assert.rejects(
    client.grabSeasonRelease(1516, 12, {
      guid: "td-pack-12",
      indexerId: 8,
      title: "Survivor S12 480p AMZN WEB-DL DDP2 0 H264-TEPES",
      allowRejected: false,
    }),
    /allowRejected must be true/,
  );

  const grabbed = await client.grabSeasonRelease(1516, 12, {
    guid: "td-pack-12",
    indexerId: 8,
    title: "Survivor S12 480p AMZN WEB-DL DDP2 0 H264-TEPES",
    allowRejected: true,
  });
  assert.ok(grabbed);
  const post = requests.find((entry) => entry.method === "POST");
  assert.deepEqual(post?.body, {
    guid: "td-pack-12",
    indexerId: 8,
    seriesId: 1516,
    seasonNumber: 12,
  });
});

test("Sonarr compact series and episodes avoid 12KB truncation on a 50-season show", async (t) => {
  const hugeOverview = "A".repeat(4000);
  const rawSeries = {
    id: 1516,
    title: "Survivor",
    sortTitle: "survivor",
    year: 2000,
    status: "continuing",
    ended: false,
    network: "CBS",
    overview: hugeOverview,
    images: Array.from({ length: 20 }, (_, i) => ({ coverType: "poster", remoteUrl: `https://example.invalid/poster-${i}.jpg?pad=${"x".repeat(300)}` })),
    seriesType: "standard",
    monitored: true,
    seasonFolder: true,
    useSceneNumbering: false,
    path: "/tv/Survivor",
    rootFolderPath: "/tv",
    qualityProfileId: 1,
    tags: [3],
    tvdbId: 76733,
    tmdbId: 14658,
    imdbId: "tt0239195",
    alternateTitles: [{ title: "Survivor US", seasonNumber: -1 }],
    seasons: Array.from({ length: 50 }, (_, index) => ({
      seasonNumber: index,
      monitored: true,
      statistics: {
        episodeFileCount: 10,
        episodeCount: 16,
        totalEpisodeCount: 16,
        sizeOnDisk: 12_345_678,
        previousAiring: "2006-05-14T00:00:00Z",
        percentOfEpisodes: 62.5,
      },
    })),
  };
  const rawEpisodes = Array.from({ length: 16 }, (_, index) => ({
    id: 155314 + index,
    seriesId: 1516,
    seasonNumber: 12,
    episodeNumber: index + 1,
    title: `Episode ${index + 1}`,
    overview: "B".repeat(1500),
    airDateUtc: `2006-02-${String(index + 1).padStart(2, "0")}T01:00:00Z`,
    monitored: true,
    hasFile: index % 2 === 0,
    episodeFileId: index % 2 === 0 ? 5000 + index : 0,
    unverifiedSceneNumbering: false,
  }));

  const server = http.createServer((request, response) => {
    response.setHeader("Content-Type", "application/json");
    if (request.url?.startsWith("/api/v3/series/1516")) {
      response.end(JSON.stringify(rawSeries));
      return;
    }
    response.end(JSON.stringify(rawEpisodes));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const client = new ArrClient("sonarr", { url: `http://127.0.0.1:${address.port}`, apiKey: "test-key" });

  assert.ok(JSON.stringify(rawSeries).length > 12_000);
  const compactAll = await client.getCompactSeries(1516) as { seasonCount: number; seasons: unknown[]; alternateTitles: unknown[]; useSceneNumbering: boolean; tags: number[] };
  assert.ok(JSON.stringify(compactAll).length < 10_000);
  assert.equal(compactAll.seasonCount, 50);
  assert.equal(compactAll.seasons.length, 50);
  assert.equal(compactAll.useSceneNumbering, false);
  assert.deepEqual(compactAll.tags, [3]);
  assert.equal(compactAll.alternateTitles.length, 1);

  const compactOne = await client.getCompactSeries(1516, 12) as { seasons: Array<{ seasonNumber: number }> };
  assert.equal(compactOne.seasons.length, 1);
  assert.equal(compactOne.seasons[0]?.seasonNumber, 12);

  assert.ok(JSON.stringify(rawEpisodes).length > 12_000);
  const compactEps = await client.getCompactEpisodes(1516, { seasonNumber: 12 }) as { total: number; hasMore: boolean; episodes: Array<{ id: number }> };
  assert.ok(JSON.stringify(compactEps).length < 6_000);
  assert.equal(compactEps.total, 16);
  assert.equal(compactEps.hasMore, false);
  assert.equal(compactEps.episodes.length, 16);
});

test("Arr diagnostics allowlist-redacts indexer secrets and returns tags, profiles, and size definitions", async (t) => {
  const server = http.createServer((request, response) => {
    response.setHeader("Content-Type", "application/json");
    if (request.url === "/api/v3/indexer") {
      response.end(JSON.stringify([
        {
          id: 8,
          name: "TorrentDay",
          implementationName: "Torznab",
          protocol: "torrent",
          priority: 25,
          enableRss: true,
          enableAutomaticSearch: true,
          enableInteractiveSearch: true,
          supportsRss: true,
          supportsSearch: true,
          tags: [2],
          fields: [
            { name: "baseUrl", value: "http://user:superpass@jackett:9117/api/v2.0/indexers/torrentday/results/torznab/?apikey=secret-query-key" },
            { name: "apiPath", value: "/api?passkey=secret-path-query" },
            { name: "apiKey", privacy: "apiKey", value: "SUPER_SECRET_INDEXER_KEY" },
            { name: "cookie", privacy: "password", value: "uid=123; pass=secretcookie" },
            { name: "customTrackerPasskey", value: "UNLISTED_SECRET_VALUE" },
            { name: "categories", value: [5030, 5040, 100014] },
            { name: "minimumSeeders", value: 1 },
            { name: "seedCriteria.seedRatio", value: 1.5 },
          ],
        },
      ]));
      return;
    }
    if (request.url === "/api/v3/indexerstatus") {
      response.end(JSON.stringify([
        { indexerId: 8, disabledTill: "2026-11-29T18:00:00Z", mostRecentFailure: "2026-11-29T17:00:00Z" },
      ]));
      return;
    }
    if (request.url === "/api/v3/tag") {
      response.end(JSON.stringify([{ id: 2, label: "packs" }]));
      return;
    }
    if (request.url === "/api/v3/health") {
      response.end(JSON.stringify([
        { source: "IndexerStatusCheck", type: "warning", message: "Indexer failed at http://jackett:9117/api?apikey=LEAKED_KEY_999" },
      ]));
      return;
    }
    if (request.url === "/api/v3/qualityprofile") {
      response.end(JSON.stringify([
        {
          id: 1,
          name: "HD-1080p",
          upgradeAllowed: true,
          cutoff: 4,
          items: [
            { allowed: true, quality: { id: 1, name: "WEBDL-480p" } },
            { allowed: false, quality: { id: 2, name: "SDTV" } },
            { allowed: true, name: "WEB 1080p", items: [{ quality: { name: "WEBDL-1080p" } }, { quality: { name: "WEBRip-1080p" } }] },
          ],
        },
      ]));
      return;
    }
    if (request.url === "/api/v3/releaseprofile") {
      response.end(JSON.stringify([
        { id: 1, name: "NoCAM", enabled: true, indexerId: 8, tags: [2], required: [], ignored: ["CAM", "TS"] },
      ]));
      return;
    }
    if (request.url === "/api/v3/qualitydefinition") {
      response.end(JSON.stringify([
        { id: 1, title: "WEBDL-1080p", quality: { name: "WEBDL-1080p" }, minSize: 2, maxSize: 125, preferredSize: 95 },
      ]));
      return;
    }
    response.statusCode = 404;
    response.end("{}");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const client = new ArrClient("sonarr", { url: `http://127.0.0.1:${address.port}`, apiKey: "SONARR_MASTER_KEY" });

  const indexers = await client.getIndexers();
  const serialized = JSON.stringify(indexers);
  assert.doesNotMatch(serialized, /SUPER_SECRET_INDEXER_KEY/);
  assert.doesNotMatch(serialized, /secretcookie/);
  assert.doesNotMatch(serialized, /UNLISTED_SECRET_VALUE/);
  assert.doesNotMatch(serialized, /secret-query-key/);
  assert.doesNotMatch(serialized, /secret-path-query/);
  assert.doesNotMatch(serialized, /superpass/);
  assert.doesNotMatch(serialized, /LEAKED_KEY_999/);
  assert.match(serialized, /http:\/\/jackett:9117\/api\/v2\.0\/indexers\/torrentday\/results\/torznab/);
  assert.match(serialized, /100014/);
  assert.match(serialized, /"label":"packs"/);

  const profiles = await client.getProfiles() as {
    tags: Array<{ id: number; label: string }>;
    qualityProfiles: Array<{ allowedQualities: string[] }>;
    releaseProfiles: Array<{ ignored: string[] }>;
    qualityDefinitions: Array<{ maxSize: number }>;
  };
  assert.deepEqual(profiles.tags, [{ id: 2, label: "packs" }]);
  assert.deepEqual(profiles.qualityProfiles[0]?.allowedQualities, ["WEBDL-480p", "WEB 1080p (WEBDL-1080p, WEBRip-1080p)"]);
  assert.deepEqual(profiles.releaseProfiles[0]?.ignored, ["CAM", "TS"]);
  assert.equal(profiles.qualityDefinitions[0]?.maxSize, 125);

  assert.equal(
    sanitizeIndexerUrl("https://tracker.example/rss/0123456789abcdef0123456789abcdef/feed?passkey=abc"),
    "https://tracker.example/rss/[REDACTED]/feed",
  );
});

test("Arr log diagnostics allowlist filenames, scrub secrets, and preserve Torznab query diagnostics", async (t) => {
  assert.equal(isAllowedArrLogFilename("sonarr", "sonarr.debug.txt"), true);
  assert.equal(isAllowedArrLogFilename("sonarr", "sonarr.trace.0.txt"), true);
  assert.equal(isAllowedArrLogFilename("sonarr", "radarr.txt"), false);
  assert.equal(isAllowedArrLogFilename("sonarr", "../sonarr.txt"), false);

  const ordered = selectArrLogFiles("sonarr", [
    { filename: "sonarr.1.txt", lastWriteTime: "2026-11-29T16:00:00Z" },
    { filename: "sonarr.txt", lastWriteTime: "2026-11-29T16:40:00Z" },
    { filename: "sonarr.debug.txt", lastWriteTime: "2026-11-29T16:39:00Z" },
    { filename: "sonarr.trace.txt", lastWriteTime: "2026-11-29T16:38:00Z" },
    { filename: "../evil.txt", lastWriteTime: "2026-11-29T16:50:00Z" },
  ]);
  assert.deepEqual(ordered.map((item) => item.filename), [
    "sonarr.trace.txt",
    "sonarr.debug.txt",
    "sonarr.txt",
    "sonarr.1.txt",
  ]);

  const scrubbed = redactArrLogLine(
    "2026-11-29 16:45:12.1|Debug|Torznab|Downloading Feed http://jackett:9117/api/v2.0/indexers/torrentday/results/torznab/api?t=tvsearch&cat=5030,5040,100014&apikey=JACKETT_KEY_123&q=Survivor&season=12&guid=keep-me&passkey=TD_PASS Cookie: uid=99; pass=abc",
    ["SONARR_API_KEY"],
  );
  assert.match(scrubbed, /t=tvsearch&cat=5030,5040,100014&apikey=\[REDACTED\]&q=Survivor&season=12&guid=keep-me&passkey=\[REDACTED\]/);
  assert.doesNotMatch(scrubbed, /JACKETT_KEY_123/);
  assert.doesNotMatch(scrubbed, /TD_PASS/);
  assert.doesNotMatch(scrubbed, /pass=abc/);

  const server = http.createServer((request, response) => {
    if (request.url === "/api/v3/log/file") {
      response.setHeader("Content-Type", "application/json");
      response.end(JSON.stringify([
        { filename: "sonarr.txt", lastWriteTime: "2026-11-29T16:46:00Z" },
        { filename: "sonarr.debug.txt", lastWriteTime: "2026-11-29T16:46:00Z" },
        { filename: "../secret.txt", lastWriteTime: "2026-11-29T16:46:00Z" },
      ]));
      return;
    }
    if (request.url === "/api/v3/log/file/sonarr.debug.txt") {
      response.setHeader("Content-Type", "text/plain");
      response.end([
        "2026-11-29 16:45:10.0|Info|ReleaseSearchService|Searching indexers for [Survivor : S12]",
        "2026-11-29 16:45:11.2|Debug|Torznab|Downloading Feed http://jackett:9117/api/v2.0/indexers/torrentday/results/torznab/api?t=tvsearch&cat=5030,5040,100014&apikey=TOP_SECRET_999&q=Survivor&season=12",
        "2026-11-29 16:45:12.4|Debug|DownloadDecisionMaker|Processing 100 releases",
      ].join("\n"));
      return;
    }
    if (request.url === "/api/v3/log/file/sonarr.txt") {
      response.setHeader("Content-Type", "text/plain");
      response.end("2026-11-29 16:45:10.0|Info|ReleaseSearchService|Searching indexers for [Survivor : S12]\n");
      return;
    }
    response.statusCode = 404;
    response.end("");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const client = new ArrClient("sonarr", { url: `http://127.0.0.1:${address.port}`, apiKey: "TOP_SECRET_999" });

  const logs = await client.getLogs({ query: "Survivor", level: "debug", contextLines: 1 }) as {
    debugLogsAvailable: boolean;
    traceLogsAvailable: boolean;
    filesAvailable: string[];
    matchingLines: number;
    entries: Array<{ text: string }>;
  };
  assert.equal(logs.debugLogsAvailable, true);
  assert.equal(logs.traceLogsAvailable, false);
  assert.deepEqual(logs.filesAvailable, ["sonarr.txt", "sonarr.debug.txt"]);
  assert.ok(logs.matchingLines >= 2);
  const allText = logs.entries.map((entry) => entry.text).join("\n");
  assert.match(allText, /cat=5030,5040,100014/);
  assert.match(allText, /Processing 100 releases/);
  assert.doesNotMatch(allText, /TOP_SECRET_999/);
});

test("Arr compact queue, queue details, history, and blocklist strip embedded 50-season bloat and scrub secrets", async (t) => {
  const giantSeries = {
    id: 1516,
    title: "Survivor",
    overview: "X".repeat(4000),
    images: Array.from({ length: 15 }, (_, i) => ({ remoteUrl: `https://example.invalid/${i}?pad=${"y".repeat(300)}` })),
    seasons: Array.from({ length: 50 }, (_, s) => ({ seasonNumber: s, monitored: true })),
  };
  const makeQueueRow = (i: number) => ({
    id: 100 + i,
    downloadId: `dl-${i}`,
    protocol: "torrent",
    indexer: "TorrentDay",
    downloadClient: "qBittorrent",
    title: `Survivor.S12E0${i + 1}.480p.WEB-DL`,
    status: "completed",
    trackedDownloadStatus: "warning",
    trackedDownloadState: "importPending",
    errorMessage: `Failed with apikey=SECRET_QUEUE_${i}`,
    size: 500_000_000,
    sizeleft: 0,
    quality: { quality: { name: "WEBDL-480p" } },
    languages: [{ name: "English" }],
    customFormats: [],
    statusMessages: [{ title: "Release", messages: ["Not an upgrade for existing DVD file"] }],
    seriesId: 1516,
    episodeId: 155314 + i,
    seasonNumber: 12,
    series: giantSeries,
    episode: { id: 155314 + i, seasonNumber: 12, episodeNumber: i + 1, title: `Ep ${i + 1}`, overview: "Z".repeat(2000), hasFile: false },
  });
  const queueRows = Array.from({ length: 5 }, (_, i) => makeQueueRow(i));

  const server = http.createServer((request, response) => {
    response.setHeader("Content-Type", "application/json");
    if (request.url?.startsWith("/api/v3/queue/details")) {
      response.end(JSON.stringify(queueRows));
      return;
    }
    if (request.url?.startsWith("/api/v3/queue")) {
      response.end(JSON.stringify({ page: 1, pageSize: 20, totalRecords: 5, records: queueRows }));
      return;
    }
    if (request.url?.startsWith("/api/v3/history")) {
      response.end(JSON.stringify({
        page: 1,
        pageSize: 20,
        totalRecords: 1,
        records: [{
          id: 901,
          eventType: "grabbed",
          date: "2026-11-29T16:00:00Z",
          sourceTitle: "Survivor.S12.480p.WEB-DL-TEPES",
          downloadId: "dl-pack",
          quality: { quality: { name: "WEBDL-480p" } },
          languages: [{ name: "English" }],
          customFormats: [],
          data: { indexer: "TorrentDay", downloadClientName: "qBittorrent", nzbInfoUrl: "https://evil.invalid/?apikey=HIDDEN", message: "ok passkey=HIDDEN2" },
          seriesId: 1516,
          episodeId: 155314,
          series: giantSeries,
          episode: { id: 155314, seasonNumber: 12, episodeNumber: 1, title: "The First Exile", overview: "W".repeat(3000) },
        }],
      }));
      return;
    }
    if (request.url?.startsWith("/api/v3/blocklist")) {
      response.end(JSON.stringify({
        page: 1,
        pageSize: 20,
        totalRecords: 1,
        records: [{
          id: 77,
          sourceTitle: "Bad.Release",
          date: "2026-11-29T15:00:00Z",
          protocol: "usenet",
          indexer: "NZBgeek",
          message: "Health check failed apikey=HIDDEN3",
          quality: { quality: { name: "WEBDL-720p" } },
          languages: [{ name: "English" }],
          customFormats: [],
          seriesId: 1516,
          episodeIds: [155314],
        }],
      }));
      return;
    }
    response.statusCode = 404;
    response.end("{}");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const client = new ArrClient("sonarr", { url: `http://127.0.0.1:${address.port}`, apiKey: "MASTER" });

  assert.ok(JSON.stringify(queueRows).length > 50_000);
  const queue = await client.getCompactQueue({ page: 1, pageSize: 20, itemIds: [1516], includeItem: true }) as { totalRecords: number; records: Array<{ seriesTitle: string; episodeNumber: number }> };
  const queueJson = JSON.stringify(queue);
  assert.ok(queueJson.length < 5_000);
  assert.equal(queue.totalRecords, 5);
  assert.equal(queue.records[0]?.seriesTitle, "Survivor");
  assert.equal(queue.records[0]?.episodeNumber, 1);
  assert.doesNotMatch(queueJson, /SECRET_QUEUE_/);

  const details = await client.getCompactQueueDetails({ itemId: 1516, includeItem: true }) as { total: number; truncated: boolean; statusCounts: Record<string, number> };
  assert.equal(details.total, 5);
  assert.equal(details.truncated, false);
  assert.deepEqual(details.statusCounts, { "completed/warning/importPending": 5 });

  const history = await client.getCompactHistory({ itemId: 1516, includeItem: true });
  const historyJson = JSON.stringify(history);
  assert.ok(historyJson.length < 2_000);
  assert.doesNotMatch(historyJson, /HIDDEN/);
  assert.match(historyJson, /"seriesTitle":"Survivor"/);
  assert.match(historyJson, /"seasonNumber":12/);

  const blocklist = await client.getCompactBlocklist({ itemIds: [1516] });
  const blocklistJson = JSON.stringify(blocklist);
  assert.doesNotMatch(blocklistJson, /HIDDEN3/);
  assert.match(blocklistJson, /"sourceTitle":"Bad\.Release"/);
});
