import * as path from 'node:path';

import * as vscode from 'vscode';

import {formatErrorMessage} from '../error_message';
import * as git from './git';
import * as storage from './storage';

/** folder 가 든 git 저장소. 없으면 저장 폴더의 숨은 저장소 중 작업 폴더가 folder 안에 있는 것들. */
export async function findRepositories(
  folder: string
): Promise<git.Repository[]> {
  const root = await git.findRepositoryRoot(folder);
  return root ? [{root}] : storage.findRepositoriesWithin(folder);
}

/**
 * 따라칠 저장소. git 저장소면 그것을, 숨은 저장소면 기준점이 있는 것 중 하나를 고른다.
 * 기준점이 있는 숨은 저장소가 여럿이면 따라칠 파일이 기준점과 달라진 것과 확인하지 못한 것만 남기고, 그것도 여럿이면 사용자에게 묻는다.
 */
export async function chooseRepository(
  folder: string,
  repositories: git.Repository[]
): Promise<git.Repository | undefined> {
  if (repositories.length === 1 && !repositories[0].gitDirectory) {
    return repositories[0];
  }
  const based = await findBasedRepositories(repositories);
  if (based.length === 0) {
    vscode.window.showWarningMessage(
      '기준점이 없어요. LLM에게 일을 시키기 전에 Type Along: 기준점 잡기를 실행하세요.'
    );
    return undefined;
  }
  if (based.length === 1) {
    return based[0];
  }
  const changed = await findChangedRepositories(based);
  if (changed.length === 0) {
    vscode.window.showInformationMessage('기준점과 달라진 파일이 없어요.');
    return undefined;
  }
  if (changed.length === 1) {
    return changed[0];
  }
  return pickRepository(folder, changed);
}

async function findBasedRepositories(
  repositories: git.Repository[]
): Promise<git.Repository[]> {
  const based: git.Repository[] = [];
  for (const repository of repositories) {
    if (await git.resolveCommit(repository, git.BASE_REFERENCE)) {
      based.push(repository);
    }
  }
  return based;
}

/** 다 쳐서 끝낸 폴더에도 기준점이 남으므로 따라칠 파일이 기준점과 같은 폴더는 고를 거리에서 뺀다. */
async function findChangedRepositories(
  based: git.Repository[]
): Promise<git.Repository[]> {
  const changed: git.Repository[] = [];
  for (const repository of based) {
    try {
      await storage.refreshExcludes(repository);
      const tree = await git.writeWorkingTree(repository);
      if (
        (await git.listChangedFiles(repository, git.BASE_REFERENCE, tree))
          .length === 0
      ) {
        continue;
      }
    } catch (error) {
      // 확인하지 못한 폴더는 고를 거리에 남긴다.
      console.warn(
        `Type Along: ${repository.root} 가 기준점과 다른지 확인하지 못함: ${formatErrorMessage(error)}`
      );
    }
    changed.push(repository);
  }
  return changed;
}

async function pickRepository(
  folder: string,
  changed: git.Repository[]
): Promise<git.Repository | undefined> {
  const picked = await vscode.window.showQuickPick(
    changed.map(repository => ({
      label:
        path.relative(folder, repository.root) ||
        path.basename(repository.root),
      description: repository.root,
      repository,
    })),
    {placeHolder: '따라칠 폴더를 고르세요'}
  );
  return picked?.repository;
}
