import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const RELEASE_FILES = [
  "package.json",
  "package-lock.json",
  "frontend/package.json",
  "frontend/package-lock.json",
  "packaging/truenas/ix-dev/community/plex-repairman/app.yaml",
  "packaging/truenas/ix-dev/community/plex-repairman/ix_values.yaml",
  "packaging/truenas/README.md",
  "CHANGELOG.md",
];

const SEMVER_PATTERN = /^(\d+)\.(\d+)\.(\d+)$/;

export function bumpPatchVersion(version) {
  const match = SEMVER_PATTERN.exec(version);
  if (!match) throw new Error(`Invalid semantic version: ${version}`);
  return `${match[1]}.${match[2]}.${Number(match[3]) + 1}`;
}

function detectEol(text) {
  return text.includes("\r\n") ? "\r\n" : "\n";
}

function withEol(text, eol) {
  return eol === "\r\n" ? text.replace(/\r?\n/g, "\r\n") : text.replace(/\r\n/g, "\n");
}

function updatePackageJson(content, version) {
  const eol = detectEol(content);
  const parsed = JSON.parse(content);
  parsed.version = version;
  return withEol(`${JSON.stringify(parsed, null, 2)}\n`, eol);
}

function updatePackageLock(content, version) {
  const eol = detectEol(content);
  const parsed = JSON.parse(content);
  parsed.version = version;
  if (parsed.packages?.[""]) parsed.packages[""].version = version;
  return withEol(`${JSON.stringify(parsed, null, 2)}\n`, eol);
}

function replaceExactlyOnce(content, pattern, replacement, label) {
  const matches = content.match(new RegExp(pattern.source, pattern.flags.includes("g") ? pattern.flags : `${pattern.flags}g`));
  if (!matches || matches.length !== 1) {
    throw new Error(`Expected exactly one match for ${label}, found ${matches?.length ?? 0}`);
  }
  return content.replace(pattern, replacement);
}

