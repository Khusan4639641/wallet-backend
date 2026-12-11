import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
  closeSync,
  cpSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  statfsSync,
  writeFileSync,
} from 'node:fs';
import { freemem } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from 'pg';
import { waitFor } from './helpers/poll.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const group = process.argv[2] ?? 'unit';
assert.ok(['unit', 'integration', 'e2e', 'concurrency', 'all'].includes(group));
const runId = randomUUID();
const prefix = `wallet-suite-${runId.slice(0, 8)}`;
const artifacts = resolve(
  process.env.WALLET_TEST_ARTIFACTS ?? join(root, '.test-artifacts'),
  runId,
);
mkdirSync(artifacts, { recursive: true });
const databaseName = 'wallet_regression_test';
const databaseContainer = `${prefix}-db`;
const replicas = [`${prefix}-app-1`, `${prefix}-app-2`];
const network = `${prefix}-network`;
const appImage =
  process.env.WALLET_TEST_APP_IMAGE ?? 'wallet-learning-app:latest';
const postgresImage = process.env.WALLET_TEST_POSTGRES_IMAGE ?? 'postgres:19';
const resources = { containers: [], network: false };
const startedAt = Date.now();
let activeChild;
let interrupted = false;
let exitCode = 1;
let databaseReady = false;
const record = (name, value) =>
  writeFileSync(join(artifacts, name), JSON.stringify(value, null, 2));

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    interrupted = true;
    activeChild?.kill('SIGTERM');
  });
}

function docker(args, optional = false) {
  const result = spawnSync('docker', args, {
    encoding: 'utf8',
    maxBuffer: 20 * 1024 * 1024,
    timeout: 120000,
  });
  if (!optional && result.status !== 0)
    throw new Error(
      `docker ${args[0]} failed: ${result.stderr || result.error || result.stdout}`,
    );
  return result;
}

function inspect(name, kind) {
  const result = docker(
    kind ? [kind, 'inspect', name] : ['inspect', name],
    true,
  );
  return result.status === 0 ? JSON.parse(result.stdout)[0] : null;
}

function assertOwned(name, kind) {
  const info = inspect(name, kind);
  assert.ok(info, `Missing owned resource ${name}`);
  assert.equal(
    (kind ? info.Labels : info.Config.Labels)['wallet.test.run'],
    runId,
  );
  return info;
}

async function command(executable, args, env = process.env) {
  if (interrupted) throw new Error('Run interrupted');
  return new Promise((resolveResult, reject) => {
    activeChild = spawn(executable, args, { cwd: root, env, stdio: 'inherit' });
    activeChild.once('error', reject);
    activeChild.once('exit', (code) => {
      activeChild = undefined;
      resolveResult(code ?? 1);
    });
  });
}

async function checked(executable, args, env) {
  const code = await command(executable, args, env);
  assert.equal(code, 0, `${executable} ${args[0]} exited ${code}`);
}

function startContainer(name, args) {
  assert.equal(inspect(name), null, `Refusing to reuse ${name}`);
  // Track the name before run: a failed start can still leave an owned container.
  resources.containers.push(name);
  docker([
    'run',
    '-d',
    '--pull=never',
    '--name',
    name,
    '--label',
    `wallet.test.run=${runId}`,
    '--network',
    network,
    ...args,
  ]);
  assertOwned(name);
}

function publishedPort(name, port) {
  const binding = assertOwned(name).NetworkSettings.Ports[`${port}/tcp`];
  assert.equal(binding.length, 1);
  assert.equal(binding[0].HostIp, '127.0.0.1');
  return binding[0].HostPort;
}

