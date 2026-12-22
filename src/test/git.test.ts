import * as assert from 'node:assert';
import {execFileSync} from 'node:child_process';
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import {
  findRepositoryRoot,
  listChangedFiles,
  resolveCommit,
  restoreWorkingTree,
  snapshotWorkingTree,
} from '../repository/git';

interface OutsideSnapshot {
  root: string;
  repository: {root: string; gitDirectory: string};
  base: string;
  target: string;
}

function runGit(cwd: string, ...gitArguments: string[]): string {
  return execFileSync('git', gitArguments, {cwd, encoding: 'utf8'});
}

function makeRepository(folder: string, files: Record<string, string>): void {
  mkdirSync(folder, {recursive: true});
  runGit(folder, 'init', '-q');
  runGit(folder, 'config', 'user.name', 'test');
  runGit(folder, 'config', 'user.email', 'test@example.com');
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(folder, file)), {recursive: true});
    writeFileSync(path.join(folder, file), text);
  }
  runGit(folder, 'add', '-A');
  runGit(folder, '-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'base');
}

/** 작업 폴더 밖 bare 저장소로 기준점을 찍고, a.txt 를 고치고 b.txt 를 더한 뒤 정답을 찍는다. */
async function snapshotOutside(workspace: string): Promise<OutsideSnapshot> {
  const root = path.join(workspace, 'work');
  mkdirSync(root);
  writeFileSync(path.join(root, 'a.txt'), 'base\n');
  const gitDirectory = path.join(workspace, 'store', 'work-00000000');
  runGit(workspace, 'init', '--bare', '-q', gitDirectory);
  runGit(
    workspace,
    `--git-dir=${gitDirectory}`,
    'config',
    'core.autocrlf',
    'false'
  );
  const repository = {root, gitDirectory};
  const base = await snapshotWorkingTree(repository, undefined, 'base');
  writeFileSync(path.join(root, 'a.txt'), 'LLM\n');
  writeFileSync(path.join(root, 'b.txt'), 'new\n');
  const target = await snapshotWorkingTree(repository, base, 'target');
  return {root, repository, base, target};
}

let workspace: string;

suite('git', () => {
  setup(() => {
    workspace = mkdtempSync(path.join(os.tmpdir(), 'type-along-git-test-'));
  });

  teardown(() => {
    rmSync(workspace, {
      recursive: true,
      force: true,
      maxRetries: 10,
      retryDelay: 200,
    });
  });

  registerChangedFileTests();
  registerRestoreTests();
  registerRepositoryRootTests();
});

function registerChangedFileTests(): void {
  test('changed files gitlink in working tree is excluded', async () => {
    const root = path.join(workspace, 'repo');
    makeRepository(root, {'m.txt': 'base\n'});
    writeFileSync(path.join(root, 'm.txt'), 'LLM\n');
    makeRepository(path.join(root, 'vendorlib'), {'lib.txt': 'lib\n'});
    const base = (await resolveCommit({root}, 'HEAD'))!;
    const target = await snapshotWorkingTree({root}, base, 'test');

    const files = await listChangedFiles({root}, base, target);

    assert.deepStrictEqual(files, [{status: 'M', path: 'm.txt'}]);
  });

  test('changed files binary file added in working tree is excluded', async () => {
    const root = path.join(workspace, 'repo');
    makeRepository(root, {'m.txt': 'base\n'});
    writeFileSync(path.join(root, 'm.txt'), 'LLM\n');
    writeFileSync(path.join(root, 'out.bin'), 'x\0y');
    const base = (await resolveCommit({root}, 'HEAD'))!;
    const target = await snapshotWorkingTree({root}, base, 'test');

    const files = await listChangedFiles({root}, base, target);

    assert.deepStrictEqual(files, [{status: 'M', path: 'm.txt'}]);
  });

  test('changed files modified and added files report M and A', async () => {
    const {repository, base, target} = await snapshotOutside(workspace);

    const files = await listChangedFiles(repository, base, target);

    assert.deepStrictEqual(files, [
      {status: 'M', path: 'a.txt'},
      {status: 'A', path: 'b.txt'},
    ]);
  });
}

function registerRestoreTests(): void {
  test('restore working tree with outside git directory writes base content back', async () => {
    const {root, repository, base} = await snapshotOutside(workspace);

    await restoreWorkingTree(repository, base, ['a.txt']);

    assert.strictEqual(
      readFileSync(path.join(root, 'a.txt'), 'utf8'),
      'base\n'
    );
  });
}

function registerRepositoryRootTests(): void {
  test('repository root subfolder opened through junction returns junction root', async () => {
    const real = path.join(workspace, 'real 저장소');
    makeRepository(real, {'a.txt': 'a\n', 'sub/b.txt': 'b\n'});
    const link = path.join(workspace, 'link');
    symlinkSync(real, link, 'junction');

    const root = await findRepositoryRoot(path.join(link, 'sub'));

    assert.strictEqual(root, link);
  });

  test('repository root junction to subfolder returns real root', async () => {
    const real = path.join(workspace, 'real 저장소');
    makeRepository(real, {'a.txt': 'a\n', 'sub/b.txt': 'b\n'});
    const subfolderLink = path.join(workspace, 'subLink');
    symlinkSync(path.join(real, 'sub'), subfolderLink, 'junction');

    const root = await findRepositoryRoot(subfolderLink);

    assert.strictEqual(realpathSync.native(root!), realpathSync.native(real));
  });

  test('repository root folder outside any repository returns undefined', async () => {
    assert.strictEqual(await findRepositoryRoot(workspace), undefined);
  });
}
