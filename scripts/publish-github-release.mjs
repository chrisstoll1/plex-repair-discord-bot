import fs from "node:fs";

export function extractChangelogSection(changelog, version) {
  const normalized = changelog.replace(/\r\n/g, "\n");
  const escaped = version.replaceAll(".", "\\.");
  const start = normalized.match(new RegExp(`^## ${escaped}\\n+`, "m"));
  if (!start || start.index === undefined) return "";
  const rest = normalized.slice(start.index + start[0].length);
  const nextHeading = rest.search(/\n## /);
  return (nextHeading >= 0 ? rest.slice(0, nextHeading) : rest).trim();
}

export function formatReleaseBody({ version, changelog, repository, digest, runUrl }) {
  const notes = extractChangelogSection(changelog, version) || `- Release Plex Repairman ${version}.`;
  const imageRef = digest
    ? `ghcr.io/${repository}:${version}@${digest}`
    : `ghcr.io/${repository}:${version}`;
  const parts = [
    notes,
    "The release passed type checking, automated tests, dependency audits, container smoke tests, and TrueNAS installation checks.",
    `Container image \`${imageRef}\``,
  ];
  if (runUrl) parts.push(`[Successful stable image build](${runUrl})`);
  return `${parts.join("\n\n")}\n`;
}

export async function publishGithubRelease({ github, context, core, version, digest, changelogPath = "CHANGELOG.md" }) {
  const repo = context.repo;
  const tagName = `v${version}`;
  try {
    const { data: existing } = await github.rest.repos.getReleaseByTag({ ...repo, tag: tagName });
    core.info(`GitHub Release ${tagName} already exists (${existing.html_url}); skipping creation.`);
    return { created: false, release: existing };
  } catch (error) {
    if (error?.status !== 404) throw error;
  }

  const changelog = fs.readFileSync(changelogPath, "utf8");
  const repository = `${repo.owner}/${repo.repo}`.toLowerCase();
  const runUrl = context.serverUrl && context.runId
    ? `${context.serverUrl}/${repo.owner}/${repo.repo}/actions/runs/${context.runId}`
    : "";
  const body = formatReleaseBody({ version, changelog, repository, digest, runUrl });

  const { data: release } = await github.rest.repos.createRelease({
    ...repo,
    tag_name: tagName,
    name: `Plex Repairman ${version}`,
    body,
    draft: false,
    prerelease: false,
  });
  core.info(`Published GitHub Release ${tagName}: ${release.html_url}`);
  return { created: true, release };
}
