import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { bumpPatchVersion, bumpReleaseFiles, RELEASE_FILES } from "../scripts/bump-release-version.mjs";
import { finalizePiRelease } from "../scripts/finalize-pi-release.mjs";
import { mergePiUpdate } from "../scripts/merge-pi-update.mjs";
import { extractChangelogSection, formatReleaseBody, publishGithubRelease } from "../scripts/publish-github-release.mjs";

function sampleReleaseFiles(appVersion = "0.2.5", catalogVersion = "1.0.4", piVersion = "1.6.0") {
  return {
    "package.json": `${JSON.stringify({
      name: "plex-repairman",
      version: appVersion,
      scripts: { postinstall: "safety-check" },
      dependencies: { "@earendil-works/pi-coding-agent": piVersion, other: "1.0.0" },
    }, null, 2)}\n`,
    "package-lock.json": `${JSON.stringify({
      name: "plex-repairman",
      version: appVersion,
      packages: { "": { name: "plex-repairman", version: appVersion } },
    }, null, 2)}\n`,
    "frontend/package.json": `${JSON.stringify({ name: "plex-repairman-frontend", version: appVersion }, null, 2)}\n`,
    "frontend/package-lock.json": `${JSON.stringify({
      name: "plex-repairman-frontend",
      version: appVersion,
      packages: { "": { name: "plex-repairman-frontend", version: appVersion } },
    }, null, 2)}\n`,
    "packaging/truenas/ix-dev/community/plex-repairman/app.yaml": `app_version: ${appVersion}\nname: plex-repairman\nversion: ${catalogVersion}\n`,
    "packaging/truenas/ix-dev/community/plex-repairman/ix_values.yaml": `images:\n  image:\n    repository: ghcr.io/chrisstoll1/plex-repair-discord-bot\n    tag: ${appVersion}\n`,
    "packaging/truenas/README.md": [
      `This source targets image **${appVersion}** as catalog version **${catalogVersion}**.`,
      `2. Create the Git tag **v${appVersion}** on the reviewed master commit.`,
      `node scripts/prepare-truenas-release.mjs --output .agent-local/truenas-submission-${appVersion}`,
    ].join("\n"),
    "CHANGELOG.md": `# Changelog\n\n## ${appVersion}\n\n- Previous release.\n`,
  };
}

function fixture() {
  const repository = "owner/bot";
  const pr = {
    number: 12,
    state: "open",
    draft: false,
    user: { login: "dependabot[bot]" },
    base: { ref: "master", sha: "base" },
    head: { sha: "validated", repo: { full_name: repository } },
  };
  const run = {
    conclusion: "success",
    event: "pull_request",
    head_sha: "validated",
    head_repository: { full_name: repository },
  };
  const before = {
    name: "plex-repairman",
    version: "0.2.5",
    scripts: { postinstall: "safety-check" },
    dependencies: { "@earendil-works/pi-coding-agent": "1.5.0", other: "1.0.0" },
  };
  const after = structuredClone(before);
  after.dependencies["@earendil-works/pi-coding-agent"] = "1.6.0";
  const mergedFiles = sampleReleaseFiles("0.2.5", "1.0.4", "1.6.0");
  const files = [{ filename: "package.json" }, { filename: "package-lock.json" }];
  const merges: unknown[] = [];
  const dispatches: unknown[] = [];
  const createdRefs: unknown[] = [];
  const createdPrs: unknown[] = [];
  const createdBlobs = new Map<string, string>();
  let blobIndex = 0;

  const github = {
    paginate: async () => files,
    rest: {
      repos: {
        listPullRequestsAssociatedWithCommit: async () => ({ data: [pr] }),
        getContent: async ({ path: filePath, ref }: { path: string; ref: string }) => {
          if (ref === "base" && filePath === "package.json") {
            return { data: { content: Buffer.from(JSON.stringify(before)).toString("base64") } };
          }
          if (ref === "validated" && filePath === "package.json") {
            return { data: { content: Buffer.from(JSON.stringify(after)).toString("base64") } };
          }
          if (ref === "merged-sha" && filePath in mergedFiles) {
            return { data: { content: Buffer.from(mergedFiles[filePath as keyof typeof mergedFiles]).toString("base64") } };
          }
          throw new Error(`Unexpected getContent(${filePath}, ${ref})`);
        },
      },
      git: {
        getCommit: async () => ({ data: { tree: { sha: "base-tree-sha" } } }),
        createBlob: async ({ content }: { content: string }) => {
          const sha = `blob-${++blobIndex}`;
          createdBlobs.set(sha, content);
          return { data: { sha } };
        },
        createTree: async () => ({ data: { sha: "new-tree-sha" } }),
        createCommit: async () => ({ data: { sha: "release-commit-sha" } }),
        createRef: async (input: unknown) => {
          createdRefs.push(input);
          return { data: {} };
        },
      },
      pulls: {
        get: async () => ({ data: pr }),
        listFiles: () => undefined,
        merge: async (input: unknown) => {
          merges.push(input);
          return { data: { merged: true, sha: "merged-sha" } };
        },
        create: async (input: unknown) => {
          createdPrs.push(input);
          return { data: { number: 99 } };
        },
      },
      actions: {
        createWorkflowDispatch: async (input: unknown) => {
          dispatches.push(input);
        },
      },
    },
  };
  const input = {
    github,
    context: { repo: { owner: "owner", repo: "bot" }, payload: { workflow_run: run } },
    core: { info: () => undefined },
  };
  return { input, pr, run, before, after, files, merges, dispatches, createdRefs, createdPrs, createdBlobs };
}

