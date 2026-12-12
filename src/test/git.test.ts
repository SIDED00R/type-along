import * as assert from 'node:assert';
import {execFileSync} from 'node:child_process';
import {
  existsSync,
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
  changedFiles,
  commandPrefix,
  readFile,
  repositoryRoot,
  resolveCommit,
  restoreWorkingTree,
  snapshotWorkingTree,
} from '../git';

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, {cwd, encoding: 'utf8'});
}

function makeRepository(folder: string, files: Record<string, string>): void {
  mkdirSync(folder, {recursive: true});
  git(folder, 'init', '-q');
  git(folder, 'config', 'user.name', 'test');
  git(folder, 'config', 'user.email', 'test@example.com');
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(folder, file)), {recursive: true});
    writeFileSync(path.join(folder, file), text);
  }
  git(folder, 'add', '-A');
  git(folder, '-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'base');
}

suite('git', () => {
  let workspace: string;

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

  test('작업 트리 안의 다른 git 저장소(gitlink)는 바뀐 파일에서 뺀다', async () => {
    const root = path.join(workspace, 'repo');
    makeRepository(root, {'m.txt': 'base\n'});
    writeFileSync(path.join(root, 'm.txt'), 'LLM\n');
    makeRepository(path.join(root, 'vendorlib'), {'lib.txt': 'lib\n'});
    const base = await resolveCommit({root}, 'HEAD');
    assert.ok(base);
    const target = await snapshotWorkingTree({root}, base, 'test');
    assert.match(git(root, 'ls-tree', target), /160000 commit .*\tvendorlib/);
    assert.deepStrictEqual(await changedFiles({root}, base, target), [
      {status: 'M', path: 'm.txt'},
    ]);
  });

  test('작업 폴더 밖 저장소로 스냅샷하고 되돌려도 작업 폴더에 .git 이 생기지 않는다', async () => {
    const root = path.join(workspace, 'work');
    mkdirSync(root);
    writeFileSync(path.join(root, 'a.txt'), 'base\n');
    const gitDir = path.join(workspace, 'store', 'work-00000000');
    git(workspace, 'init', '--bare', '-q', gitDir);
    const repository = {root, gitDir};
    const base = await snapshotWorkingTree(repository, undefined, 'base');
    writeFileSync(path.join(root, 'a.txt'), 'LLM\n');
    writeFileSync(path.join(root, 'b.txt'), 'new\n');
    const target = await snapshotWorkingTree(repository, base, 'target');

    assert.deepStrictEqual(await changedFiles(repository, base, target), [
      {status: 'M', path: 'a.txt'},
      {status: 'A', path: 'b.txt'},
    ]);
    await restoreWorkingTree(repository, base, ['a.txt']);
    assert.strictEqual(
      readFileSync(path.join(root, 'a.txt'), 'utf8').replace(/\r\n/g, '\n'),
      'base\n'
    );
    assert.strictEqual(await readFile(repository, target, 'a.txt'), 'LLM\n');
    assert.strictEqual(existsSync(path.join(root, '.git')), false);
    assert.strictEqual(await repositoryRoot(root), undefined);
  });

  test('안내 명령 앞부분은 작업 폴더 밖 저장소면 -C 로 작업 폴더를 넘겨 터미널 위치와 상관없이 목록 경로가 맞는다', () => {
    const root = path.join(workspace, 'work dir');
    const gitDir = path.join(workspace, 'store', 'work-00000000');
    assert.strictEqual(commandPrefix({root}), 'git');
    assert.strictEqual(
      commandPrefix({root, gitDir}),
      `git -C "${root}" --git-dir="${gitDir}" --work-tree="${root}"`
    );
  });

  test('정션으로 연 저장소는 정션 경로를 루트로 쓰고, 하위 폴더를 가리키는 정션이면 실제 루트를 쓴다', async () => {
    const real = path.join(workspace, 'real 저장소');
    makeRepository(real, {'a.txt': 'a\n', 'sub/b.txt': 'b\n'});
    const link = path.join(workspace, 'link');
    const subLink = path.join(workspace, 'subLink');
    symlinkSync(real, link, 'junction');
    symlinkSync(path.join(real, 'sub'), subLink, 'junction');
    assert.strictEqual(await repositoryRoot(link), link);
    assert.strictEqual(await repositoryRoot(path.join(link, 'sub')), link);
    assert.strictEqual(
      realpathSync.native((await repositoryRoot(subLink)) ?? ''),
      realpathSync.native(real)
    );
    assert.strictEqual(await repositoryRoot(workspace), undefined);
  });
});
