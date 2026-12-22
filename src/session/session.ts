import {existsSync} from 'node:fs';
import * as path from 'node:path';

import * as vscode from 'vscode';

import {formatErrorMessage} from '../error_message';
import * as git from '../repository/git';
import {
  chooseRepository,
  findRepositories,
} from '../repository/repository_choice';
import * as storage from '../repository/storage';
import {judgePractice} from '../text_diff/practice';
import {Alignment, Alignments} from './alignment';
import {LlmChanges} from './llm_changes';
import {Targets} from './targets';
import {
  fillWithTarget,
  requireSaved,
  revertWorkingTree,
  saveDocuments,
  snapshotTarget,
} from './working_tree';

interface FileProgress {
  done: boolean;
  /**
   * 아직 칠 곳의 수. 주석만 다른 곳은 빼고 세되, 빼고 나서 칠 곳이 없는데 완료가 아니면 함께 센다.
   * 삭제된 파일은 파일이 남아 있으면 1이다.
   */
  remaining: number;
}

export type EndChoice = 'fill' | 'keep';

interface ActiveSession {
  repository: git.Repository;
  base: string;
  target: string;
  files: git.ChangedFile[];
  targets: Targets;
  alignments: Alignments;
  changes: LlmChanges;
  watcher: vscode.FileSystemWatcher;
}

const PROGRESS_DELAY_MILLISECONDS = 50;

export class Session implements vscode.Disposable {
  private active: ActiveSession | undefined;
  private starting = false;
  private settingBase = false;
  private ending = false;
  private progressTimer: NodeJS.Timeout | undefined;
  private readonly activeChanged = new vscode.EventEmitter<boolean>();
  private readonly progressChanged = new vscode.EventEmitter<void>();
  private readonly subscriptions: vscode.Disposable[];

  /** 세션이 시작되거나 끝날 때. */
  readonly onDidChangeActive = this.activeChanged.event;
  /** 세션 파일의 내용이나 존재 여부가 바뀐 뒤 50ms 가 지났을 때. */
  readonly onDidChangeProgress = this.progressChanged.event;

  constructor() {
    this.subscriptions = [
      this.activeChanged,
      this.progressChanged,
      vscode.workspace.onDidChangeTextDocument(event => {
        if (this.findFile(event.document.uri)) {
          this.scheduleProgress();
        }
      }),
      vscode.workspace.onDidCloseTextDocument(document =>
        this.active?.alignments.forget(document)
      ),
    ];
  }

  dispose(): void {
    clearTimeout(this.progressTimer);
    this.active?.watcher.dispose();
    vscode.Disposable.from(...this.subscriptions).dispose();
  }

  get isActive(): boolean {
    return this.active !== undefined;
  }

  get files(): readonly git.ChangedFile[] {
    return this.active?.files ?? [];
  }

  /** 세션이 보관한 LLM 버전 커밋. */
  get targetCommit(): string | undefined {
    return this.active?.target;
  }

  /** 진행 중인 세션이 저장 폴더의 숨은 저장소를 쓰는지. */
  get usesStorageFolder(): boolean {
    return this.active?.repository.gitDirectory !== undefined;
  }

  /** 기준점 잡기나 따라치기 시작이 진행 중인지. */
  get isWorking(): boolean {
    return this.starting || this.settingBase;
  }

  /** 파일의 정답(LLM 버전) 텍스트. 줄바꿈은 LF 다. */
  readTargetText(file: git.ChangedFile): string {
    return this.active?.targets.readText(file.path) ?? '';
  }

  /** LLM 이 기준점에서 바꾼 정답 줄 번호. */
  findChangedLines(file: git.ChangedFile): ReadonlySet<number> {
    return this.active?.changes.readLines(file.path) ?? new Set();
  }

  /** 저장소에 보관된 세션이 있으면 이어서 연다. */
  async resume(folder: string): Promise<void> {
    if (this.active) {
      return;
    }
    for (const repository of await findRepositories(folder)) {
      const target = await git.resolveCommit(repository, git.TARGET_REFERENCE);
      if (!target) {
        continue;
      }
      const base =
        (await git.resolveCommit(repository, git.BASE_REFERENCE)) ??
        (await git.resolveCommit(repository, `${target}^`));
      if (!base) {
        return;
      }
      const files = await git.listChangedFiles(repository, base, target);
      const targets = await Targets.load(repository, target, files);
      this.open(
        repository,
        base,
        target,
        files,
        targets,
        await LlmChanges.load(repository, base, files, targets)
      );
      return;
    }
  }