test("successful Pi-only validation merges, opens a patch release PR, and dispatches Container validation", async () => {
  const f = fixture();
  await mergePiUpdate(f.input);
  assert.deepEqual(f.merges, [{ owner: "owner", repo: "bot", pull_number: 12, sha: "validated", merge_method: "squash" }]);
  assert.deepEqual(f.createdRefs, [{ owner: "owner", repo: "bot", ref: "refs/heads/release/v0.2.6", sha: "release-commit-sha" }]);
  assert.equal(f.createdPrs.length, 1);
  assert.equal((f.createdPrs[0] as { head: string }).head, "release/v0.2.6");
  assert.deepEqual(f.dispatches, [
    { owner: "owner", repo: "bot", workflow_id: "container.yml", ref: "release/v0.2.6", inputs: { release_pr: "99" } },
  ]);
  assert.equal(f.createdBlobs.size, RELEASE_FILES.length);
});

test("lockfile-only Dependabot security updates merge and refresh master image without cutting a release PR", async () => {
  const f = fixture();
  f.files.splice(0, f.files.length, { filename: "package-lock.json" });
  await mergePiUpdate(f.input);
  assert.deepEqual(f.merges, [{ owner: "owner", repo: "bot", pull_number: 12, sha: "validated", merge_method: "squash" }]);
  assert.deepEqual(f.createdPrs, []);
  assert.deepEqual(f.dispatches, [{ owner: "owner", repo: "bot", workflow_id: "container.yml", ref: "master" }]);
});

test("failed, stale, forked, manual and mixed dependency updates never merge or publish", async () => {
  const cases = [
    (f: ReturnType<typeof fixture>) => { f.run.conclusion = "failure"; },
    (f: ReturnType<typeof fixture>) => { f.run.event = "push"; },
    (f: ReturnType<typeof fixture>) => { f.run.head_repository.full_name = "other/fork"; },
    (f: ReturnType<typeof fixture>) => { f.pr.head.repo.full_name = "other/fork"; },
    (f: ReturnType<typeof fixture>) => { f.pr.user.login = "human"; },
    (f: ReturnType<typeof fixture>) => { f.pr.head.sha = "changed-after-validation"; },
    (f: ReturnType<typeof fixture>) => { f.pr.base.ref = "other"; },
    (f: ReturnType<typeof fixture>) => { f.pr.draft = true; },
    (f: ReturnType<typeof fixture>) => { f.pr.state = "closed"; },
    (f: ReturnType<typeof fixture>) => { f.files.push({ filename: "scripts/patch-pi-streaming.mjs" }); },
    (f: ReturnType<typeof fixture>) => { f.after.scripts.postinstall = "changed-command"; },
    (f: ReturnType<typeof fixture>) => { f.after.dependencies.other = "2.0.0"; },
    (f: ReturnType<typeof fixture>) => { f.after.dependencies["@earendil-works/pi-coding-agent"] = "1.5.0"; },
    (f: ReturnType<typeof fixture>) => { f.after.dependencies["@earendil-works/pi-coding-agent"] = "1.4.0"; },
    (f: ReturnType<typeof fixture>) => { f.after.dependencies["@earendil-works/pi-coding-agent"] = "1.6.0-beta.1"; },
  ];
  for (const change of cases) {
    const f = fixture();
    change(f);
    await mergePiUpdate(f.input);
    assert.deepEqual(f.merges, []);
    assert.deepEqual(f.createdPrs, []);
    assert.deepEqual(f.dispatches, []);
  }
});

