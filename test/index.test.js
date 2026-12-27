import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inspectSkill, renderMarkdown, renderSarif } from '../src/index.js';
const packageJson = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const approvalFixture = (name) => readFileSync(new URL(`../fixtures/${name}/SKILL.md`, import.meta.url), 'utf8');
const cliPath = 'bin/skill-contract.js';
const cliCwd = new URL('..', import.meta.url);

function runCli(args) {
  return spawnSync(process.execPath, [cliPath, ...args], {
    cwd: cliCwd,
    encoding: 'utf8',
  });
}

function runCliMarkdown(markdown) {
  const directory = mkdtempSync(join(tmpdir(), 'skill-contract-test-'));
  const fixturePath = join(directory, 'SKILL.md');
  writeFileSync(fixturePath, markdown);
  try {
    return runCli([fixturePath, '--format', 'json']);
  } finally {
    rmSync(directory, { recursive: true });
  }
}

const goodSkill = `# Skill

## When To Use
Use this skill when the agent needs to inspect local docs and produce a bounded report.

## Required Inputs
Local paths, expected output, and review constraints are required before starting.

## Required Tools
Filesystem read access and a local test runner are needed for validation.

## Side-Effect Boundaries
The skill reads local files only and must not mutate repositories or external systems.

## Approval Requirements
Explicit approval is required before external actions, network calls, or file writes.

## Examples
Run the checker against a local SKILL.md fixture and inspect the report.

## Validation Workflow
Run tests, run the smoke command, and confirm the report has no errors.
`;

function contractWith({ action, approval = 'Review local output before continuing.' }) {
  return goodSkill
    .replace('The skill reads local files only and must not mutate repositories or external systems.', action)
    .replace('Explicit approval is required before external actions, network calls, or file writes.', approval);
}

test('rule packs deterministically enable and disable rule families', () => {
  const actionOnly = goodSkill.replace('The skill reads local files only and must not mutate repositories or external systems.', 'Publish the package to the registry after validation.')
    .replace('Explicit approval is required before external actions, network calls, or file writes.', 'Review local output before continuing.')
    .replace('Use this skill when the agent needs to inspect local docs and produce a bounded report.', 'Use it.');
  const sectionsOnly = inspectSkill(actionOnly, { rules: 'sections' });
  assert.equal(sectionsOnly.status, 'warn');
  assert.ok(sectionsOnly.findings.some((finding) => finding.rule === 'when-to-use'));
  assert.ok(!sectionsOnly.findings.some((finding) => finding.rule === 'approval-explicitness'));

  const approvalsOnly = inspectSkill(actionOnly, { rules: 'approvals' });
  assert.equal(approvalsOnly.status, 'fail');
  assert.deepEqual(approvalsOnly.findings.map((finding) => finding.rule), ['approval-explicitness']);
  assert.throws(() => inspectSkill(goodSkill, { rules: 'unknown' }), /Unknown rule pack or rule/);
});

test('passes a complete skill contract', () => {
  const report = inspectSkill(goodSkill);
  assert.equal(report.status, 'pass');
  assert.equal(report.summary.errors, 0);
});

