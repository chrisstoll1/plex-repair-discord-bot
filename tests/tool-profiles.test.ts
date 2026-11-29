import assert from "node:assert/strict";
import test from "node:test";
import { TOOL_PROFILES, isRepairToolProfile, toolProfileNames } from "../src/agent/tool-profiles.js";

const WRITE_TOOLS = new Set([
  "add_radarr_movie",
  "add_sonarr_series",
  "request_seerr_media",
  "update_seerr_request",
  "retry_seerr_request",
  "delete_seerr_request",
  "replace_seerr_request",
  "trigger_radarr_movie_search",
  "refresh_plex_library_section",
  "split_plex_movie",
  "fix_plex_movie_match",
  "fix_plex_future_added_dates",
  "trigger_sonarr_series_search",
  "trigger_sonarr_season_search",
  "trigger_sonarr_episode_search",
  "refresh_sonarr_series",
  "rescan_sonarr_series",
  "grab_radarr_release",
  "grab_sonarr_release",
  "grab_sonarr_season_release",
  "remove_radarr_queue_item",
  "remove_sonarr_queue_item",
  "execute_radarr_manual_import",
  "execute_sonarr_manual_import",
  "rename_radarr_movie_files",
  "rename_sonarr_episode_files",
  "update_radarr_movie_settings",
  "update_sonarr_series_settings",
  "set_radarr_movie_monitored",
  "set_sonarr_series_monitored",
  "set_sonarr_season_monitored",
  "delete_sonarr_episode_file",
  "delete_radarr_movie_file",
  "remove_radarr_movie",
  "remove_sonarr_series",
]);

test("read-only profiles contain no repair tools", () => {
  for (const profile of ["sonarr_agent", "radarr_agent", "plex_agent", "seerr_agent"] as const) {
    assert.equal(TOOL_PROFILES[profile].some((tool) => WRITE_TOOLS.has(tool)), false, profile);
    assert.equal(isRepairToolProfile(profile), false);
  }
  assert.equal(TOOL_PROFILES.plex_agent.includes("get_plex_library_status"), true);
  assert.equal(TOOL_PROFILES.sonarr_agent.includes("get_sonarr_season_releases"), true);
  assert.equal(TOOL_PROFILES.sonarr_agent.includes("get_sonarr_indexers"), true);
  assert.equal(TOOL_PROFILES.sonarr_agent.includes("get_sonarr_profiles"), true);
  assert.equal(TOOL_PROFILES.sonarr_agent.includes("get_sonarr_logs"), true);
  assert.equal(TOOL_PROFILES.radarr_agent.includes("get_radarr_indexers"), true);
  assert.equal(TOOL_PROFILES.radarr_agent.includes("get_radarr_profiles"), true);
  assert.equal(TOOL_PROFILES.radarr_agent.includes("get_radarr_logs"), true);
});

test("repair profiles expose every write tool once and remain service-scoped", () => {
  const repairProfiles = toolProfileNames().filter(isRepairToolProfile);
  assert.deepEqual(repairProfiles.sort(), ["plex_repair_agent", "radarr_repair_agent", "seerr_request_agent", "sonarr_repair_agent"]);

  const exposedWrites = repairProfiles.flatMap((profile) => TOOL_PROFILES[profile].filter((tool) => WRITE_TOOLS.has(tool)));
  assert.deepEqual(new Set(exposedWrites), WRITE_TOOLS);
  assert.equal(exposedWrites.length, WRITE_TOOLS.size);
  assert.equal(TOOL_PROFILES.sonarr_repair_agent.some((tool) => tool.includes("radarr")), false);
  assert.equal(TOOL_PROFILES.radarr_repair_agent.some((tool) => tool.includes("sonarr")), false);
  assert.deepEqual(TOOL_PROFILES.plex_repair_agent.filter((tool) => WRITE_TOOLS.has(tool)), ["refresh_plex_library_section", "split_plex_movie", "fix_plex_movie_match", "fix_plex_future_added_dates"]);
});