test("a rejected merge cannot publish a release", async () => {
  const f = fixture();
  f.input.github.rest.pulls.merge = async () => { throw new Error("Required build check has not passed"); };
  await assert.rejects(mergePiUpdate(f.input), /Required build/);
  assert.deepEqual(f.createdPrs, []);
  assert.deepEqual(f.dispatches, []);
});

test("an unsuccessful merge response cannot publish a release", async () => {
  const f = fixture();
  f.input.github.rest.pulls.merge = async () => ({ data: { merged: false, sha: "" } });
  await assert.rejects(mergePiUpdate(f.input), /was not merged/);
  assert.deepEqual(f.createdPrs, []);
  assert.deepEqual(f.dispatches, []);
});

test("bumpReleaseFiles updates application, frontend, lockfiles, TrueNAS catalog and changelog consistently", () => {
  assert.equal(bumpPatchVersion("0.2.5"), "0.2.6");
  const result = bumpReleaseFiles(sampleReleaseFiles("0.2.5", "1.0.4", "1.12.0"), { piVersion: "1.12.0" });
  assert.equal(result.version, "0.2.6");
  assert.equal(result.catalogVersion, "1.0.5");
  assert.equal(JSON.parse(result.files["package.json"]).version, "0.2.6");
  assert.equal(JSON.parse(result.files["package-lock.json"]).packages[""].version, "0.2.6");
  assert.equal(JSON.parse(result.files["frontend/package.json"]).version, "0.2.6");
  assert.equal(JSON.parse(result.files["frontend/package-lock.json"]).packages[""].version, "0.2.6");
  assert.match(result.files["packaging/truenas/ix-dev/community/plex-repairman/app.yaml"], /app_version: 0\.2\.6/);
  assert.match(result.files["packaging/truenas/ix-dev/community/plex-repairman/app.yaml"], /version: 1\.0\.5/);
  assert.match(result.files["packaging/truenas/ix-dev/community/plex-repairman/ix_values.yaml"], /tag: 0\.2\.6/);
  assert.match(result.files["packaging/truenas/README.md"], /image \*\*0\.2\.6\*\* as catalog version \*\*1\.0\.5\*\*/);
  assert.match(result.files["packaging/truenas/README.md"], /Git tag \*\*v0\.2\.6\*\*/);
  assert.match(result.files["packaging/truenas/README.md"], /truenas-submission-0\.2\.6/);
  assert.equal(
    extractChangelogSection(result.files["CHANGELOG.md"], "0.2.6"),
    "- Update the Pi Coding Agent SDK to 1.12.0.",
  );
});

test("finalizePiRelease validates the release PR, retries transient merge errors, tags master and cleans up the branch", async () => {
  let mergeAttempts = 0;
  const refs: unknown[] = [];
  const deleted: unknown[] = [];
  const github = {
    paginate: async () => RELEASE_FILES.map((filename) => ({ filename })),
    rest: {
      pulls: {
        get: async () => ({
          data: {
            number: 99,
            state: "open",
            draft: false,
            base: { ref: "master" },
            head: { ref: "release/v0.2.6", sha: "head-sha", repo: { full_name: "owner/bot" } },
          },
        }),
        listFiles: () => undefined,
        merge: async () => {
          mergeAttempts++;
          if (mergeAttempts === 1) throw Object.assign(new Error("Pending check"), { status: 405 });
          return { data: { merged: true, sha: "master-release-sha" } };
        },
      },
      repos: {
        getContent: async () => ({ data: { content: Buffer.from(JSON.stringify({ version: "0.2.6" })).toString("base64") } }),
      },
      git: {
        createRef: async (input: unknown) => { refs.push(input); },
        deleteRef: async (input: unknown) => { deleted.push(input); },
      },
    },
  };
  const result = await finalizePiRelease({
    github,
    context: { repo: { owner: "owner", repo: "bot" }, sha: "head-sha" },
    core: { info: () => undefined, warning: () => undefined },
    pullNumber: "99",
    retryOptions: { maxAttempts: 3, delayMs: 1 },
  });
  assert.equal(mergeAttempts, 2);
  assert.deepEqual(result, { version: "0.2.6", tagName: "v0.2.6", releaseSha: "master-release-sha" });
  assert.deepEqual(refs, [{ owner: "owner", repo: "bot", ref: "refs/tags/v0.2.6", sha: "master-release-sha" }]);
  assert.deepEqual(deleted, [{ owner: "owner", repo: "bot", ref: "heads/release/v0.2.6" }]);
});

