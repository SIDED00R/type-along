import {existsSync, promises as fs, readFileSync} from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import {
  align,
  findOffset,
  matchFinalNewline,
  normalizeLineEndings,
  Operation,
} from './aligner';
import {findCommentRanges} from './comments';
import * as git from './git';
import {LlmChanges} from './llm_changes';
import {judgePractice} from './practice';
import * as storage from './storage';
import {stripByteOrderMark, Targets} from './targets';

export interface Alignment {
  file: git.ChangedFile;
  /** 줄바꿈을 LF 로 맞춘 문서 텍스트. */
  documentText: string;
  /** 파일 끝 줄바꿈을 문서에 맞춘 정답. */
  target: string;
  operations: Operation[];
  /** diff 를 계산할 때 준 커서의 문서 위치. */
  cursor: number | undefined;
  /** 문서와 정답의 주석 범위. */
  documentComments: Array<[number, number]>;
  targetComments: Array<[number, number]>;
}

export interface FileProgress {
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
  changes: LlmChanges;
  watcher: vscode.FileSystemWatcher;
}

export const STATUS_LABEL: Record<git.ChangeStatus, string> = {
  A: '추가',
  M: '수정',
  D: '삭제',
};
const PROGRESS_DELAY_MILLISECONDS = 50;

export class Session implements vscode.Disposable {
  private active: ActiveSession | undefined;
  private starting = false;
  private settingBase = false;
  private ending = false;
  private readonly alignments = new Map<
    string,
    {version: number; alignment: Alignment}
  >();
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
        this.alignments.delete(document.uri.toString())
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
    for (const repository of await this.findRepositories(folder)) {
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
    if (!this.requireSaved(repository.root)) {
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
    const repositories = await this.findRepositories(folder);
    if (await this.resumeAnyKept(folder, repositories)) {
      return;
    }
    const repository = await this.chooseRepository(folder, repositories);
    if (!repository || !this.requireSaved(repository.root)) {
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
    const snapshot = await this.snapshotTarget(repository, base, confirm);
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

  /** repositories 중 끝내지 않은 세션의 target ref 가 있는 것이 있으면 이어서 열고 true 를 돌려준다. */
  private async resumeAnyKept(
    folder: string,
    repositories: git.Repository[]
  ): Promise<boolean> {
    for (const candidate of repositories) {
      const kept = await git.resolveCommit(candidate, git.TARGET_REFERENCE);
      if (kept) {
        if (this.requireSaved(candidate.root)) {
          await this.resumeKept(folder, candidate, kept);
        }
        return true;
      }
    }
    return false;
  }

  /**
   * 작업 트리를 스냅샷한 커밋과 그 커밋이 base 와 다른 파일.
   * 다른 파일이 없거나, confirm 일 때 사용자가 되돌리기를 거절하거나 확인하는 동안 파일 목록이 달라졌으면 undefined 다.
   */
  private async snapshotTarget(
    repository: git.Repository,
    base: string,
    confirm: boolean
  ): Promise<{target: string; files: git.ChangedFile[]} | undefined> {
    await storage.refreshExcludes(repository);
    const target = await git.snapshotWorkingTree(
      repository,
      base,
      'type-along target'
    );
    const files = await git.listChangedFiles(repository, base, target);
    if (files.length === 0) {
      vscode.window.showInformationMessage('기준점과 달라진 파일이 없어요.');
      return undefined;
    }
    if (!confirm) {
      return {target, files};
    }
    if (!(await this.confirmRevert(files))) {
      return undefined;
    }
    // 확인 창이 떠 있는 동안 디스크에 쓰인 내용도 보관하도록 다시 스냅샷한다.
    const again = await git.snapshotWorkingTree(
      repository,
      base,
      'type-along target'
    );
    const againFiles = await git.listChangedFiles(repository, base, again);
    if (!haveSameFiles(files, againFiles)) {
      vscode.window.showWarningMessage(
        '확인하는 동안 바뀐 파일 목록이 달라졌어요. LLM 작업이 끝난 뒤 다시 실행하세요.'
      );
      return undefined;
    }
    return {target: again, files: againFiles};
  }

  /**
   * 따라칠 저장소. git 저장소면 그것을, 숨은 저장소면 기준점이 있는 것 중 하나를 고른다.
   * 기준점이 있는 숨은 저장소가 여럿이면 따라칠 파일이 기준점과 달라진 것과 확인하지 못한 것만 남기고, 그것도 여럿이면 사용자에게 묻는다.
   */
  private async chooseRepository(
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
          `세션을 버리려면 ${command} update-ref -d ${git.TARGET_REFERENCE} 와 ${command} update-ref -d ${git.BASE_REFERENCE}`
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
      await this.save(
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
      await this.fill(active, unfinished);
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

  /** 열린 문서와 정답의 diff. 문서 version 과 커서 위치가 같으면 계산해 둔 것을 돌려준다. */
  alignDocument(
    document: vscode.TextDocument,
    position?: vscode.Position
  ): Alignment | undefined {
    const file = this.findFile(document.uri);
    if (!this.active || !file) {
      return undefined;
    }
    const key = document.uri.toString();
    const cached = this.alignments.get(key);
    const sameVersion = cached?.version === document.version;
    const documentText = sameVersion
      ? cached.alignment.documentText
      : normalizeLineEndings(document.getText());
    const cursor = position && findOffset(documentText, position);
    if (sameVersion && cached.alignment.cursor === cursor) {
      return cached.alignment;
    }
    const target = matchFinalNewline(
      this.active.targets.readText(file.path),
      documentText
    );
    const documentComments = sameVersion
      ? cached.alignment.documentComments
      : findCommentRanges(documentText, file.path);
    const targetComments = sameVersion
      ? cached.alignment.targetComments
      : findCommentRanges(target, file.path);
    const alignment = {
      file,
      documentText,
      target,
      operations: align(documentText, target, cursor),
      cursor,
      documentComments,
      targetComments,
    };
    this.alignments.set(key, {version: document.version, alignment});
    return alignment;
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

  /** 열린 문서가 있으면 그 내용으로, 없으면 디스크 파일로 계산한 diff. */
  alignFile(file: git.ChangedFile): Alignment | undefined {
    const uri = this.buildUri(file);
    const document = this.findOpenDocument(uri);
    return document ? this.alignDocument(document) : this.alignDisk(file, uri);
  }

  private alignDisk(
    file: git.ChangedFile,
    uri: vscode.Uri
  ): Alignment | undefined {
    if (!this.active) {
      return undefined;
    }
    const text = existsSync(uri.fsPath) ? readFileSync(uri.fsPath, 'utf8') : '';
    const documentText = normalizeLineEndings(stripByteOrderMark(text));
    const target = matchFinalNewline(
      this.active.targets.readText(file.path),
      documentText
    );
    return {
      file,
      documentText,
      target,
      operations: align(documentText, target),
      cursor: undefined,
      documentComments: findCommentRanges(documentText, file.path),
      targetComments: findCommentRanges(target, file.path),
    };
  }

  private findOpenDocument(uri: vscode.Uri): vscode.TextDocument | undefined {
    return vscode.workspace.textDocuments.find(
      document => document.uri.toString() === uri.toString()
    );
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
    const onFileEvent = (uri: vscode.Uri) => {
      if (this.findFile(uri)) {
        this.scheduleProgress();
      }
    };
    watcher.onDidCreate(onFileEvent);
    watcher.onDidChange(onFileEvent);
    watcher.onDidDelete(onFileEvent);
    this.active = {repository, base, target, files, targets, changes, watcher};
    this.alignments.clear();
    this.activeChanged.fire(true);
  }

  private close(): void {
    this.active?.watcher.dispose();
    this.active = undefined;
    this.alignments.clear();
    this.activeChanged.fire(false);
  }

  private scheduleProgress(): void {
    clearTimeout(this.progressTimer);
    this.progressTimer = setTimeout(
      () => this.progressChanged.fire(),
      PROGRESS_DELAY_MILLISECONDS
    );
  }

  /** folder 가 든 git 저장소. 없으면 저장 폴더의 숨은 저장소 중 작업 폴더가 folder 안에 있는 것들. */
  private async findRepositories(folder: string): Promise<git.Repository[]> {
    const root = await git.findRepositoryRoot(folder);
    return root ? [{root}] : storage.findRepositoriesWithin(folder);
  }

  /** 스냅샷은 디스크 내용으로 만들기 때문에 저장 안 된 문서가 있으면 멈춘다. */
  private requireSaved(root: string): boolean {
    const dirty = vscode.workspace.textDocuments
      .filter(document => document.isDirty && document.uri.scheme === 'file')
      .map(document => path.relative(root, document.uri.fsPath))
      .filter(
        relative =>
          relative !== '..' &&
          !relative.startsWith(`..${path.sep}`) &&
          !path.isAbsolute(relative)
      );
    if (dirty.length > 0) {
      vscode.window.showWarningMessage(
        `저장하지 않은 파일이 있어요: ${dirty.join(', ')}. 저장한 뒤 다시 실행하세요.`
      );
      return false;
    }
    return true;
  }

  private async confirmRevert(files: git.ChangedFile[]): Promise<boolean> {
    const list = files
      .map(file => `${STATUS_LABEL[file.status]}  ${file.path}`)
      .join('\n');
    const answer = await vscode.window.showWarningMessage(
      `바뀐 파일 ${files.length}개를 기준점으로 되돌릴까요?`,
      {
        modal: true,
        detail: `${list}\n\nLLM이 만든 내용은 git에 보관해 두고, 되돌린 파일을 하나씩 따라 칩니다. 새 파일은 빈 파일이 됩니다.`,
      },
      '되돌리기'
    );
    return answer === '되돌리기';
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

  private async fill(
    active: ActiveSession,
    unfinished: git.ChangedFile[]
  ): Promise<void> {
    const edit = new vscode.WorkspaceEdit();
    const editedDocuments: vscode.TextDocument[] = [];
    const closedFiles: string[] = [];
    for (const file of unfinished) {
      const uri = this.buildUri(file);
      const document = this.findOpenDocument(uri);
      if (file.status === 'D') {
        edit.deleteFile(uri, {ignoreIfNotExists: true});
      } else if (document) {
        const text = active.targets.readText(file.path);
        const fullRange = new vscode.Range(
          document.positionAt(0),
          document.positionAt(document.getText().length)
        );
        edit.replace(
          uri,
          fullRange,
          document.eol === vscode.EndOfLine.CRLF
            ? text.replace(/\n/g, '\r\n')
            : text
        );
        editedDocuments.push(document);
      } else {
        closedFiles.push(file.path);
      }
    }
    // 빈 WorkspaceEdit 은 applyEdit 가 false 를 돌려주고, WorkspaceEdit.size 는 파일 삭제를 세지 않는다.
    const hasEdits =
      editedDocuments.length > 0 ||
      unfinished.some(file => file.status === 'D');
    if (hasEdits && !(await vscode.workspace.applyEdit(edit))) {
      throw new Error(
        'LLM 버전으로 채우지 못했어요. 파일을 잡고 있는 프로그램이 없는지 확인한 뒤 다시 실행하세요.'
      );
    }
    await this.save(editedDocuments);
    await git.restoreWorkingTree(active.repository, active.target, closedFiles);
  }

  private async save(documents: vscode.TextDocument[]): Promise<void> {
    for (const document of documents) {
      if (!(await document.save())) {
        throw new Error(
          `${vscode.workspace.asRelativePath(document.uri)} 를 저장하지 못했어요. 다시 실행하세요.`
        );
      }
    }
  }
}

/** 바뀐 파일을 base 내용으로 되돌리고 새 파일은 빈 파일로 둔다. 실패하면 LLM 버전을 되살리는 방법을 담아 던진다. */
async function revertWorkingTree(
  repository: git.Repository,
  base: string,
  target: string,
  files: git.ChangedFile[]
): Promise<void> {
  try {
    await git.restoreWorkingTree(
      repository,
      base,
      files.filter(file => file.status !== 'A').map(file => file.path)
    );
    for (const file of files.filter(file => file.status === 'A')) {
      await fs.writeFile(path.join(repository.root, file.path), '');
    }
  } catch (error) {
    const commit = target.slice(0, 10);
    throw new Error(
      `작업 트리를 되돌리다 실패했어요(${formatErrorMessage(error)}). LLM 버전은 커밋 ${commit}에 보관돼 있어요. ` +
        `Type Along: 따라치기 시작을 다시 실행하면 이어서 열고, ` +
        `되살리려면 ${git.formatCommandPrefix(repository)} restore --source=${commit} -- <경로>`
    );
  }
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
    } catch {
      // 확인하지 못한 폴더는 고를 거리에 남긴다.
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

function haveSameFiles(
  left: git.ChangedFile[],
  right: git.ChangedFile[]
): boolean {
  return (
    left.length === right.length &&
    left.every(
      (file, index) =>
        file.status === right[index].status && file.path === right[index].path
    )
  );
}

function formatErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