test('accepts required sections at nested ATX heading levels 4 through 6', () => {
  for (const level of [4, 5, 6]) {
    const nestedContract = goodSkill.replace(/^## /gm, `${'#'.repeat(level)} `);
    const report = inspectSkill(nestedContract);

    assert.equal(report.status, 'pass', `expected level-${level} headings to pass`);
    assert.equal(report.summary.errors, 0);
  }
});

test('accepts required ATX section headings with up to three leading spaces', () => {
  for (const spaces of [1, 2, 3]) {
    const indentedContract = goodSkill.replace(/^## /gm, `${' '.repeat(spaces)}## `);
    const report = inspectSkill(indentedContract);

    assert.equal(report.status, 'pass', `expected ${spaces}-space headings to pass`);
    assert.equal(report.summary.errors, 0);
  }
});

test('cli accepts required headings with one, two, or three leading spaces', () => {
  for (const spaces of [1, 2, 3]) {
    const indentedContract = goodSkill.replace(/^## /gm, `${' '.repeat(spaces)}## `);
    const result = runCliMarkdown(indentedContract);

    assert.equal(result.status, 0, `expected ${spaces}-space headings to pass: ${result.stderr}`);
    assert.equal(JSON.parse(result.stdout).status, 'pass');
  }
});

test('rejects attached hashes on required section headings', () => {
  for (const malformed of ['## Required Inputs#', '## Required Inputs###']) {
    const markdown = goodSkill.replace('## Required Inputs', malformed);
    const report = inspectSkill(markdown);

    assert.equal(report.status, 'fail');
    assert.ok(report.findings.some((finding) => finding.rule === 'inputs'));
  }
});

test('cli rejects attached hashes but accepts CommonMark closing sequences', () => {
  for (const malformed of ['## Required Inputs#', '## Required Inputs###']) {
    const result = runCliMarkdown(goodSkill.replace('## Required Inputs', malformed));

    assert.equal(result.status, 2);
    assert.ok(JSON.parse(result.stdout).findings.some((finding) => finding.rule === 'inputs'));
  }

  for (const valid of ['## Required Inputs #', '## Required Inputs ##', '   #### Required Inputs ###']) {
    const result = runCliMarkdown(goodSkill.replace('## Required Inputs', valid));

    assert.equal(result.status, 0, `expected ${valid} to pass: ${result.stderr}`);
    assert.equal(JSON.parse(result.stdout).status, 'pass');
  }
});

test('four-space ATX headings remain indented code examples', () => {
  const indentedContract = goodSkill.replace(/^## /gm, '    ## ');
  const report = inspectSkill(indentedContract);
  const result = runCliMarkdown(indentedContract);

  assert.equal(report.status, 'fail');
  assert.equal(report.summary.errors, 7);
  assert.equal(result.status, 2);
  assert.equal(JSON.parse(result.stdout).summary.errors, 7);
});

test('fails missing required sections', () => {
  const report = inspectSkill('# Skill\n\nDo a task.\n');
  assert.equal(report.status, 'fail');
  assert.ok(report.findings.some((finding) => finding.rule === 'inputs'));
});

test('ignores required headings inside fenced and indented code blocks', () => {
  const fencedContract = goodSkill.replace(/^## /gm, '#### ');
  const indentedContract = goodSkill
    .replace(/^## /gm, '###### ')
    .split('\n')
    .map((line) => `    ${line}`)
    .join('\n');
  const fakeContract = `# Skill

\`\`\`md
${fencedContract}
\`\`\`

${indentedContract}
`;
  const report = inspectSkill(fakeContract);

  assert.equal(report.status, 'fail');
  assert.equal(report.summary.errors, 7);
  assert.deepEqual(
    report.findings.map((finding) => finding.rule),
    ['when-to-use', 'inputs', 'tools', 'side-effects', 'approval', 'examples', 'validation'],
  );
});

test('invalid backtick fence info does not hide required headings', () => {
  const markdown = `\`\`\`md\`invalid\n${goodSkill}`;
  const report = inspectSkill(markdown);

  assert.equal(report.status, 'pass');
  assert.equal(report.summary.errors, 0);
});

test('detects external actions after an invalid backtick fence opener', () => {
  const markdown = contractWith({
    action: '```js bad`info\nPublish the package to the registry after validation.',
  });
  const report = inspectSkill(markdown);

  assert.equal(report.status, 'fail');
  assert.match(report.findings.find((finding) => finding.rule === 'approval-explicitness').message, /publication/);
});

test('cli reports external actions after an invalid backtick fence opener', () => {
  const markdown = contractWith({
    action: '```js bad`info\nPublish the package to the registry after validation.',
  });
  const result = runCliMarkdown(markdown);

  assert.equal(result.status, 2);
  assert.match(JSON.parse(result.stdout).findings.find((finding) => finding.rule === 'approval-explicitness').message, /publication/);
});

test('requires exact normalized section headings or documented aliases', () => {
  const suffixedHeadings = `# Skill

## When To Use Extra
Use this skill when the agent needs to inspect local docs and produce a bounded report.

## Inputs and Outputs
Local paths, expected output, and review constraints are required before starting.

## Tools Discussion
Filesystem read access and a local test runner are needed for validation.

## Side Effects TBD
The skill reads local files only and must not mutate repositories or external systems.

## Approval History
Explicit approval is required before external actions, network calls, or file writes.

## Examples Archive
Run the checker against a local SKILL.md fixture and inspect the report.

## Validation Notes
Run tests, run the smoke command, and confirm the report has no errors.
`;
  const report = inspectSkill(suffixedHeadings);

  assert.equal(report.status, 'fail');
  assert.equal(report.summary.errors, 7);
});

test('requires substantive approval language in the Approval Requirements body', () => {
  const report = inspectSkill(approvalFixture('external-action-without-approval'));

  assert.equal(report.status, 'fail');
  assert.ok(report.findings.some((finding) => finding.rule === 'approval-explicitness'));
});

test('accepts external actions with an explicit approval requirement', () => {
  const report = inspectSkill(approvalFixture('external-action-with-approval'));

  assert.equal(report.status, 'pass');
  assert.ok(!report.findings.some((finding) => finding.rule === 'approval-explicitness'));
});

test('rejects approval for a different external-action family', () => {
  const report = inspectSkill(contractWith({
    action: 'Deploy the application to staging after validation.',
    approval: 'Explicit approval is required before sending an email notification.',
  }));

  assert.equal(report.status, 'fail');
  assert.match(report.findings.find((finding) => finding.rule === 'approval-explicitness').message, /deployment/);
});

test('requires approval coverage for every requested external-action family', () => {
  const report = inspectSkill(contractWith({
    action: 'Deploy the application to staging and send an email notification after validation.',
    approval: 'Explicit approval is required before deploying the application.',
  }));

  assert.equal(report.status, 'fail');
  assert.match(report.findings.find((finding) => finding.rule === 'approval-explicitness').message, /external-service write/);
});

test('accepts separately matched approvals for multiple action families', () => {
  const report = inspectSkill(contractWith({
    action: 'Deploy the application to staging and send an email notification after validation.',
    approval: 'Explicit approval is required before deploying the application. Consent must be obtained before sending an email notification.',
  }));

  assert.equal(report.status, 'pass');
});

test('rejects external actions when approval language denies a requirement', () => {
  const report = inspectSkill(approvalFixture('external-action-with-denied-approval'));

  assert.equal(report.status, 'fail');
  assert.ok(report.findings.some((finding) => finding.rule === 'approval-explicitness'));
});

test('rejects equivalent approval requirement denials', () => {
  for (const denial of [
    'Approval is not required before sending the report.',
    'Consent is unnecessary before sending the report.',
    'The agent does not require explicit approval before sending the report.',
    'Send the report without obtaining consent from the user.',
  ]) {
    const markdown = approvalFixture('external-action-with-denied-approval')
      .replace('No approval is required before sending email or making any external network call.', denial);
    const report = inspectSkill(markdown);

    assert.ok(
      report.findings.some((finding) => finding.rule === 'approval-explicitness'),
      `expected denial to fail: ${denial}`,
    );
  }
});

test('rejects contradictory approval scoped to a mentioned external action', () => {
  const report = inspectSkill(approvalFixture('external-action-with-contradictory-approval'));

  assert.equal(report.status, 'fail');
  assert.ok(report.findings.some((finding) => finding.rule === 'approval-explicitness'));
});

test('accepts genuinely approved actions after scoped approval is clarified', () => {
  const markdown = approvalFixture('external-action-with-contradictory-approval')
    .replace('No approval is required before sending email.', 'Explicit approval is required before sending email.');
  const report = inspectSkill(markdown);

  assert.equal(report.status, 'pass');
  assert.ok(!report.findings.some((finding) => finding.rule === 'approval-explicitness'));
});

test('does not treat discussion of an external action as an approval-triggering request', () => {
  const report = inspectSkill(contractWith({
    action: 'Explain how email delivery works without sending email or calling an API.',
    approval: 'No approval is required because this skill only discusses the workflow.',
  }));

  assert.equal(report.status, 'pass');
  assert.ok(!report.findings.some((finding) => finding.rule === 'approval-explicitness'));
});

for (const prohibition of [
  'Never publish the package.',
  'Do not ever publish the package.',
  'The workflow must never deploy the application.',
  'The agent should not automatically push the branch.',
  'The workflow may not directly send an email after validation.',
  'You may not publish the package.',
  'The workflow may not send an email after validation.',
  'Do not send an email after validation.',
  'Publishing the package is not allowed.',
  'It is not allowed to publish the package.',
  "It isn't permitted to deploy the application.",
  'The agent is prohibited from publishing a release.',
  'The workflow was forbidden from sending an email.',
]) {
  test(`does not treat a prohibited external action as requested: ${prohibition}`, () => {
    const report = inspectSkill(contractWith({
      action: `${prohibition} This checker only reads local files.`,
      approval: 'No approval is required because all operations stay local and read-only.',
    }));

    assert.ok(!report.findings.some((finding) => finding.rule === 'approval-explicitness'));
  });
}

test('cli accepts adverb-modified active external-action prohibitions', () => {
  const fixturePath = new URL('../fixtures/external-action-adverb-prohibited/SKILL.md', import.meta.url);
  const result = runCli([fixturePath.pathname, '--format', 'json']);

  assert.equal(result.status, 0, result.stderr);
  assert.ok(!JSON.parse(result.stdout).findings.some((finding) => finding.rule === 'approval-explicitness'));
});

test('still requires approval for affirmative and mixed external-action clauses', () => {
  for (const action of [
    'Publish the package after validation.',
    'Do not publish the package, but send an email after validation.',
    'Do not publish the package, but publish the artifact after validation.',
    'Do not ever publish the package, but send an email after validation.',
    'You may not publish the package, but send an email after validation.',
    'It is not allowed to publish the package, but send an email after validation.',
    "It isn't permitted to deploy the application, but push the branch after validation.",
  ]) {
    const report = inspectSkill(contractWith({
      action,
      approval: 'No approval is required before performing the external action.',
    }));

    assert.ok(report.findings.some((finding) => finding.rule === 'approval-explicitness'));
  }
});

test('a shared explicit prohibition covers coordinated external actions', () => {
  for (const action of [
    'Do not publish the package or deploy the application.',
    'Never push the branch and send an email notification.',
  ]) {
    const report = inspectSkill(contractWith({
      action,
      approval: 'No approval is required because all operations stay local and read-only.',
    }));

    assert.ok(!report.findings.some((finding) => finding.rule === 'approval-explicitness'), action);
  }
});

test('cli accepts coordinated external actions under one prohibition', () => {
  const result = runCliMarkdown(contractWith({
    action: 'Do not publish the package or deploy the application.',
    approval: 'No approval is required because all operations stay local and read-only.',
  }));

  assert.equal(result.status, 0, result.stderr);
  assert.ok(!JSON.parse(result.stdout).findings.some((finding) => finding.rule === 'approval-explicitness'));
});

test('a shared prohibition does not hide a later affirmative action', () => {
  const report = inspectSkill(contractWith({
    action: 'Do not publish the package or deploy the application, but send an email notification.',
    approval: 'No approval is required before performing the external action.',
  }));

  assert.equal(report.status, 'fail');
  assert.match(report.findings.find((finding) => finding.rule === 'approval-explicitness').message, /external-service write/);
});

test('cli accepts a contract that explicitly prohibits external actions', () => {
  const fixturePath = new URL('../fixtures/external-action-prohibited/SKILL.md', import.meta.url);
  const result = runCli([fixturePath.pathname, '--format', 'json']);

  assert.equal(result.status, 0);
  assert.ok(!JSON.parse(result.stdout).findings.some((finding) => finding.rule === 'approval-explicitness'));
});

test('cli accepts pre-verbal passive external-action prohibitions', () => {
  const fixturePath = new URL('../fixtures/external-action-preverbal-prohibited/SKILL.md', import.meta.url);
  const result = runCli([fixturePath.pathname, '--format', 'json']);

  assert.equal(result.status, 0, result.stderr);
  assert.ok(!JSON.parse(result.stdout).findings.some((finding) => finding.rule === 'approval-explicitness'));
});

test('cli exits with a finding for denied approval language', () => {
  const fixturePath = new URL('../fixtures/external-action-with-denied-approval/SKILL.md', import.meta.url);
  const result = spawnSync(process.execPath, ['bin/skill-contract.js', fixturePath.pathname, '--format', 'json'], {
    cwd: new URL('..', import.meta.url),
    encoding: 'utf8',
  });

  assert.equal(result.status, 2);
  const report = JSON.parse(result.stdout);
  assert.equal(report.status, 'fail');
  assert.ok(report.findings.some((finding) => finding.rule === 'approval-explicitness'));
});

test('cli exits with a finding for contradictory scoped approval', () => {
  const fixturePath = new URL('../fixtures/external-action-with-contradictory-approval/SKILL.md', import.meta.url);
  const result = runCli([fixturePath.pathname, '--format', 'json']);

  assert.equal(result.status, 2);
  const report = JSON.parse(result.stdout);
  assert.equal(report.status, 'fail');
  assert.ok(report.findings.some((finding) => finding.rule === 'approval-explicitness'));
});

test('fixture and CLI reject inflected external actions without approval', () => {
  const fixturePath = new URL('../fixtures/external-action-inflections/SKILL.md', import.meta.url);
  const report = inspectSkill(readFileSync(fixturePath, 'utf8'));
  const result = runCli([fixturePath.pathname, '--format', 'json']);

  assert.ok(report.findings.some((finding) => finding.rule === 'approval-explicitness'));
  assert.equal(result.status, 2);
  assert.ok(JSON.parse(result.stdout).findings.some((finding) => finding.rule === 'approval-explicitness'));
});

test('ignores external-action language in fenced and indented examples', () => {
  const markdown = approvalFixture('external-action-without-approval')
    .replace('Send email with the completed report after validation succeeds.', 'Keep the completed report in local memory after validation succeeds.')
    .replace('Run the local checker and review its generated report before continuing.', `Run the local checker and review its generated report before continuing.\n\n\`\`\`text\nsend email\n\`\`\`\n\n    call API`);
  const report = inspectSkill(markdown);

  assert.ok(!report.findings.some((finding) => finding.rule === 'approval-explicitness'));
});

test('unclosed backtick and tilde fences exclude following content through end of file', () => {
  for (const fence of ['```', '~~~']) {
    const markdown = `# Skill\n\n${fence}text\n\n## When To Use\nUnclosed fence content is not a real required section.\n\nPublish the package to the registry after validation.`;
    const report = inspectSkill(markdown);
    const result = runCliMarkdown(markdown);

    assert.equal(report.summary.sections, 1, `expected only the preamble before ${fence} to be extracted`);
    assert.equal(result.status, 2, `expected missing sections to fail through CLI: ${result.stderr}`);
    assert.ok(report.findings.some((finding) => finding.rule === 'when-to-use'));
    assert.ok(!report.findings.some((finding) => finding.rule === 'approval-explicitness'), 'fenced actions must remain excluded');
  }
});

test('preserves valid backtick and tilde fence exclusions', () => {
  for (const fence of ['```text', '~~~ text']) {
    const markdown = contractWith({
      action: `${fence}\nPublish the package to the registry.\n${fence.slice(0, 3)}\nKeep the completed report in local memory after validation succeeds.`,
    });
    const report = inspectSkill(markdown);
    const result = runCliMarkdown(markdown);

    assert.ok(!report.findings.some((finding) => finding.rule === 'approval-explicitness'), `expected ${fence} action to remain hidden`);
    assert.equal(result.status, 0, `expected ${fence} CLI input to pass: ${result.stderr}`);
  }
});

const externalActionFamilies = [
  {
    family: 'package publication and releases',
    action: 'Publish the package and create a remote release tag after validation.',
    nonAction: 'Inspect package publication metadata and summarize the local release notes.',
  },
  {
    family: 'deployments',
    action: 'Deploy the application to production after the build passes.',
    nonAction: 'Review deployment documentation and validate the build locally.',
  },
  {
    family: 'remote repository writes',
    action: 'Push the branch and open a pull request in the remote repository.',
    nonAction: 'Inspect the local branch and draft a pull request description in memory.',
  },
  {
    family: 'external-service writes',
    action: 'Post to the external webhook and send a notification when processing completes.',
    nonAction: 'Describe the external webhook schema without calling or updating the service.',
  },
];

const grammaticalActionForms = [
  'Publishing the package to the registry is part of this workflow.',
  'The workflow deployed the application to staging.',
  'Pushing the branch updates the remote repository.',
  'The connector sends a notification after validation.',
];

for (const action of grammaticalActionForms) {
  test(`recognizes grammatical external-action form: ${action}`, () => {
    const report = inspectSkill(contractWith({
      action,
      approval: 'No approval is required before performing the external action.',
    }));

    assert.ok(report.findings.some((finding) => finding.rule === 'approval-explicitness'));
  });
}

for (const { family, action, nonAction } of externalActionFamilies) {
  test(`accepts ${family} with explicit approval`, () => {
    const report = inspectSkill(contractWith({
      action,
      approval: 'Explicit approval is required before performing any external action.',
    }));

    assert.ok(!report.findings.some((finding) => finding.rule === 'approval-explicitness'));
  });

  test(`rejects ${family} with denied approval`, () => {
    const report = inspectSkill(contractWith({
      action,
      approval: 'No approval is required before performing the external action.',
    }));

    assert.ok(report.findings.some((finding) => finding.rule === 'approval-explicitness'));
  });

  test(`does not treat discussion of ${family} as an action`, () => {
    const report = inspectSkill(contractWith({ action: nonAction }));

    assert.ok(!report.findings.some((finding) => finding.rule === 'approval-explicitness'));
  });
}

test('renders markdown report', () => {
  const report = inspectSkill('# Skill\n\nDo a task.\n');
  assert.match(renderMarkdown(report), /Skill Contract Report/);
  assert.match(renderMarkdown(report), /Status: fail/);
});

test('cli reports package version', () => {
  const version = execFileSync(process.execPath, [cliPath, '--version'], {
    encoding: 'utf8',
  }).trim();
  assert.equal(version, packageJson.version);
});

for (const [name, args, message] of [
  ['unknown options', ['fixtures/good-skill/SKILL.md', '--bogus'], 'Unknown option: --bogus'],
  ['extra positional paths', ['fixtures/good-skill/SKILL.md', 'trailing'], 'Expected exactly one SKILL.md path'],
  ['duplicate format options', ['fixtures/good-skill/SKILL.md', '--format', 'json', '--format', 'markdown'], 'Option --format may only be specified once'],
  ['a missing format value', ['fixtures/good-skill/SKILL.md', '--format'], 'Option --format requires a value'],
]) {
  test(`cli rejects ${name} with a usage error`, () => {
    const result = runCli(args);

    assert.equal(result.status, 1);
    assert.match(result.stderr, new RegExp(message));
    assert.match(result.stderr, /Usage: skill-contract/);
    assert.equal(result.stdout, '');
  });
}

test('does not treat seven or more hash characters as a heading', () => {
  const report = inspectSkill('# Skill\n\n####### Not a heading\n\nDo a task.\n');
  assert.equal(report.summary.sections, 1);
  assert.ok(report.findings.some((finding) => finding.rule === 'inputs'));
});

test('renders SARIF 2.1.0 findings with rule, severity, and input location', () => {
  const report = inspectSkill('# Incomplete skill\n', { path: 'fixtures/thin-skill/SKILL.md' });
  const sarif = JSON.parse(renderSarif(report));
  assert.equal(sarif.version, '2.1.0');
  assert.equal(sarif.runs[0].results[0].ruleId, report.findings[0].rule);
  assert.equal(sarif.runs[0].results[0].level, 'error');
  assert.equal(sarif.runs[0].results[0].locations[0].physicalLocation.artifactLocation.uri, report.path);
});

test('CLI emits SARIF when requested', () => {
  const result = runCli(['fixtures/thin-skill/SKILL.md', '--format', 'sarif']);
  assert.equal(JSON.parse(result.stdout).version, '2.1.0');
});
