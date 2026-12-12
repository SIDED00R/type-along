import {spawn} from 'node:child_process';
import {promises as fs, realpathSync} from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

export const BASE_REF = 'refs/type-along/base';
export const TARGET_REF = 'refs/type-along/target';

export type ChangeStatus = 'A' | 'M' | 'D';

export interface ChangedFile {
  status: ChangeStatus;
  path: string;
}

const SNAPSHOT_IDENTITY = {
  GIT_AUTHOR_NAME: 'Type Along',
  GIT_AUTHOR_EMAIL: 'type-along@localhost',
  GIT_COMMITTER_NAME: 'Type Along',
  GIT_COMMITTER_EMAIL: 'type-along@localhost',
};

/**
 * git 명령을 보낼 저장소. gitDir 이 없으면 root 에서 git 이 찾은 저장소를 쓰고,
 * 있으면 gitDir 의 저장소를 쓰며 root 를 작업 트리로 삼는다.
 */
export interface Repository {
  root: string;
  gitDir?: string;
}

export class GitError extends Error {}

function run(
  repository: Repository,
  args: string[],
  options: {input?: string; env?: NodeJS.ProcessEnv} = {}
): Promise<Buffer> {
  const location = repository.gitDir
    ? [`--git-dir=${repository.gitDir}`, `--work-tree=${repository.root}`]
    : [];
  return new Promise((resolve, reject) => {
    const child = spawn('git', [...location, ...args], {
      cwd: repository.root,
      env: {...process.env, ...options.env},
      windowsHide: true,
    });
    const output: Buffer[] = [];
    const errorOutput: Buffer[] = [];
    child.stdout.on('data', (chunk: Buffer) => output.push(chunk));
    child.stderr.on('data', (chunk: Buffer) => errorOutput.push(chunk));
    child.on('error', reject);
    child.on('close', code => {
      if (code === 0) {
        resolve(Buffer.concat(output));
      } else {
        const message = Buffer.concat(errorOutput).toString('utf8').trim();
        reject(new GitError(`git ${args[0]} 실패: ${message}`));
      }
    });
    child.stdin.end(options.input ?? '');
  });
}

export async function runText(
  repository: Repository,
  args: string[],
  options: {input?: string; env?: NodeJS.ProcessEnv} = {}
): Promise<string> {
  return (await run(repository, args, options)).toString('utf8');
}

/** 안내 문구에 넣을 git 명령 앞부분. */
export function commandPrefix(repository: Repository): string {
  return repository.gitDir
    ? `git -C "${repository.root}" --git-dir="${repository.gitDir}" --work-tree="${repository.root}"`
    : 'git';
}

/**
 * 폴더가 든 git 저장소의 루트. 정션이나 심볼릭 링크로 연 경로를 유지한다.
 * 그 경로가 git 이 준 실제 루트와 같은 곳을 가리킬 때만 쓰고, 아니면 실제 루트를 쓴다.
 */
export async function repositoryRoot(
  folder: string
): Promise<string | undefined> {
  let topLevel: string;
  let candidate: string;
  try {
    topLevel = path.resolve(
      (await runText({root: folder}, ['rev-parse', '--show-toplevel'])).trim()
    );
    candidate = path.resolve(
      folder,
      (await runText({root: folder}, ['rev-parse', '--show-cdup'])).trim()
    );
  } catch {
    return undefined;
  }
  try {
    return samePath(
      realpathSync.native(candidate),
      realpathSync.native(topLevel)
    )
      ? candidate
      : topLevel;
  } catch {
    return topLevel;
  }
}

function samePath(left: string, right: string): boolean {
  return process.platform === 'win32'
    ? left.toLowerCase() === right.toLowerCase()
    : left === right;
}

export async function resolveCommit(
  repository: Repository,
  ref: string
): Promise<string | undefined> {
  try {
    return (
      (
        await runText(repository, [
          'rev-parse',
          '--verify',
          '--quiet',
          `${ref}^{commit}`,
        ])
      ).trim() || undefined
    );
  } catch {
    return undefined;
  }
}

/** 작업 트리 전체(무시 파일 제외)를 커밋 객체로 만든다. 실제 인덱스와 브랜치는 건드리지 않는다. */
export async function snapshotWorkingTree(
  repository: Repository,
  parent: string | undefined,
  message: string
): Promise<string> {
  return commitTree(
    repository,
    await writeWorkingTree(repository),
    parent,
    message
  );
}

/**
 * source 커밋의 트리에서 files 경로만 작업 트리 내용으로 바꾼 커밋을 만든다. 실제 인덱스와 브랜치는 건드리지 않는다.
 * files 는 source 에 있는 경로여야 하고, 비어 있으면 source 의 트리를 그대로 쓴다. 경로는 글롭이 아닌 그대로의 경로로 다룬다.
 */
