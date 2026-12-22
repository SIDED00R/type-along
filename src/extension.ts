import {inspect} from 'node:util';

import * as vscode from 'vscode';

import {ChangedFilesView} from './editor/changed_files_view';
import {GhostProvider, NewlineHint} from './editor/ghost_provider';
import {goToNextSpot, openFile} from './editor/navigation';
import {NextWordCompletion} from './editor/next_word_completion';
import {PracticeMode} from './editor/practice_mode';
import {RedDecorations} from './editor/red_decorations';
import {RemainingStatus} from './editor/remaining_status';
import {SpotMarks} from './editor/spot_marks';
import {TargetMarks} from './editor/target_marks';
import {TargetSynchronizer} from './editor/target_synchronizer';
import {TargetView} from './editor/target_view';
import {formatErrorMessage} from './error_message';
import {changeStorageFolder} from './repository/change_storage';
import {AutoFinish} from './session/auto_finish';
import {EndChoice, Session} from './session/session';

/** 통합 테스트가 확장 내부 상태를 읽는 통로. */
export interface TypeAlongApi {
  session: Session;
}

export function activate(context: vscode.ExtensionContext): TypeAlongApi {
  const session = new Session();
  const view = new ChangedFilesView(session);
  const decorations = new RedDecorations(session);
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
    new TargetSynchronizer(session),
    new NewlineHint(session),
    new AutoFinish(session, report),
    vscode.window.createTreeView('typeAlong.files', {treeDataProvider: view}),
    vscode.languages.registerInlineCompletionItemProvider(
      {scheme: 'file'},
      new GhostProvider(session)
    ),
    vscode.languages.registerCompletionItemProvider(
      {scheme: 'file'},
      new NextWordCompletion(session),
      '.'
    ),
    session.onDidChangeActive(active =>
      report(active ? practice.enter() : practice.leave())
    ),
    ...registerCommands(session, targetView)
  );
  const folder = findWorkspaceFolder();
  if (folder) {
    report(session.resume(folder));
  }
  return {session};
}

export function deactivate() {}

function registerCommands(
  session: Session,
  targetView: TargetView
): vscode.Disposable[] {
  return [
    register('typeAlong.setBase', (options?: {folder?: string}) =>
      runWithFolder(folder => session.setBase(folder, options?.folder))
    ),
    register('typeAlong.changeStorage', (options?: {folder?: string}) =>
      changeStorageFolder(
        session.usesStorageFolder || session.isWorking,
        options?.folder
      )
    ),
    register('typeAlong.start', (options?: {confirm?: boolean}) =>
      runWithFolder(async folder => {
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
    ),
  ];
}

function register<HandlerArguments extends unknown[]>(
  command: string,
  handler: (...handlerArguments: HandlerArguments) => Promise<void>
): vscode.Disposable {
  return vscode.commands.registerCommand(
    command,
    (...handlerArguments: HandlerArguments) =>
      report(handler(...handlerArguments))
  );
}

async function report(task: Promise<void>): Promise<void> {
  try {
    await task;
  } catch (error) {
    // 실측: 확장 호스트 콘솔은 Error 의 stack 만 넘겨 cause 가 빠진다.
    console.error(`Type Along: ${inspect(error)}`);
    vscode.window.showErrorMessage(`Type Along: ${formatErrorMessage(error)}`);
  }
}

async function runWithFolder(
  action: (folder: string) => Promise<void>
): Promise<void> {
  const folder = findWorkspaceFolder();
  if (!folder) {
    vscode.window.showWarningMessage('폴더를 먼저 여세요.');
    return;
  }
  await action(folder);
}

function findWorkspaceFolder(): string | undefined {
  return vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
}