  /** folder 가 git 저장소 안이면 그 저장소에, 아니면 고른 폴더를 저장 폴더의 숨은 저장소에 기준점을 잡는다. */
  async setBase(folder: string, chosen?: string): Promise<void> {
    this.settingBase = true;
    try {
      await this.setBaseIn(folder, chosen);
    } finally {
      this.settingBase = false;
    }
  }

  private async setBaseIn(folder: string, chosen?: string): Promise<void> {
    if (this.active) {
      vscode.window.showWarningMessage(
        '따라치기 중에는 기준점을 잡을 수 없어요. 먼저 Type Along: 세션 끝내기를 실행하세요.'
      );
      return;
    }
    const root = await git.findRepositoryRoot(folder);
    const repository = root
      ? {root}
      : await storage.prepareRepository(folder, chosen);
    if (!repository) {
      return;
    }
    if (await git.resolveCommit(repository, git.TARGET_REFERENCE)) {
      vscode.window.showWarningMessage(
        '끝내지 않은 따라치기 세션이 남아 있어서 기준점을 잡을 수 없어요. ' +
          'Type Along: 따라치기 시작으로 그 세션을 연 뒤 끝내세요.'
      );
      return;
    }
    if (!requireSaved(repository.root)) {
      return;
    }
    const head = await git.resolveCommit(repository, 'HEAD');
    await git.updateReference(
      repository,
      git.BASE_REFERENCE,
      await git.snapshotWorkingTree(repository, head, 'type-along base')
    );
    vscode.window.showInformationMessage(
      '지금 상태를 기준점으로 잡았어요. LLM 작업이 끝나면 Type Along: 따라치기 시작을 실행하세요.'
    );
  }

  async start(folder: string, confirm: boolean): Promise<void> {
    if (this.active || this.starting) {
      vscode.window.showInformationMessage(
        '이미 따라치기 중이에요. 새로 시작하려면 Type Along: 세션 끝내기를 먼저 실행하세요.'
      );
      return;
    }
    this.starting = true;
    try {
      await this.startSession(folder, confirm);
    } finally {
      this.starting = false;
    }
  }

  /**
   * 정답을 모두 읽은 뒤 target ref 를 저장하고, 그 뒤에만 작업 트리를 되돌린다.
   * 끝내지 않은 세션의 target ref 가 있으면 덮어쓰지 않고 이어서 연다.
   */
  private async startSession(folder: string, confirm: boolean): Promise<void> {
    const repositories = await findRepositories(folder);
    if (await this.resumeAnyKept(folder, repositories)) {
      return;
    }
    const repository = await chooseRepository(folder, repositories);
    if (!repository || !requireSaved(repository.root)) {
      return;
    }
    const savedBase = await git.resolveCommit(repository, git.BASE_REFERENCE);
    const base = savedBase ?? (await git.resolveCommit(repository, 'HEAD'));
    if (!base) {
      vscode.window.showWarningMessage(
        '기준점이 없어요. LLM에게 일을 시키기 전에 커밋하거나 Type Along: 기준점 잡기를 실행하세요.'
      );
      return;
    }
    const snapshot = await snapshotTarget(repository, base, confirm);
    if (!snapshot) {
      return;
    }
    const {target, files} = snapshot;
    const targets = await Targets.load(repository, target, files);
    const changes = await LlmChanges.load(repository, base, files, targets);
    if (
      this.active ||
      (await git.resolveCommit(repository, git.TARGET_REFERENCE))
    ) {
      vscode.window.showWarningMessage(
        '그사이 다른 따라치기 세션이 열렸어요. 다시 실행하세요.'
      );
      return;
    }
    await git.updateReference(repository, git.TARGET_REFERENCE, target);
    if (!savedBase) {
      await git.updateReference(repository, git.BASE_REFERENCE, base);
    }
    await revertWorkingTree(repository, base, target, files);
    this.open(repository, base, target, files, targets, changes);
  }

  /**
   * repositories 중 끝내지 않은 세션의 target ref 가 있는 것이 있으면 true 를 돌려준다.
   * 그 저장소 안에 저장하지 않은 문서가 있으면 알리고 열지 않고, 없으면 세션을 이어서 연다.
   */
  private async resumeAnyKept(
    folder: string,
    repositories: git.Repository[]
  ): Promise<boolean> {
    for (const candidate of repositories) {
      const kept = await git.resolveCommit(candidate, git.TARGET_REFERENCE);
      if (kept) {
        if (requireSaved(candidate.root)) {
          await this.resumeKept(folder, candidate, kept);
        }
        return true;
      }
    }
    return false;
  }

