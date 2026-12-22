import {createHash} from 'node:crypto';
import {Dirent, existsSync, promises as fs} from 'node:fs';
import * as path from 'node:path';

import * as vscode from 'vscode';

import {formatErrorMessage} from '../error_message';
import {isSameFolder, isTooBroad, isWithin, resolveRealPath} from './folders';
import * as git from './git';

const CONFIGURATION_SECTION = 'typeAlong';
const STORAGE_FOLDER_SETTING = 'storageFolder';
/** 숨은 저장소 설정에 작업 폴더 경로를 적는 키. */
const WORK_TREE_KEY = 'typealong.worktree';
/** 숨은 저장소가 기본으로 빼는 폴더. */
const DEFAULT_EXCLUDES = ['node_modules/', '.venv/', 'venv/', '__pycache__/'];
/** 숨은 저장소 폴더 이름은 `작업 폴더 이름-경로 해시 8자리` 다. */
const ENTRY_NAME = /-[0-9a-f]{8}$/;

export interface StoredRepository {
  gitDirectory: string;
  root: string;
}

/** 설정된 저장 폴더. 비어 있거나 절대 경로가 아니면 undefined. */
export function readStorageFolder(): string | undefined {
  const value = vscode.workspace
    .getConfiguration(CONFIGURATION_SECTION)
    .get<string>(STORAGE_FOLDER_SETTING, '')
    .trim();
  return value && path.isAbsolute(value) ? path.resolve(value) : undefined;
}

export async function saveStorageFolder(folder: string): Promise<void> {
  await vscode.workspace
    .getConfiguration(CONFIGURATION_SECTION)
    .update(STORAGE_FOLDER_SETTING, folder, vscode.ConfigurationTarget.Global);
}

/** 저장 폴더의 숨은 저장소 중 작업 폴더가 folder 안에 있고 디스크에 남아 있는 것. 작업 폴더 경로 순이다. */
export async function findRepositoriesWithin(
  folder: string
): Promise<git.Repository[]> {
  const store = readStorageFolder();
  if (!store) {
    return [];
  }
  return (await listStoredRepositories(store))
    .filter(entry => isWithin(entry.root, folder) && existsSync(entry.root))
    .sort((left, right) => left.root.localeCompare(right.root))
    .map(entry => ({root: entry.root, gitDirectory: entry.gitDirectory}));
}

/** 기준점을 잡을 폴더의 숨은 저장소. 폴더나 저장 폴더를 고르지 않았거나 쓸 수 없으면 undefined 다. */
export async function prepareRepository(
  workspaceFolder: string,
  chosen?: string
): Promise<git.Repository | undefined> {
  const folder = await chooseRecordFolder(workspaceFolder, chosen);
  if (!folder) {
    return undefined;
  }
  const store = await chooseStore(folder);
  if (!store) {
    return undefined;
  }
  return initializeRepository(folder, store);
}

/** 기록할 폴더. chosen 이 없으면 고르게 하고, 기록할 수 없는 폴더면 알리고 undefined 를 돌려준다. */
async function chooseRecordFolder(
  workspaceFolder: string,
  chosen?: string
): Promise<string | undefined> {
  const folder =
    chosen ??
    (await pickFolder(
      '기준점을 잡을 폴더 고르기',
      '이 폴더 기록',
      workspaceFolder
    ));
  if (!folder) {
    return undefined;
  }
  if (!existsSync(folder)) {
    vscode.window.showWarningMessage(`${folder} 폴더가 없어요.`);
    return undefined;
  }
  if (!isWithin(folder, workspaceFolder)) {
    vscode.window.showWarningMessage(
      `열어 둔 폴더(${workspaceFolder}) 안의 폴더를 고르세요.`
    );
    return undefined;
  }
  if (isTooBroad(folder)) {
    vscode.window.showWarningMessage(
      '홈 폴더나 그 위 폴더, 드라이브 맨 위 폴더는 기록할 수 없어요. 프로젝트 폴더를 고르세요.'
    );
    return undefined;
  }
  return folder;
}

/** 저장 폴더. 설정돼 있지 않으면 고르게 해서 검사를 통과한 뒤 설정에 저장한다. 쓸 수 없으면 알리고 undefined 를 돌려준다. */
async function chooseStore(folder: string): Promise<string | undefined> {
  const saved = readStorageFolder();
  const store =
    saved ??
    (await pickFolder('따라치기 기록을 보관할 폴더 고르기', '여기에 보관'));
  if (!store) {
    return undefined;
  }
  const problem = await findStorageProblem(store, [folder]);
  if (problem) {
    vscode.window.showWarningMessage(
      saved
        ? `${problem} Type Along: 저장 위치 바꾸기로 다른 저장 폴더를 고르세요.`
        : `${problem} 다시 실행해 다른 저장 폴더를 고르세요.`
    );
    return undefined;
  }
  if (!saved) {
    await saveStorageFolder(store);
  }
  return store;
}

/** store 안에 folder 의 숨은 저장소를 쓸 수 있게 한다. 저장소가 없으면 만든다. */
async function initializeRepository(
  folder: string,
  store: string
): Promise<git.Repository> {
  const repository = {
    root: folder,
    gitDirectory: path.join(store, buildEntryName(folder)),
  };
  if (!existsSync(path.join(repository.gitDirectory, 'HEAD'))) {
    await git.runText({root: store}, [
      'init',
      '--bare',
      '-q',
      repository.gitDirectory,
    ]);
  }
  await git.runText(repository, ['config', 'core.autocrlf', 'false']);
  await git.runText(repository, ['config', WORK_TREE_KEY, folder]);
  await refreshExcludes(repository);
  return repository;
}