test("finalizePiRelease rejects unexpected files or mismatched release branches", async () => {
  const github = {
    paginate: async () => [{ filename: "package.json" }, { filename: "src/main.ts" }],
    rest: {
      pulls: {
        get: async () => ({
          data: {
            number: 99,
            state: "open",
            draft: false,
            base: { ref: "master" },
            head: { ref: "release/v0.2.6", sha: "head-sha", repo: { full_name: "owner/bot" } },
          },
        }),
        listFiles: () => undefined,
        merge: async () => { throw new Error("should not merge"); },
      },
      repos: {
        getContent: async () => ({ data: { content: Buffer.from(JSON.stringify({ version: "0.2.6" })).toString("base64") } }),
      },
      git: { createRef: async () => undefined, deleteRef: async () => undefined },
    },
  };
  await assert.rejects(
    finalizePiRelease({
      github,
      context: { repo: { owner: "owner", repo: "bot" }, sha: "head-sha" },
      core: { info: () => undefined },
      pullNumber: "99",
    }),
    /unexpected files/,
  );
});

test("publishGithubRelease creates a release from CHANGELOG notes and skips existing releases", async (t) => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "repairman-release-notes-"));
  t.after(() => fs.rmSync(tempDir, { recursive: true, force: true }));
  const changelogPath = path.join(tempDir, "CHANGELOG.md");
  fs.writeFileSync(
    changelogPath,
    "# Changelog\n\n## 0.2.6\n\n- Update the Pi Coding Agent SDK to 1.12.0.\n- Automate GitHub Releases.\n\n## 0.2.5\n\n- Earlier.\n",
  );

  const body = formatReleaseBody({
    version: "0.2.6",
    changelog: fs.readFileSync(changelogPath, "utf8"),
    repository: "chrisstoll1/plex-repair-discord-bot",
    digest: "sha256:abc123",
    runUrl: "https://github.com/chrisstoll1/plex-repair-discord-bot/actions/runs/42",
  });
  assert.match(body, /Update the Pi Coding Agent SDK to 1\.12\.0\./);
  assert.match(body, /Automate GitHub Releases\./);
  assert.doesNotMatch(body, /Earlier\./);
  assert.match(body, /ghcr\.io\/chrisstoll1\/plex-repair-discord-bot:0\.2\.6@sha256:abc123/);
  assert.match(body, /actions\/runs\/42/);

  const created: unknown[] = [];
  let exists = false;
  const github = {
    rest: {
      repos: {
        getReleaseByTag: async () => {
          if (!exists) throw Object.assign(new Error("Not Found"), { status: 404 });
          return { data: { html_url: "https://github.com/owner/bot/releases/tag/v0.2.6" } };
        },
        createRelease: async (input: unknown) => {
          exists = true;
          created.push(input);
          return { data: { html_url: "https://github.com/owner/bot/releases/tag/v0.2.6" } };
        },
      },
    },
  };
  const ctx = {
    repo: { owner: "owner", repo: "bot" },
    serverUrl: "https://github.com",
    runId: 42,
  };
  const first = await publishGithubRelease({
    github,
    context: ctx,
    core: { info: () => undefined },
    version: "0.2.6",
    digest: "sha256:abc123",
    changelogPath,
  });
  assert.equal(first.created, true);
  assert.equal(created.length, 1);

  const second = await publishGithubRelease({
    github,
    context: ctx,
    core: { info: () => undefined },
    version: "0.2.6",
    digest: "sha256:abc123",
    changelogPath,
  });
  assert.equal(second.created, false);
  assert.equal(created.length, 1);
});