async function setup() {
  const free = (path) => {
    const info = statfsSync(path);
    return Number(info.bavail) * Number(info.bsize);
  };
  const disk = {
    systemFreeBytes: free('/'),
    artifactsFreeBytes: free(artifacts),
    memoryFreeBytes: freemem(),
  };
  record('space.json', disk);
  assert.ok(
    disk.systemFreeBytes > 512 * 1024 * 1024,
    'Less than 512 MiB free on the system disk',
  );
  assert.ok(
    disk.artifactsFreeBytes > 512 * 1024 * 1024,
    'Less than 512 MiB for artifacts',
  );
  assert.ok(
    disk.memoryFreeBytes > 1024 * 1024 * 1024,
    'At least 1 GiB free RAM is required for isolated PostgreSQL',
  );
  const app = JSON.parse(docker(['image', 'inspect', appImage]).stdout)[0];
  const postgres = JSON.parse(
    docker(['image', 'inspect', postgresImage]).stdout,
  )[0];
  assert.deepEqual(
    Object.keys(app.Config.Volumes ?? {}),
    [],
    'App image must not create anonymous volumes',
  );
  assert.deepEqual(
    Object.keys(postgres.Config.Volumes ?? {}),
    ['/var/lib/postgresql'],
    'Use a PostgreSQL 19 image with the expected data root',
  );
  assert.equal(inspect(network, 'network'), null);
  resources.network = true;
  docker(['network', 'create', '--label', `wallet.test.run=${runId}`, network]);
  const password = randomUUID();
  startContainer(databaseContainer, [
    '--tmpfs',
    '/var/lib/postgresql:rw,size=536870912',
    '-p',
    '127.0.0.1::5432',
    '-e',
    `POSTGRES_PASSWORD=${password}`,
    '-e',
    `POSTGRES_DB=${databaseName}`,
    postgresImage,
  ]);
  // An explicit tmpfs at the image's data root must not create anonymous volumes.
  assert.ok(
    assertOwned(databaseContainer).Mounts.every(
      (mount) => mount.Type !== 'volume',
    ),
  );
  const databaseUrl = `postgresql://postgres:${password}@127.0.0.1:${publishedPort(databaseContainer, 5432)}/${databaseName}`;
  const identity = await waitFor('PostgreSQL identity', async () => {
    const client = new Client({
      connectionString: databaseUrl,
      connectionTimeoutMillis: 500,
    });
    try {
      await client.connect();
      const result = (
        await client.query(
          'SELECT current_database() database, system_identifier::text FROM pg_control_system()',
        )
      ).rows[0];
      assert.equal(result.database, databaseName);
      return result;
    } finally {
      await client.end();
    }
  });
  databaseReady = true;
  cpSync(join(root, 'dist'), join(artifacts, 'dist'), { recursive: true });
  for (const replica of replicas) {
    startContainer(replica, [
      '-p',
      '127.0.0.1::3000',
      '-e',
      'PORT=3000',
      '-e',
      'TZ=UTC',
      '-e',
      'NODE_ENV=development',
      '-e',
      `DATABASE_URL=postgresql://postgres:${password}@${databaseContainer}:5432/${databaseName}`,
      '-v',
      `${join(artifacts, 'dist')}:/app/dist:ro`,
      '-w',
      '/app',
      appImage,
      'node',
      'dist/main.js',
    ]);
  }
  const endpoints = replicas.map(
    (name) => `http://127.0.0.1:${publishedPort(name, 3000)}/graphql`,
  );
  for (const endpoint of endpoints) {
    await waitFor('GraphQL bootstrap', async () => {
      const response = await fetch(endpoint, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ query: '{__typename}' }),
        signal: AbortSignal.timeout(1000),
      });
      return (await response.json()).data?.__typename === 'Query';
    });
  }
  // Both replicas must resolve the exact fresh cluster before migrations write seeds.
  for (const replica of replicas) {
    const script = `const {Client}=await import('pg');const u=new URL(process.env.DATABASE_URL);if(u.hostname!==${JSON.stringify(databaseContainer)}||u.pathname!==${JSON.stringify('/' + databaseName)})throw Error('Unsafe replica database');const c=new Client({connectionString:process.env.DATABASE_URL});await c.connect();const r=await c.query('SELECT current_database() database,system_identifier::text FROM pg_control_system()');console.log(JSON.stringify(r.rows[0]));await c.end();`;
    const actual = JSON.parse(
      docker(['exec', replica, 'node', '--input-type=module', '-e', script])
        .stdout,
    );
    assert.deepEqual(actual, identity);
  }
  record('pre-migration-identity.json', {
    identity,
    replicas,
    endpoints,
    databaseContainer,
    runId,
  });
  const environment = {
    ...process.env,
    DATABASE_URL: databaseUrl,
    WALLET_MANAGED_RUN: '1',
    WALLET_TEST_RUN_ID: runId,
    WALLET_TEST_DATABASE_NAME: databaseName,
    WALLET_TEST_DATABASE_URL: databaseUrl,
    WALLET_TEST_REPLICAS: JSON.stringify(replicas),
    WALLET_TEST_ENDPOINTS: JSON.stringify(endpoints),
    WALLET_TEST_DB_CONTAINER: databaseContainer,
    WALLET_TEST_EVIDENCE_DIR: artifacts,
  };
  await checked(
    process.execPath,
    ['node_modules/prisma/build/index.js', 'migrate', 'deploy'],
    environment,
  );
  return environment;
}