  private async resumeKept(
    folder: string,
    repository: git.Repository,
    kept: string
  ): Promise<void> {
    const commit = kept.slice(0, 10);
    const command = git.formatCommandPrefix(repository);
    try {
      await this.resume(folder);
    } catch (error) {
      throw new Error(
        `끝내지 않은 따라치기 세션(커밋 ${commit})을 열지 못했어요(${formatErrorMessage(error)}). ` +
          `되살리려면 ${command} restore --source=${commit} -- <경로>, ` +
          `세션을 버리려면 ${command} update-ref -d ${git.TARGET_REFERENCE} 와 ${command} update-ref -d ${git.BASE_REFERENCE}`,
        {cause: error}
      );
    }
    if (this.active) {
      vscode.window.showInformationMessage(
        '끝내지 않은 따라치기 세션이 있어서 이어서 열었어요. 새로 시작하려면 먼저 Type Along: 세션 끝내기를 실행하세요.'
      );
    }
  }

  async end(choice?: EndChoice): Promise<void> {
    const active = this.active;
    if (!active) {
      vscode.window.showInformationMessage('따라치기 중이 아니에요.');
      return;
    }
    if (this.ending) {
      return;
    }
    this.ending = true;
    try {
      await this.endSession(active, choice);
    } finally {
      this.ending = false;
    }
  }

  /** 따라칠 파일을 모두 다 치고 저장했으면 세션을 끝낸다. */
  async finishIfComplete(): Promise<void> {
    const active = this.active;
    if (!active || this.ending || !this.isComplete()) {
      return;
    }
    this.ending = true;
    try {
      await this.finish(active);
    } finally {
      this.ending = false;
    }
  }

  /**
   * 다 친 세션을 끝낸다. 숨은 저장소면 LLM 버전에서 따라친 파일만 디스크 내용으로 바꾼 커밋을 다음 기준점으로 남기고,
   * git 저장소면 기준점 ref 를 지워 다음 시작이 HEAD 를 기준점으로 쓰게 한다.
   * 세션 중 목록 밖에서 바뀐 파일은 다음 기준점에 넣지 않아 다음 시작에 나온다.
   */
  private async finish(active: ActiveSession): Promise<void> {
    const {repository} = active;
    let nextBase: string | undefined;
    if (repository.gitDirectory) {
      // LLM 이 지운 파일은 LLM 버전에도 디스크에도 없어서 경로에서 뺀다.
      const typed = active.files
        .filter(file => file.status !== 'D')
        .map(file => file.path);
      const head = await git.resolveCommit(repository, 'HEAD');
      nextBase = await git.snapshotPaths(
        repository,
        active.target,
        typed,
        head,
        'type-along base'
      );
    }
    // target 을 먼저 지운다. 기준점을 바꾸다 실패해도 이전 기준점이 남아 다음 시작이 더 많이 되돌릴 뿐이다.
    await git.deleteReference(repository, git.TARGET_REFERENCE);
    if (nextBase) {
      await git.updateReference(repository, git.BASE_REFERENCE, nextBase);
    } else {
      await git.deleteReference(repository, git.BASE_REFERENCE);
    }
    this.close();
    vscode.window.showInformationMessage(
      repository.gitDirectory
        ? '모든 파일을 다 쳐서 따라치기를 끝냈어요. 지금 상태를 다음 기준점으로 잡았으니 LLM에게 다시 시킨 뒤 따라치기 시작을 누르세요.'
        : '모든 파일을 다 쳐서 따라치기를 끝냈어요. 다음에 따라 치려면 LLM에게 시키기 전에 커밋하거나 기준점을 잡으세요.'
    );
  }

  private async endSession(
    active: ActiveSession,
    choice?: EndChoice
  ): Promise<void> {
    const unfinished = active.files.filter(
      file => !this.measureProgress(file).done
    );
    if (unfinished.length === 0 && active.repository.gitDirectory) {
      // 다음 기준점은 디스크 내용으로 만들기 때문에 다 친 문서를 먼저 저장한다.
      await saveDocuments(
        vscode.workspace.textDocuments.filter(
          document => document.isDirty && this.findFile(document.uri)
        )
      );
      await this.finish(active);
      return;
    }
    let fill = false;
    if (unfinished.length > 0) {
      const answer = choice ?? (await this.askEndChoice(unfinished));
      if (!answer) {
        return;
      }
      fill = answer === 'fill';
    }
    if (fill) {
      await fillWithTarget(
        active.repository,
        active.target,
        active.targets,
        unfinished
      );
    }
    await git.deleteReference(active.repository, git.TARGET_REFERENCE);
    await git.deleteReference(active.repository, git.BASE_REFERENCE);
    this.close();
    showEndMessage(active, fill, unfinished.length);
  }

  findFile(uri: vscode.Uri): git.ChangedFile | undefined {
    if (!this.active || uri.scheme !== 'file') {
      return undefined;
    }
    const relative = path
      .relative(this.active.repository.root, uri.fsPath)
      .split(path.sep)
      .join('/');
    return this.active.files.find(file => file.path === relative);
  }

