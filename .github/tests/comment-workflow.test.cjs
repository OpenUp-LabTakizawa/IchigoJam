const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');

const workflow = fs.readFileSync(
  path.join(__dirname, '../workflows/comment.yml'), 'utf8',
);
// Execute the actual github-script block, not a duplicated implementation.
const script = workflow.match(/      - name: 💬 Add a comment[\s\S]*?          script: \|\n([\s\S]+)$/)[1]
  .split('\n').map(line => line.slice(12)).join('\n');
const execute = new (Object.getPrototypeOf(async function () {}).constructor)(
  'github', 'context', 'require', 'process', 'core', script,
);
const repository = 'example/project';
const marker = `<!-- generated-comment [Commitlint](https://github.com/${repository}/.github/workflows/commitlint.yml) -->`;
const titleMarker = marker.replace('[Commitlint]', '[Lint-Title]');
const pr = {
  number: 42,
  head: { ref: 'feature', sha: 'current-head', repo: { id: 123 } },
};
const bot = { login: 'github-actions[bot]', type: 'Bot' };
const prior = { id: 80, user: bot, body: `# ❌ Commitlint Failed\n${marker}` };

async function run({
  pullRequests = [pr], comments = [], conclusion = 'failure',
  artifactNumber = '42\n', comment = `new result\n${marker}\n`,
  workflowName = '📝 Check Conventional Commit',
  workflowPath = '.github/workflows/commitlint.yml',
} = {}) {
  const operations = [];
  const listPulls = Symbol('pulls.list');
  const listComments = async () => ({ data: comments.slice(0, 30) });
  const github = {
    paginate: async (method, params) => {
      if (method === listPulls) {
        assert.equal(params.head, 'contributor:feature');
        assert.equal(params.state, 'open');
        return pullRequests;
      }
      assert.equal(method, listComments);
      assert.equal(params.issue_number, 42);
      return comments;
    },
    rest: {
      pulls: { list: listPulls },
      issues: {
        listComments,
        createComment: async params => operations.push(['create', Number(params.issue_number), params.body]),
        updateComment: async params => operations.push(['update', params.comment_id, params.body]),
        deleteComment: async params => operations.push(['delete', params.comment_id]),
      },
    },
  };
  const context = {
    repo: { owner: 'example', repo: 'project' },
    payload: {
      workflow_run: {
        name: workflowName, path: workflowPath, conclusion,
        head_repository: { id: 123, owner: { login: 'contributor' } },
        head_branch: 'feature', head_sha: 'current-head', pull_requests: [],
      },
    },
  };
  const fakeRequire = name => {
    assert.equal(name, 'fs');
    return {
      readFileSync: file => {
        if (file === 'pr_number/pr_number.txt') return artifactNumber;
        if (file === 'comment/comment.txt') return comment;
        throw Error(`Unexpected artifact: ${file}`);
      },
    };
  };
  await execute(github, context, fakeRequire, {
    env: { CONCLUSION: conclusion, WORKFLOW_NAME: workflowName, TITLE: '# ❌ Commitlint Failed', PR_NUMBER: artifactNumber.trim(), COMMENT: comment },
  }, { info() {}, warning() {} });
  return operations;
}

test('creates a failure comment for the uniquely matched current fork PR', async () => {
  assert.deepEqual(await run(), [['create', 42, `new result\n${marker}\n`]]);
});
test('updates an existing failure comment after a successful run', async () => {
  const unrelated = Array.from({ length: 31 }, (_, id) => ({ id, user: bot, body: 'unrelated' }));
  assert.deepEqual(await run({ conclusion: 'success', comments: [...unrelated, prior] }),
    [['update', 80, `new result\n${marker}\n`]]);
});
test('updates a previous success rather than leaving stale comments', async () => {
  assert.deepEqual(await run({ comments: [{ ...prior, body: `# ✅ Commitlint Passed\n${marker}` }] }),
    [['update', 80, `new result\n${marker}\n`]]);
});
test('does not create a comment for a successful run without a previous comment', async () => {
  assert.deepEqual(await run({ conclusion: 'success' }), []);
});
test('does not edit a human or another bot comment with the same marker', async () => {
  assert.deepEqual(await run({ conclusion: 'success', comments: [
    { ...prior, user: { login: 'human', type: 'User' } },
    { ...prior, user: { login: 'other[bot]', type: 'Bot' } },
  ] }), []);
});
test('does not confuse title lint and commit lint comments', async () => {
  const comment = `title result\n${titleMarker}\n`;
  assert.deepEqual(await run({
    workflowName: '✨ Check Conventional Commit Title',
    workflowPath: '.github/workflows/pull-request-title-lint.yml',
    comments: [prior, { ...prior, id: 81, body: titleMarker }], comment,
  }), [['update', 81, comment]]);
});
test('skips stale head and closed PRs', async () => {
  assert.deepEqual(await run({ pullRequests: [{ ...pr, head: { ...pr.head, sha: 'newer-head' } }] }), []);
  assert.deepEqual(await run({ pullRequests: [] }), []);
});
test('skips a different head repository, ambiguous PR or wrong artifact number', async () => {
  assert.deepEqual(await run({ pullRequests: [{ ...pr, head: { ...pr.head, repo: { id: 555 } } }] }), []);
  assert.deepEqual(await run({ pullRequests: [pr, { ...pr, number: 43 }] }), []);
  assert.deepEqual(await run({ artifactNumber: '43\n' }), []);
});
test('skips an unrelated workflow or mismatched result marker', async () => {
  assert.deepEqual(await run({ workflowPath: '.github/workflows/test.yml' }), []);
  assert.deepEqual(await run({ comment: titleMarker }), []);
});
