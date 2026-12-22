import {spawn} from 'node:child_process';
import {existsSync, promises as fs} from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import {formatErrorMessage} from '../error_message';
import {resolveRealPath} from './folders';

export const BASE_REFERENCE = 'refs/type-along/base';
export const TARGET_REFERENCE = 'refs/type-along/target';

export type ChangeStatus = 'A' | 'M' | 'D';

export const LABEL_BY_STATUS: Record<ChangeStatus, string> = {
  A: '추가',
  M: '수정',
  D: '삭제',
};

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

const REGULAR_FILE_MODES = new Set(['100644', '100755']);

/**
 * git 명령을 보낼 저장소. gitDirectory 가 없으면 root 에서 git 이 찾은 저장소를 쓰고,
 * 있으면 gitDirectory 의 저장소를 쓰며 root 를 작업 트리로 삼는다.
 */
export interface Repository {
  root: string;
  gitDirectory?: string;
}

class GitError extends Error {}

function run(
  repository: Repository,
  gitArguments: string[],
  options?: {input?: string; environment?: NodeJS.ProcessEnv}
): Promise<Buffer> {
  const location = repository.gitDirectory
    ? [`--git-dir=${repository.gitDirectory}`, `--work-tree=${repository.root}`]
    : [];
  return new Promise((resolve, reject) => {
    const child = spawn('git', [...location, ...gitArguments], {
      // 작업 폴더가 지워졌으면 숨은 저장소 폴더에서 띄워 ref 는 다룰 수 있게 한다.
      // 평소에는 작업 폴더에서 띄운다. 저장 폴더가 작업 폴더 안이면 git 이 경로를 그 하위 폴더 기준으로 읽는다.
      cwd:
        repository.gitDirectory && !existsSync(repository.root)
          ? repository.gitDirectory
          : repository.root,
      env: {...process.env, ...options?.environment},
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
        reject(new GitError(`git ${gitArguments[0]} 실패: ${message}`));
      }
    });
    child.stdin.end(options?.input ?? '');
  });
}

export async function runText(
  repository: Repository,
  gitArguments: string[],
  options?: {input?: string; environment?: NodeJS.ProcessEnv}
): Promise<string> {
  return (await run(repository, gitArguments, options)).toString('utf8');
}

/** 안내 문구에 넣을 git 명령 앞부분. */
export function formatCommandPrefix(repository: Repository): string {
  return repository.gitDirectory
    ? `git -C "${repository.root}" --git-dir="${repository.gitDirectory}" --work-tree="${repository.root}"`
    : 'git';
}

/**
 * 폴더가 든 git 저장소의 루트. 정션이나 심볼릭 링크로 연 경로를 유지한다.
 * 그 경로가 git 이 준 실제 루트와 같은 곳을 가리킬 때만 쓰고, 아니면 실제 루트를 쓴다.
 */
export async function findRepositoryRoot(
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
  } catch (error) {
    // git 저장소 밖이면 rev-parse 가 실패한다.
    if (error instanceof GitError) {
      return undefined;
    }
    // git 이 설치되지 않았거나 폴더가 없으면 git 을 띄우지 못한다. 저장소가 없는 것으로 본다.
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      console.warn(
        `Type Along: ${folder} 에서 git 을 실행하지 못해 저장소가 없는 것으로 봄: ${formatErrorMessage(error)}`
      );
      return undefined;
    }
    throw error;
  }
  const realCandidate = resolveRealPath(candidate);
  const realTopLevel = resolveRealPath(topLevel);
  return realCandidate !== undefined &&
    realTopLevel !== undefined &&
    isSamePath(realCandidate, realTopLevel)
    ? candidate
    : topLevel;
}

function isSamePath(left: string, right: string): boolean {
  return process.platform === 'win32'
    ? left.toLowerCase() === right.toLowerCase()
    : left === right;
}

export async function resolveCommit(
  repository: Repository,
  reference: string
): Promise<string | undefined> {
  try {
    return (
      (
        await runText(repository, [
          'rev-parse',
          '--verify',
          '--quiet',
          `${reference}^{commit}`,
        ])
      ).trim() || undefined
    );
  } catch (error) {
    // ref 가 없으면 rev-parse 가 실패한다.
    if (error instanceof GitError) {
      return undefined;
    }
    // 작업 폴더가 지워졌으면 git 을 띄우지 못한다. 그 ref 는 없는 것으로 본다.
    if (!existsSync(repository.root)) {
      console.warn(
        `Type Along: ${repository.root} 가 없어 ${reference} 를 읽지 못함: ${formatErrorMessage(error)}`
      );
      return undefined;
    }
    throw error;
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
  const environment = {
    GIT_INDEX_FILE: path.join(temporaryFolder, 'index'),
    GIT_LITERAL_PATHSPECS: '1',
  };
  try {
    await run(repository, ['read-tree', source], {environment});
    // 빈 pathspec 으로 add -A 를 부르면 작업 트리 전체가 들어간다.
    if (files.length > 0) {
      const input = files.join('\0');
      await run(
        repository,
        ['add', '-A', '--pathspec-from-file=-', '--pathspec-file-nul'],
        {input, environment}
      );
    }
    return commitTree(
      repository,
      (await runText(repository, ['write-tree'], {environment})).trim(),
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
  const gitArguments = ['commit-tree', tree, '-m', message];
  if (parent) {
    gitArguments.push('-p', parent);
  }
  return (
    await runText(repository, gitArguments, {environment: SNAPSHOT_IDENTITY})
  ).trim();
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
    const environment = {GIT_INDEX_FILE: temporaryIndex};
    await run(repository, ['add', '-A'], {environment});
    return (await runText(repository, ['write-tree'], {environment})).trim();
  } finally {
    await fs.rm(temporaryFolder, {recursive: true, force: true});
  }
}

export async function updateReference(
  repository: Repository,
  reference: string,
  commit: string
): Promise<void> {
  await run(repository, ['update-ref', reference, commit]);
}

export async function deleteReference(
  repository: Repository,
  reference: string
): Promise<void> {
  if (await resolveCommit(repository, reference)) {
    await run(repository, ['update-ref', '-d', reference]);
  }
}

/**
 * 두 커밋(tree 도 된다) 사이에 추가, 수정, 삭제된 일반 텍스트 파일.
 * 바이너리, 하위 저장소(gitlink), 심볼릭 링크는 뺀다. 수정은 전후 모두 일반 파일일 때만 넣는다.
 */
export async function listChangedFiles(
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
  const rawEntries = (
    await runText(repository, [...common, '--raw', base, target])
  ).split('\0');
  const lineCountEntries = (
    await runText(repository, [...common, '--numstat', base, target])
  ).split('\0');
  const binaryPaths = new Set(
    lineCountEntries
      .filter(entry => entry.startsWith('-\t-\t'))
      .map(entry => entry.slice(4))
  );
  const files: ChangedFile[] = [];
  for (let index = 0; index + 1 < rawEntries.length; index += 2) {
    const [oldMode, newMode, , , status] = rawEntries[index]
      .slice(1)
      .split(' ');
    const file = rawEntries[index + 1];
    const regular =
      status === 'A'
        ? REGULAR_FILE_MODES.has(newMode)
        : status === 'D'
          ? REGULAR_FILE_MODES.has(oldMode)
          : REGULAR_FILE_MODES.has(oldMode) && REGULAR_FILE_MODES.has(newMode);
    if (
      (status === 'A' || status === 'M' || status === 'D') &&
      regular &&
      !binaryPaths.has(file)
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
      environment: {GIT_LITERAL_PATHSPECS: '1'},
    }
  );
}