  buildUri(file: git.ChangedFile): vscode.Uri {
    return vscode.Uri.file(
      path.join(this.active?.repository.root ?? '', file.path)
    );
  }

  /** 열린 문서와 정답의 diff. position 은 커서 자리다. 세션 파일이 아니면 undefined. */
  alignDocument(
    document: vscode.TextDocument,
    position?: vscode.Position
  ): Alignment | undefined {
    const file = this.findFile(document.uri);
    if (!this.active || !file) {
      return undefined;
    }
    return this.active.alignments.alignDocument(file, document, position);
  }

  /** 열린 문서가 있으면 그 내용으로, 없으면 디스크 파일로 판정한다. */
  measureProgress(file: git.ChangedFile): FileProgress {
    if (file.status === 'D') {
      const exists = existsSync(this.buildUri(file).fsPath);
      return {done: !exists, remaining: exists ? 1 : 0};
    }
    const alignment = this.alignFile(file);
    if (!alignment) {
      return {done: false, remaining: 0};
    }
    const practice = judgePractice(alignment);
    return {done: practice.done, remaining: practice.spots.length};
  }

  /** 세션 파일이 모두 다 쳐졌고 저장 안 된 세션 문서가 없는지. 숨은 저장소의 다음 기준점은 디스크 내용으로 만들기 때문에 저장까지 본다. */
  private isComplete(): boolean {
    const dirty = vscode.workspace.textDocuments.some(
      document => document.isDirty && this.findFile(document.uri)
    );
    return !dirty && this.files.every(file => this.measureProgress(file).done);
  }

  /** 열린 문서가 있으면 그 내용으로, 없으면 디스크 파일로 계산한 diff. 세션이 없으면 undefined. */
  alignFile(file: git.ChangedFile): Alignment | undefined {
    return this.active?.alignments.alignFile(file, this.buildUri(file));
  }

  private open(
    repository: git.Repository,
    base: string,
    target: string,
    files: git.ChangedFile[],
    targets: Targets,
    changes: LlmChanges
  ): void {
    this.active?.watcher.dispose();
    const watcher = vscode.workspace.createFileSystemWatcher(
      new vscode.RelativePattern(repository.root, '**/*')
    );
    const handleFileEvent = (uri: vscode.Uri) => {
      if (this.findFile(uri)) {
        this.scheduleProgress();
      }
    };
    watcher.onDidCreate(handleFileEvent);
    watcher.onDidChange(handleFileEvent);
    watcher.onDidDelete(handleFileEvent);
    this.active = {
      repository,
      base,
      target,
      files,
      targets,
      alignments: new Alignments(targets),
      changes,
      watcher,
    };
    this.activeChanged.fire(true);
  }

  private close(): void {
    this.active?.watcher.dispose();
    this.active = undefined;
    this.activeChanged.fire(false);
  }

  private scheduleProgress(): void {
    clearTimeout(this.progressTimer);
    this.progressTimer = setTimeout(
      () => this.progressChanged.fire(),
      PROGRESS_DELAY_MILLISECONDS
    );
  }

  private async askEndChoice(
    unfinished: git.ChangedFile[]
  ): Promise<EndChoice | undefined> {
    const fillLabel = 'LLM 버전으로 채우기';
    const keepLabel = '친 상태 그대로 두기';
    const answer = await vscode.window.showWarningMessage(
      `다 치지 않은 파일이 ${unfinished.length}개 있어요. 어떻게 끝낼까요?`,
      {modal: true, detail: unfinished.map(file => file.path).join('\n')},
      fillLabel,
      keepLabel
    );
    return answer === fillLabel
      ? 'fill'
      : answer === keepLabel
        ? 'keep'
        : undefined;
  }
}

function showEndMessage(
  active: ActiveSession,
  fill: boolean,
  unfinishedCount: number
): void {
  if (fill) {
    vscode.window.showInformationMessage(
      '따라치기를 끝냈어요. 다 치지 못한 파일은 LLM 버전으로 채웠어요.'
    );
  } else if (unfinishedCount > 0) {
    const commit = active.target.slice(0, 10);
    vscode.window.showInformationMessage(
      `따라치기를 끝냈어요. LLM 버전은 커밋 ${commit}에 있어요. ` +
        `이 커밋을 가리키는 ref 가 없어 2주가 지나면 git gc 가 지울 수 있으니, ` +
        `필요하면 ${git.formatCommandPrefix(active.repository)} restore --source=${commit} -- <경로> 로 되살리세요.`
    );
  } else {
    vscode.window.showInformationMessage(
      '따라치기를 끝냈어요. 모든 파일을 다 쳤어요.'
    );
  }
}
