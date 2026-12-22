import * as assert from 'node:assert';
import {execFileSync} from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import * as path from 'node:path';

import * as vscode from 'vscode';

import type {TypeAlongApi} from '../extension';
import {Session} from '../session/session';

const ROOT = vscode.workspace.workspaceFolders![0].uri.fsPath;

const GO_HELLO = `package main

import "fmt"

func main() {
	fmt.Println("hello")
}
`;

const CALCULATOR_BASE = `package calc

// Add returns the sum of a and b.
func Add(a, b int) int {
	return a + b
}

// Sub returns a minus b.
func Sub(a, b int) int {
	return a - b
}

// Mul returns a times b.
func Mul(a, b int) int {
	return a * b
}
`;

const CALCULATOR_LLM = `package calc

import "errors"

// ErrDivideByZero is returned when dividing by zero.
var ErrDivideByZero = errors.New("divide by zero")

// Add returns the sum of a and b.
func Add(a, b int) int {
	return a + b
}

// Mul returns a times b.
func Mul(a, b int) int {
	return a * b
}

// Div returns a divided by b.
func Div(a, b int) (int, error) {
	if b == 0 {
		return 0, ErrDivideByZero
	}
	return a / b, nil
}
`;

function runGit(...gitArguments: string[]): string {
  return execFileSync('git', gitArguments, {cwd: ROOT, encoding: 'utf8'});
}

function writeFile(file: string, text: string): void {
  const fullPath = path.join(ROOT, file);
  mkdirSync(path.dirname(fullPath), {recursive: true});
  writeFileSync(fullPath, text);
}

function readFile(file: string): string {
  return readFileSync(path.join(ROOT, file), 'utf8').replace(/\r\n/g, '\n');
}

function commitAll(message: string): void {
  runGit('add', '-A');
  runGit(
    '-c',
    'commit.gpgsign=false',
    'commit',
    '-q',
    '--allow-empty',
    '-m',
    message
  );
}

function sleep(milliseconds: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, milliseconds));
}

/** condition 이 참이 될 때까지 5초 기다린다. */
async function waitUntil(condition: () => boolean): Promise<void> {
  for (let wait = 0; wait < 50 && !condition(); wait++) {
    await sleep(100);
  }
}

async function activateExtension(): Promise<TypeAlongApi> {
  const extension = vscode.extensions.getExtension<TypeAlongApi>(
    'sided00r.type-along'
  );
  assert.ok(extension, '확장을 찾지 못함');
  return extension.activate();
}

async function start(): Promise<TypeAlongApi> {
  await vscode.commands.executeCommand('typeAlong.start', {confirm: false});
  const api = await activateExtension();
  assert.ok(api.session.isActive, '세션이 시작되지 않음');
  return api;
}

/** file 을 before 로 커밋한 뒤 after 로 바꿔 LLM 이 고친 상태를 만든다. */
function changeAfterCommit(file: string, before: string, after: string): void {
  writeFile(file, before);
  commitAll(`${file} base`);
  writeFile(file, after);
}

suite('Type Along', () => {
  suiteSetup(() => {
    runGit('init', '-q');
    runGit('config', 'user.name', 'test');
    runGit('config', 'user.email', 'test@example.com');
    commitAll('init');
  });

  teardown(async () => {
    const {session} = await activateExtension();
    if (session.isActive) {
      await vscode.commands.executeCommand('typeAlong.end', {choice: 'keep'});
    }
    await vscode.commands.executeCommand('workbench.action.files.saveAll');
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    commitAll('cleanup');
  });

  registerStartRevertTests();
  registerStartGitStateTests();
  registerFillTests();
  registerEndTests();
  registerKeptTargetTests();
});

function registerStartRevertTests(): void {
  test('start restores modified file to base content', async () => {
    changeAfterCommit('start-restore/a.txt', 'a1\n', 'a1\na2\n');

    await start();

    assert.strictEqual(readFile('start-restore/a.txt'), 'a1\n');
  });

  test('start empties file added by llm', async () => {
    writeFile('start-added/new.txt', 'new\n');

    await start();

    assert.strictEqual(readFile('start-added/new.txt'), '');
  });

  test('start restores file deleted by llm to base content', async () => {
    writeFile('start-deleted/old.txt', 'old\n');
    commitAll('start-deleted base');
    rmSync(path.join(ROOT, 'start-deleted/old.txt'));

    await start();

    assert.strictEqual(readFile('start-deleted/old.txt'), 'old\n');
  });
}