/**
 * store 를 저장 폴더로 쓸 수 없는 이유. 쓸 수 있으면 undefined.
 * roots 중 하나와 같은 폴더이거나 git 저장소 안이면 쓸 수 없다. 검사하려고 store 를 만들고, 쓸 수 없으면 새로 만든 store 를 지운다.
 */
export async function findStorageProblem(
  store: string,
  roots: string[]
): Promise<string | undefined> {
  const recorded = roots.find(root => isSameFolder(root, store));
  if (recorded) {
    return `기록하는 폴더(${recorded})는 저장 폴더로 쓸 수 없어요.`;
  }
  const created = !existsSync(store);
  await fs.mkdir(store, {recursive: true});
  const enclosingRoot = await git.findRepositoryRoot(store);
  if (!enclosingRoot) {
    return undefined;
  }
  if (created) {
    await fs.rm(store, {recursive: true, force: true});
  }
  return `저장 폴더(${store})가 git 저장소(${enclosingRoot}) 안에 있어요.`;
}

/**
 * 숨은 저장소면 info/exclude 를 다시 쓴다. 기본 제외 폴더와,
 * 저장 폴더가 적힌 경로나 실제 경로로 작업 폴더 안에 있으면 그 경로를 적는다.
 */
export async function refreshExcludes(
  repository: git.Repository
): Promise<void> {
  if (!repository.gitDirectory) {
    return;
  }
  const store = path.dirname(repository.gitDirectory);
  const relatives = new Set<string>();
  if (isWithin(store, repository.root)) {
    relatives.add(path.relative(repository.root, store));
  }
  const realStore = resolveRealPath(store);
  const realRoot = resolveRealPath(repository.root);
  if (realStore && realRoot && isWithin(realStore, realRoot)) {
    relatives.add(path.relative(realRoot, realStore));
  }
  relatives.delete('');
  const lines = [...DEFAULT_EXCLUDES];
  for (const relative of relatives) {
    lines.push(
      `/${relative
        .split(path.sep)
        .join('/')
        .replace(/[\\*?[]/g, '\\$&')}/`
    );
  }
  await fs.mkdir(path.join(repository.gitDirectory, 'info'), {recursive: true});
  await fs.writeFile(
    path.join(repository.gitDirectory, 'info', 'exclude'),
    `${lines.join('\n')}\n`
  );
}

/** 저장 폴더 안에서 이 확장이 만든 숨은 저장소. */
export async function listStoredRepositories(
  store: string
): Promise<StoredRepository[]> {
  let children: Dirent[];
  try {
    children = await fs.readdir(store, {withFileTypes: true});
  } catch (error) {
    // 저장 폴더를 아직 만들지 않았으면 기록도 없다.
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return [];
    }
    // 파일이거나 권한이 없거나 닿지 않는 저장 폴더도 기록이 없는 것으로 본다.
    if ((error as NodeJS.ErrnoException).syscall === 'scandir') {
      console.warn(
        `Type Along: 저장 폴더 ${store} 를 읽지 못해 기록이 없는 것으로 봄: ${formatErrorMessage(error)}`
      );
      return [];
    }
    throw error;
  }
  const gitDirectories = children
    .filter(child => child.isDirectory() && ENTRY_NAME.test(child.name))
    .map(child => path.join(store, child.name));
  const found: StoredRepository[] = [];
  for (const gitDirectory of gitDirectories) {
    const root = await readWorkTree(store, gitDirectory);
    if (root) {
      found.push({gitDirectory, root});
    }
  }
  return found;
}

/** 숨은 저장소 설정에 적힌 작업 폴더. 읽지 못하면 경고를 남기고 undefined 를 돌려준다. */
async function readWorkTree(
  store: string,
  gitDirectory: string
): Promise<string | undefined> {
  try {
    return (
      await git.runText({root: store, gitDirectory}, [
        'config',
        '--get',
        WORK_TREE_KEY,
      ])
    ).trim();
  } catch (error) {
    // 작업 폴더 설정을 읽지 못한 폴더는 건너뛰고 나머지 기록은 쓴다.
    console.warn(
      `Type Along: ${gitDirectory} 의 작업 폴더 설정을 읽지 못해 건너뜀: ${formatErrorMessage(error)}`
    );
    return undefined;
  }
}

export async function pickFolder(
  title: string,
  openLabel: string,
  defaultFolder?: string
): Promise<string | undefined> {
  const picked = await vscode.window.showOpenDialog({
    title,
    openLabel,
    canSelectFiles: false,
    canSelectFolders: true,
    canSelectMany: false,
    defaultUri: defaultFolder ? vscode.Uri.file(defaultFolder) : undefined,
  });
  return picked?.[0]?.fsPath;
}

function buildEntryName(folder: string): string {
  const key =
    process.platform === 'win32'
      ? path.resolve(folder).toLowerCase()
      : path.resolve(folder);
  const hash = createHash('sha1').update(key).digest('hex').slice(0, 8);
  return `${path.basename(folder)}-${hash}`;
}