export async function snapshotPaths(
  repository: Repository,
  source: string,
  files: string[],
  parent: string | undefined,
  message: string
): Promise<string> {
  const temporaryFolder = await fs.mkdtemp(
    path.join(os.tmpdir(), 'type-along-')
  );
  const env = {
    GIT_INDEX_FILE: path.join(temporaryFolder, 'index'),
    GIT_LITERAL_PATHSPECS: '1',
  };
  try {
    await run(repository, ['read-tree', source], {env});
    // 빈 pathspec 으로 add -A 를 부르면 작업 트리 전체가 들어간다.
    if (files.length > 0) {
      const input = files.join('\0');
      await run(
        repository,
        ['add', '-A', '--pathspec-from-file=-', '--pathspec-file-nul'],
        {input, env}
      );
    }
    return commitTree(
      repository,
      (await runText(repository, ['write-tree'], {env})).trim(),
      parent,
      message
    );
  } finally {
    await fs.rm(temporaryFolder, {recursive: true, force: true});
  }
}

async function commitTree(
  repository: Repository,
  tree: string,
  parent: string | undefined,
  message: string
): Promise<string> {
  const args = ['commit-tree', tree, '-m', message];
  if (parent) {
    args.push('-p', parent);
  }
  return (await runText(repository, args, {env: SNAPSHOT_IDENTITY})).trim();
}

/** 작업 트리 전체(무시 파일 제외)를 tree 객체로 만든다. 실제 인덱스는 건드리지 않는다. */
export async function writeWorkingTree(
  repository: Repository
): Promise<string> {
  const realIndex = path.resolve(
    repository.root,
    (await runText(repository, ['rev-parse', '--git-path', 'index'])).trim()
  );
  const temporaryFolder = await fs.mkdtemp(
    path.join(os.tmpdir(), 'type-along-')
  );
  const temporaryIndex = path.join(temporaryFolder, 'index');
  try {
    try {
      await fs.copyFile(realIndex, temporaryIndex);
    } catch (error) {
      // git init 직후처럼 인덱스 파일이 없으면 빈 임시 인덱스에서 시작한다.
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        throw error;
      }
    }
    const env = {GIT_INDEX_FILE: temporaryIndex};
    await run(repository, ['add', '-A'], {env});
    return (await runText(repository, ['write-tree'], {env})).trim();
  } finally {
    await fs.rm(temporaryFolder, {recursive: true, force: true});
  }
}

export async function updateRef(
  repository: Repository,
  ref: string,
  commit: string
): Promise<void> {
  await run(repository, ['update-ref', ref, commit]);
}

export async function deleteRef(
  repository: Repository,
  ref: string
): Promise<void> {
  if (await resolveCommit(repository, ref)) {
    await run(repository, ['update-ref', '-d', ref]);
  }
}

const REGULAR_FILE_MODES = new Set(['100644', '100755']);

/**
 * 두 커밋(tree 도 된다) 사이에 추가, 수정, 삭제된 일반 텍스트 파일.
 * 바이너리, 하위 저장소(gitlink), 심볼릭 링크는 뺀다. 수정은 전후 모두 일반 파일일 때만 넣는다.
 */
export async function changedFiles(
  repository: Repository,
  base: string,
  target: string
): Promise<ChangedFile[]> {
  const common = [
    'diff',
    '--no-ext-diff',
    '--no-textconv',
    '--no-renames',
    '-z',
  ];
  const raw = (
    await runText(repository, [...common, '--raw', base, target])
  ).split('\0');
  const numstat = (
    await runText(repository, [...common, '--numstat', base, target])
  ).split('\0');
  const binary = new Set(
    numstat
      .filter(entry => entry.startsWith('-\t-\t'))
      .map(entry => entry.slice(4))
  );
  const files: ChangedFile[] = [];
  for (let index = 0; index + 1 < raw.length; index += 2) {
    const [oldMode, newMode, , , status] = raw[index].slice(1).split(' ');
    const file = raw[index + 1];
    const regular =
      status === 'A'
        ? REGULAR_FILE_MODES.has(newMode)
        : status === 'D'
          ? REGULAR_FILE_MODES.has(oldMode)
          : REGULAR_FILE_MODES.has(oldMode) && REGULAR_FILE_MODES.has(newMode);
    if (
      (status === 'A' || status === 'M' || status === 'D') &&
      regular &&
      !binary.has(file)
    ) {
      files.push({status, path: file});
    }
  }
  return files;
}

export async function readFile(
  repository: Repository,
  commit: string,
  file: string
): Promise<string> {
  return runText(repository, ['cat-file', 'blob', `${commit}:${file}`]);
}

/** 커밋에 있는 파일 내용으로 작업 트리만 되돌린다. 인덱스는 그대로 둔다. */
export async function restoreWorkingTree(
  repository: Repository,
  source: string,
  files: string[]
): Promise<void> {
  if (files.length === 0) {
    return;
  }
  await run(
    repository,
    [
      'restore',
      `--source=${source}`,
      '--worktree',
      '--pathspec-from-file=-',
      '--pathspec-file-nul',
    ],
    {
      input: files.join('\0'),
      env: {GIT_LITERAL_PATHSPECS: '1'},
    }
  );
}