async function cleanup() {
  const removed = [];
  const errors = [];
  try {
    if (databaseReady && inspect(databaseContainer)) {
      assertOwned(databaseContainer);
      const file = openSync(join(artifacts, 'database.sql'), 'w');
      const dump = spawnSync(
        'docker',
        [
          'exec',
          databaseContainer,
          'pg_dump',
          '-U',
          'postgres',
          '-d',
          databaseName,
        ],
        { stdio: ['ignore', file, 'pipe'], timeout: 120000 },
      );
      closeSync(file);
      if (dump.status !== 0) errors.push('Could not preserve database dump');
    }
  } catch (error) {
    errors.push(String(error));
  }
  for (const name of [...resources.containers].reverse()) {
    if (!inspect(name)) continue;
    try {
      assertOwned(name);
      const logs = docker(['logs', name], true);
      writeFileSync(join(artifacts, `${name}.log`), logs.stdout + logs.stderr);
      docker(['stop', '--timeout', '10', name]);
      docker(['rm', name]);
      removed.push(name);
    } catch (error) {
      errors.push(String(error));
    }
  }
  if (resources.network && inspect(network, 'network')) {
    try {
      assertOwned(network, 'network');
      docker(['network', 'rm', network]);
      removed.push(network);
    } catch (error) {
      errors.push(String(error));
    }
  }
  record('cleanup.json', {
    runId,
    removed,
    errors,
    volumesCreated: 0,
    existingResourcesRemoved: 0,
  });
  if (errors.length) exitCode = 1;
}

try {
  console.log(`Test group: ${group}; artifacts: ${artifacts}`);
  const checkSyntax = async (directory) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const file = join(directory, entry.name);
      if (entry.isDirectory()) await checkSyntax(file);
      else if (entry.name.endsWith('.mjs'))
        await checked(process.execPath, ['--check', file]);
    }
  };
  await checkSyntax(join(root, 'tests'));

  await checked(process.execPath, [
    'node_modules/@nestjs/cli/bin/nest.js',
    'build',
  ]);
  const environment =
    group === 'unit'
      ? { ...process.env, WALLET_MANAGED_RUN: '0' }
      : await setup();
  const args = [
    '--experimental-vm-modules',
    'node_modules/jest/bin/jest.js',
    '--runInBand',
    '--json',
    '--outputFile',
    join(artifacts, 'jest.json'),
  ];
  if (group === 'unit')
    args.push(
      '--testPathIgnorePatterns=\\.(e2e|integration|concurrency)\\.spec\\.mjs$',
    );
  else if (group !== 'all')
    args.push(`--testPathPatterns=\\.${group}\\.spec\\.mjs$`);
  args.push(...process.argv.slice(3));
  exitCode = await command(process.execPath, args, environment);
  const result = JSON.parse(readFileSync(join(artifacts, 'jest.json'), 'utf8'));
  assert.ok(result.numPassedTests > 0 || exitCode !== 0, 'No tests executed');
  const categories = { unit: 0, integration: 0, e2e: 0, concurrency: 0 };
  for (const file of result.testResults) {
    const category =
      /\.(integration|e2e|concurrency)\.spec\.mjs$/.exec(file.name)?.[1] ??
      'unit';
    categories[category] += file.assertionResults.filter(
      (test) => test.status === 'passed',
    ).length;
  }
  record('categories.json', categories);

  if (group === 'all') {
    const expected = JSON.parse(
      readFileSync(join(root, 'tests/fixtures/scenarios.json'), 'utf8'),
    );
    const actual = new Map(
      result.testResults.flatMap((file) =>
        file.assertionResults.map((test) => [test.fullName, test.status]),
      ),
    );
    const missing = expected.filter((name) => actual.get(name) !== 'passed');
    const unexpected = [...actual.keys()].filter(
      (name) => !expected.includes(name),
    );
    record('scenario-coverage.json', {
      total: expected.length,
      missing,
      unexpected,
    });
    assert.equal(
      expected.length,
      105,
      'Expected the complete scenario inventory',
    );
    assert.equal(result.numTotalTests, expected.length);
    assert.equal(new Set(expected).size, expected.length);
    assert.deepEqual(missing, [], 'Some scenarios are missing/skipped/failed');
    assert.deepEqual(
      unexpected,
      [],
      'Unreviewed scenarios changed the inventory',
    );
    assert.equal(result.numPendingTests, 0, 'Full suite must not skip tests');
  }
  record('result.json', {
    runId,
    group,
    categories,
    tests: result.numTotalTests,
    passed: result.numPassedTests,
    failed: result.numFailedTests,
    skipped: result.numPendingTests,
    seconds: (Date.now() - startedAt) / 1000,
  });
} catch (error) {
  console.error(error);
  record('failure.json', { message: String(error), stack: error.stack });
  exitCode = 1;
} finally {
  await cleanup();
  if (interrupted) exitCode = 130;
  record('exit.json', {
    code: exitCode,
    seconds: (Date.now() - startedAt) / 1000,
  });
  console.log(`Artifacts: ${artifacts}; exit code: ${exitCode}`);
  process.exitCode = exitCode;
}