function registerStartGitStateTests(): void {
  test('start keeps llm version in target ref', async () => {
    changeAfterCommit('start-target/a.txt', 'a1\n', 'a1\na2\n');

    await start();

    assert.strictEqual(
      runGit('show', 'refs/type-along/target:start-target/a.txt'),
      'a1\na2\n'
    );
  });

  test('start leaves real index untouched', async () => {
    changeAfterCommit('start-index/a.txt', 'a1\n', 'a1\na2\n');

    await start();

    assert.strictEqual(runGit('diff', '--cached', '--name-only'), '');
  });
}

function registerFillTests(): void {
  test('end with fill writes llm version into open typed document', async () => {
    writeFile('fill-open/hello.go', GO_HELLO);
    await start();
    await vscode.commands.executeCommand(
      'typeAlong.openFile',
      'fill-open/hello.go'
    );
    await vscode.commands.executeCommand('type', {text: 'package'});

    await vscode.commands.executeCommand('typeAlong.end', {choice: 'fill'});

    assert.strictEqual(readFile('fill-open/hello.go'), GO_HELLO);
  });

  test('end with fill without open documents restores llm version', async () => {
    changeAfterCommit('fill-closed/calc.go', CALCULATOR_BASE, CALCULATOR_LLM);
    await start();

    await vscode.commands.executeCommand('typeAlong.end', {choice: 'fill'});

    assert.strictEqual(readFile('fill-closed/calc.go'), CALCULATOR_LLM);
  });

  test('end with fill deletes file removed by llm when only deletions remain', async () => {
    writeFile('fill-delete/keep.txt', 'keep\n');
    writeFile('fill-delete/old.txt', 'old\n');
    commitAll('fill-delete base');
    rmSync(path.join(ROOT, 'fill-delete/old.txt'));
    await start();

    await vscode.commands.executeCommand('typeAlong.end', {choice: 'fill'});

    assert.strictEqual(
      existsSync(path.join(ROOT, 'fill-delete/old.txt')),
      false
    );
  });
}

function registerEndTests(): void {
  test('end with unfinished files deletes target and base refs', async () => {
    changeAfterCommit('end-refs/calc.go', CALCULATOR_BASE, CALCULATOR_LLM);
    await start();

    await vscode.commands.executeCommand('typeAlong.end', {choice: 'keep'});

    assert.strictEqual(
      runGit('for-each-ref', '--format=%(refname)', 'refs/type-along/'),
      ''
    );
  });

  test('end with keep leaves files as typed', async () => {
    changeAfterCommit('keep-files/calc.go', CALCULATOR_BASE, CALCULATOR_LLM);
    await start();

    await vscode.commands.executeCommand('typeAlong.end', {choice: 'keep'});

    assert.strictEqual(readFile('keep-files/calc.go'), CALCULATOR_BASE);
  });

  test('saving fully typed files ends session and deletes both refs', async () => {
    changeAfterCommit('finish/a.txt', 'a\n', 'a\nA\n');
    const api = await start();
    const document = await vscode.workspace.openTextDocument(
      path.join(ROOT, 'finish', 'a.txt')
    );
    const edit = new vscode.WorkspaceEdit();
    edit.insert(document.uri, new vscode.Position(1, 0), 'A\n');
    await vscode.workspace.applyEdit(edit);

    await document.save();
    await waitUntil(() => !api.session.isActive);

    assert.strictEqual(
      runGit('for-each-ref', '--format=%(refname)', 'refs/type-along/'),
      ''
    );
  });
}

function registerKeptTargetTests(): void {
  test('start with kept target ref leaves it unchanged', async () => {
    changeAfterCommit('kept-ref/a.txt', 'a\nb\n', 'a\nB\n');
    await start();
    const target = runGit('rev-parse', 'refs/type-along/target').trim();
    writeFile('kept-ref/a.txt', 'x\nB\n');
    const reloaded = new Session();
    try {
      await reloaded.start(ROOT, false);

      assert.strictEqual(
        runGit('rev-parse', 'refs/type-along/target').trim(),
        target
      );
    } finally {
      reloaded.dispose();
    }
  });
}
