import { isDeepStrictEqual } from "node:util";
import { RELEASE_FILES, bumpReleaseFiles } from "./bump-release-version.mjs";

const PI_DEPENDENCY = "@earendil-works/pi-coding-agent";
const LOCKFILE_ONLY_PATHS = new Set(["package-lock.json", "frontend/package-lock.json"]);

function isStableUpgrade(before, after) {
  if (!/^\d+\.\d+\.\d+$/.test(before) || !/^\d+\.\d+\.\d+$/.test(after)) return false;
  const previous = before.split(".").map(Number);
  const next = after.split(".").map(Number);
  for (let index = 0; index < previous.length; index++) {
    if (previous[index] !== next[index]) return next[index] > previous[index];
  }
  return false;
}

async function readRepoFile(github, repo, filePath, ref) {
  const { data } = await github.rest.repos.getContent({ ...repo, path: filePath, ref });
  if (data.content) {
    return Buffer.from(data.content, "base64").toString("utf8");
  }
  const { data: blob } = await github.rest.git.getBlob({ ...repo, file_sha: data.sha });
  return Buffer.from(blob.content, "base64").toString("utf8");
}

async function classifyDependabotPr(github, repo, pr) {
  const files = await github.paginate(github.rest.pulls.listFiles, { ...repo, pull_number: pr.number, per_page: 100 });
  if (!files.length) return null;

  if (files.every((file) => LOCKFILE_ONLY_PATHS.has(file.filename))) {
    return { kind: "security" };
  }

  if (files.some((file) => !["package.json", "package-lock.json"].includes(file.filename))) {
    return null;
  }
  if (!files.some((file) => file.filename === "package.json")) {
    return null;
  }

  const before = JSON.parse(await readRepoFile(github, repo, "package.json", pr.base.sha));
  const after = JSON.parse(await readRepoFile(github, repo, "package.json", pr.head.sha));
  const previous = before.dependencies?.[PI_DEPENDENCY];
  const next = after.dependencies?.[PI_DEPENDENCY];
  if (!previous || !next || !isStableUpgrade(previous, next)) return null;

  delete before.dependencies[PI_DEPENDENCY];
  delete after.dependencies[PI_DEPENDENCY];
  if (!isDeepStrictEqual(before, after)) return null;

  return { kind: "pi", previous, next };
}

async function openAutomatedReleasePr({ github, repo, core, baseSha, piVersion }) {
  const currentFiles = Object.fromEntries(
    await Promise.all(
      RELEASE_FILES.map(async (filePath) => [filePath, await readRepoFile(github, repo, filePath, baseSha)]),
    ),
  );
  const bumped = bumpReleaseFiles(currentFiles, { piVersion });
  const branchName = `release/v${bumped.version}`;

  const { data: baseCommit } = await github.rest.git.getCommit({ ...repo, commit_sha: baseSha });
  const treeEntries = await Promise.all(
    Object.entries(bumped.files).map(async ([filePath, content]) => {
      const { data: blob } = await github.rest.git.createBlob({ ...repo, content, encoding: "utf-8" });
      return { path: filePath, mode: "100644", type: "blob", sha: blob.sha };
    }),
  );
  const { data: tree } = await github.rest.git.createTree({
    ...repo,
    base_tree: baseCommit.tree.sha,
    tree: treeEntries,
  });
  const commitMessage = `Release Plex Repairman ${bumped.version}: update Pi Coding Agent SDK to ${piVersion}`;
  const { data: commit } = await github.rest.git.createCommit({
    ...repo,
    message: commitMessage,
    tree: tree.sha,
    parents: [baseSha],
  });
  await github.rest.git.createRef({
    ...repo,
    ref: `refs/heads/${branchName}`,
    sha: commit.sha,
  });
  const { data: releasePr } = await github.rest.pulls.create({
    ...repo,
    title: commitMessage,
    head: branchName,
    base: "master",
    body: [
      `Automated patch release for \`${PI_DEPENDENCY}\` ${piVersion}.`,
      "",
      `- Application version: \`${bumped.previousVersion}\` -> \`${bumped.version}\``,
      `- TrueNAS catalog version: \`${bumped.previousCatalogVersion}\` -> \`${bumped.catalogVersion}\``,
    ].join("\n"),
  });

  core.info(`Opened release PR #${releasePr.number} (${branchName}) and dispatching Container validation`);
  await github.rest.actions.createWorkflowDispatch({
    ...repo,
    workflow_id: "container.yml",
    ref: branchName,
    inputs: { release_pr: String(releasePr.number) },
  });

  return { version: bumped.version, branchName, pullNumber: releasePr.number };
}

export async function mergePiUpdate({ github, context, core }) {
  const run = context.payload.workflow_run;
  const repo = context.repo;
  const repository = `${repo.owner}/${repo.repo}`;
  if (run?.conclusion !== "success" || run.event !== "pull_request" || run.head_repository?.full_name !== repository) return;

  const associated = await github.rest.repos.listPullRequestsAssociatedWithCommit({ ...repo, commit_sha: run.head_sha });
  for (const candidate of associated.data) {
    const { data: pr } = await github.rest.pulls.get({ ...repo, pull_number: candidate.number });
    if (
      pr.state !== "open" ||
      pr.draft ||
      pr.user.login !== "dependabot[bot]" ||
      pr.base.ref !== "master" ||
      pr.head.repo?.full_name !== repository ||
      pr.head.sha !== run.head_sha
    ) {
      continue;
    }

    const classification = await classifyDependabotPr(github, repo, pr);
    if (!classification) continue;

    const { data: result } = await github.rest.pulls.merge({
      ...repo,
      pull_number: pr.number,
      sha: run.head_sha,
      merge_method: "squash",
    });
    if (!result.merged) throw new Error(`Dependabot update #${pr.number} was not merged: ${result.message}`);

    if (classification.kind === "security") {
      core.info(`Merged Dependabot lockfile security update #${pr.number}`);
      await github.rest.actions.createWorkflowDispatch({ ...repo, workflow_id: "container.yml", ref: "master" });
      continue;
    }

    core.info(`Merged Pi update #${pr.number}: ${classification.previous} -> ${classification.next}`);
    if (!result.sha) throw new Error(`Pi update #${pr.number} merge response did not include a commit SHA`);
    await openAutomatedReleasePr({
      github,
      repo,
      core,
      baseSha: result.sha,
      piVersion: classification.next,
    });
  }
}