function updateAppYaml(content, version, catalogVersion) {
  const withAppVersion = replaceExactlyOnce(
    content,
    /^(app_version:\s*)['"]?\d+\.\d+\.\d+['"]?$/m,
    `$1${version}`,
    "app_version in app.yaml",
  );
  return replaceExactlyOnce(
    withAppVersion,
    /^(version:\s*)['"]?\d+\.\d+\.\d+['"]?$/m,
    `$1${catalogVersion}`,
    "version in app.yaml",
  );
}

function updateIxValuesYaml(content, version) {
  return replaceExactlyOnce(
    content,
    /(repository:\s*ghcr\.io\/chrisstoll1\/plex-repair-discord-bot\r?\n\s*tag:\s*)['"]?\d+\.\d+\.\d+['"]?/,
    `$1${version}`,
    "image tag in ix_values.yaml",
  );
}

function updateTruenasReadme(content, previousVersion, nextVersion, previousCatalogVersion, nextCatalogVersion) {
  const escapedPrev = previousVersion.replaceAll(".", "\\.");
  const escapedPrevCatalog = previousCatalogVersion.replaceAll(".", "\\.");
  let updated = replaceExactlyOnce(
    content,
    new RegExp(`image \\*\\*${escapedPrev}\\*\\* as catalog version \\*\\*${escapedPrevCatalog}\\*\\*`),
    `image **${nextVersion}** as catalog version **${nextCatalogVersion}**`,
    "catalog version summary in packaging/truenas/README.md",
  );
  updated = replaceExactlyOnce(
    updated,
    new RegExp(`Git tag \\*\\*v${escapedPrev}\\*\\*`),
    `Git tag **v${nextVersion}**`,
    "Git tag instruction in packaging/truenas/README.md",
  );
  updated = replaceExactlyOnce(
    updated,
    new RegExp(`truenas-submission-${escapedPrev}`),
    `truenas-submission-${nextVersion}`,
    "submission output path in packaging/truenas/README.md",
  );
  return updated;
}

function updateChangelog(content, version, entries) {
  const eol = detectEol(content);
  const normalized = content.replace(/\r\n/g, "\n");
  const heading = `## ${version}`;
  if (normalized.includes(`\n${heading}\n`)) return content;
  const bullets = entries.map((entry) => (entry.startsWith("- ") ? entry : `- ${entry}`)).join("\n");
  const section = `${heading}\n\n${bullets}\n\n`;
  const updated = replaceExactlyOnce(normalized, /^(# Changelog\n\n)/, `$1${section}`, "Changelog header");
  return withEol(updated, eol);
}

export function bumpReleaseFiles(files, options = {}) {
  const rootPkg = JSON.parse(files["package.json"]);
  const previousVersion = rootPkg.version;
  const version = options.version ?? bumpPatchVersion(previousVersion);
  if (!SEMVER_PATTERN.test(version)) throw new Error(`Invalid target version: ${version}`);

  const appYaml = files["packaging/truenas/ix-dev/community/plex-repairman/app.yaml"];
  const catalogMatch = /^version:\s*['"]?(\d+\.\d+\.\d+)['"]?$/m.exec(appYaml);
  if (!catalogMatch) throw new Error("Could not find catalog version in app.yaml");
  const previousCatalogVersion = catalogMatch[1];
  const catalogVersion = options.catalogVersion ?? bumpPatchVersion(previousCatalogVersion);
  if (!SEMVER_PATTERN.test(catalogVersion)) throw new Error(`Invalid target catalog version: ${catalogVersion}`);

  const changelogEntries = options.changelogEntries?.length
    ? options.changelogEntries
    : options.piVersion
      ? [`Update the Pi Coding Agent SDK to ${options.piVersion}.`]
      : [`Release Plex Repairman ${version}.`];

  const updated = {
    "package.json": updatePackageJson(files["package.json"], version),
    "package-lock.json": updatePackageLock(files["package-lock.json"], version),
    "frontend/package.json": updatePackageJson(files["frontend/package.json"], version),
    "frontend/package-lock.json": updatePackageLock(files["frontend/package-lock.json"], version),
    "packaging/truenas/ix-dev/community/plex-repairman/app.yaml": updateAppYaml(appYaml, version, catalogVersion),
    "packaging/truenas/ix-dev/community/plex-repairman/ix_values.yaml": updateIxValuesYaml(
      files["packaging/truenas/ix-dev/community/plex-repairman/ix_values.yaml"],
      version,
    ),
    "packaging/truenas/README.md": updateTruenasReadme(
      files["packaging/truenas/README.md"],
      previousVersion,
      version,
      previousCatalogVersion,
      catalogVersion,
    ),
    "CHANGELOG.md": updateChangelog(files["CHANGELOG.md"], version, changelogEntries),
  };

  return { previousVersion, version, previousCatalogVersion, catalogVersion, files: updated };
}

export function bumpReleaseInDirectory(rootDir, options = {}) {
  const inputFiles = Object.fromEntries(
    RELEASE_FILES.map((relativePath) => [relativePath, fs.readFileSync(path.join(rootDir, relativePath), "utf8")]),
  );
  const result = bumpReleaseFiles(inputFiles, options);
  for (const [relativePath, content] of Object.entries(result.files)) {
    fs.writeFileSync(path.join(rootDir, relativePath), content, "utf8");
  }
  return result;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  const getArg = (flag) => {
    const index = args.indexOf(flag);
    return index >= 0 ? args[index + 1] : undefined;
  };
  const changelogEntries = [];
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--entry" && args[i + 1]) {
      changelogEntries.push(args[i + 1]);
      i++;
    }
  }
  const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const result = bumpReleaseInDirectory(rootDir, {
    version: getArg("--version"),
    catalogVersion: getArg("--catalog-version"),
    piVersion: getArg("--pi-version"),
    changelogEntries,
  });
  console.log(
    JSON.stringify({
      previousVersion: result.previousVersion,
      version: result.version,
      previousCatalogVersion: result.previousCatalogVersion,
      catalogVersion: result.catalogVersion,
    }),
  );
}
