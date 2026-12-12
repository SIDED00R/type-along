import * as vscode from 'vscode';
import {AutoFinish} from './autoFinish';
import {ChangedFilesView} from './changedFilesView';
import {RedDecorations} from './decorations';
import {GhostProvider} from './ghostProvider';
import {goToNextSpot, openFile} from './navigation';
import {NewlineHint} from './newlineHint';
import {NextWordCompletion} from './nextWordCompletion';
import {PracticeMode} from './practiceMode';
import {RemainingStatus} from './remainingStatus';
import {EndChoice, Session} from './session';
import {changeStorageFolder} from './changeStorage';
import {SpotMarks} from './spotMarks';
import {TargetMarks} from './targetMarks';
import {TargetSync} from './targetSync';
import {TargetView} from './targetView';

/** 통합 테스트가 확장 내부 상태를 읽는 통로. */
export interface TypeAlongApi {
  session: Session;
  ghost: GhostProvider;
  decorations: RedDecorations;
  spotMarks: SpotMarks;
  targetMarks: TargetMarks;
  status: RemainingStatus;
}

export function activate(context: vscode.ExtensionContext): TypeAlongApi {
  const session = new Session();
  const view = new ChangedFilesView(session);
  const decorations = new RedDecorations(session);
  const ghost = new GhostProvider(session);
  const practice = new PracticeMode(context.workspaceState);
  const targetView = new TargetView(session);
  const spotMarks = new SpotMarks(session, context.extensionUri);
  const targetMarks = new TargetMarks(session);
  const status = new RemainingStatus(session);
  context.subscriptions.push(
    session,
    view,
    decorations,
    targetView,
    spotMarks,
    targetMarks,
    status,
    new TargetSync(session),
    new NewlineHint(session),
    new AutoFinish(session, report),
    vscode.window.createTreeView('typeAlong.files', {treeDataProvider: view}),
    vscode.languages.registerInlineCompletionItemProvider(
      {scheme: 'file'},
      ghost
    ),
    vscode.languages.registerCompletionItemProvider(
      {scheme: 'file'},
      new NextWordCompletion(session),
      '.'
    ),
    session.onDidChangeActive(active =>
      report(active ? practice.enter() : practice.leave())
    ),
    register('typeAlong.setBase', (options?: {folder?: string}) =>
      withFolder(folder => session.setBase(folder, options?.folder))
    ),
    register('typeAlong.changeStorage', (options?: {folder?: string}) =>
      changeStorageFolder(
        session.usesStorageFolder || session.isWorking,
        options?.folder
      )
    ),
    register('typeAlong.start', (options?: {confirm?: boolean}) =>
      withFolder(async folder => {
        await session.start(folder, options?.confirm ?? true);
        if (session.isActive) {
          await vscode.commands.executeCommand('typeAlong.files.focus');
        }
      })
    ),
    register('typeAlong.nextSpot', () => goToNextSpot(session)),
    register('typeAlong.end', (options?: {choice?: EndChoice}) =>
      session.end(options?.choice)
    ),
    register('typeAlong.openFile', (file: string) => openFile(session, file)),
    register('typeAlong.showTarget', (resource?: unknown) =>
      targetView.show(resource)
    )
  );
  const folder = workspaceFolder();
  if (folder) {
    report(session.resume(folder));
  }
  return {session, ghost, decorations, spotMarks, targetMarks, status};
}

export function deactivate() {}

function register<Args extends unknown[]>(
  command: string,
  handler: (...args: Args) => Promise<void>
): vscode.Disposable {
  return vscode.commands.registerCommand(command, (...args: Args) =>
    report(handler(...args))
  );
}

async function report(task: Promise<void>): Promise<void> {
  try {
    await task;
  } catch (error) {
    vscode.window.showErrorMessage(
      `Type Along: ${error instanceof Error ? error.message : String(error)}`
    );
  }
}

async function withFolder(
  action: (folder: string) => Promise<void>
): Promise<void> {
  const folder = workspaceFolder();
  if (!folder) {
    vscode.window.showWarningMessage('폴더를 먼저 여세요.');
    return;
  }
  await action(folder);
}

function workspaceFolder(): string | undefined {
  return vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
}
