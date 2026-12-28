import { RELEASE_FILES } from "./bump-release-version.mjs";

const ALLOWED_RELEASE_FILES = new Set(RELEASE_FILES);

async function sleep(ms) {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

async function mergeWithRetry(github, params, { maxAttempts = 5, delayMs = 3000 } = {}) {
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await github.rest.pulls.merge(params);
    } catch (error) {
      const retryable = [405, 409, 422].includes(error?.status);
      if (!retryable || attempt === maxAttempts) throw error;
      await sleep(delayMs);
    }
  }
}

export async function finalizePiRelease({ github, context, core, pullNumber, retryOptions }) {
  const repo = context.repo;
  const repository = `${repo.owner}/${repo.repo}`;
  const prNumber = Number(pullNumber);
  if (!Number.isInteger(prNumber) || prNumber <= 0) {
    throw new Error(`Invalid release pull request number: ${pullNumber}`);
  }

  const { data: pr } = await github.rest.pulls.get({ ...repo, pull_number: prNumber });
  if (
    pr.state !== "open" ||
    pr.draft ||
    pr.base.ref !== "master" ||
    pr.head.repo?.full_name !== repository ||
    pr.head.sha !== context.sha
  ) {
    throw new Error(`Release PR #${prNumber} does not match the validated workflow commit ${context.sha}`);
  }

  const { data: pkgFile } = await github.rest.repos.getContent({ ...repo, path: "package.json", ref: pr.head.sha });
  const version = JSON.parse(Buffer.from(pkgFile.content, "base64").toString("utf8")).version;
  if (!/^\d+\.\d+\.\d+$/.test(version)) {
    throw new Error(`Release PR #${prNumber} has invalid version ${version}`);
  }
  const expectedBranch = `release/v${version}`;
  if (pr.head.ref !== expectedBranch) {
    throw new Error(`Release PR #${prNumber} head branch ${pr.head.ref} does not match ${expectedBranch}`);
  }

  const files = await github.paginate(github.rest.pulls.listFiles, { ...repo, pull_number: prNumber, per_page: 100 });
  if (!files.length || files.some((file) => !ALLOWED_RELEASE_FILES.has(file.filename))) {
    throw new Error(`Release PR #${prNumber} contains unexpected files`);
  }

  const { data: mergeResult } = await mergeWithRetry(
    github,
    { ...repo, pull_number: prNumber, sha: context.sha, merge_method: "squash" },
    retryOptions,
  );
  if (!mergeResult.merged || !mergeResult.sha) {
    throw new Error(`Release PR #${prNumber} was not merged: ${mergeResult.message ?? "unknown reason"}`);
  }

  const tagName = `v${version}`;
  await github.rest.git.createRef({ ...repo, ref: `refs/tags/${tagName}`, sha: mergeResult.sha });
  core.info(`Merged release PR #${prNumber} (${mergeResult.sha}) and created tag ${tagName}`);

  try {
    await github.rest.git.deleteRef({ ...repo, ref: `heads/${expectedBranch}` });
  } catch (error) {
    core.warning?.(`Could not delete branch ${expectedBranch}: ${error?.message ?? error}`);
  }

  return { version, tagName, releaseSha: mergeResult.sha };
}
