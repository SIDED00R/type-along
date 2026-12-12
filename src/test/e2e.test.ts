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
import type {ChangedFile} from '../git';
import {Session} from '../session';

const root = vscode.workspace.workspaceFolders![0].uri.fsPath;

function git(...args: string[]): string {
  return execFileSync('git', args, {cwd: root, encoding: 'utf8'});
}

function writeFile(file: string, text: string): void {
  const fullPath = path.join(root, file);
  mkdirSync(path.dirname(fullPath), {recursive: true});
  writeFileSync(fullPath, text);
}

function readFile(file: string): string {
  return readFileSync(path.join(root, file), 'utf8').replace(/\r\n/g, '\n');
}

function commitAll(message: string): void {
  git('add', '-A');
  git(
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

async function typeAlong(): Promise<TypeAlongApi> {
  const extension = vscode.extensions.getExtension<TypeAlongApi>(
    'sided00r.type-along'
  );
  assert.ok(extension, '확장을 찾지 못함');
  return extension.activate();
}

const GO_HELLO = `package main

import "fmt"

func main() {
	fmt.Println("hello")
}
`;

function ghostText(
  api: TypeAlongApi,
  editor: vscode.TextEditor
): string | undefined {
  const items = api.ghost.provideInlineCompletionItems(
    editor.document,
    editor.selection.active
  );
  return items?.[0]?.insertText as string | undefined;
}

function redRanges(
  api: TypeAlongApi,
  editor: vscode.TextEditor
): vscode.Range[] {
  const ranges = api.decorations.rangesFor(
    editor.document,
    editor.selection.active
  );
  if (!ranges) {
    return [];
  }
  return [
    ...ranges.characters,
    ...ranges.lines.map(
      range => editor.document.lineAt(range.start.line).rangeIncludingLineBreak
    ),
    ...ranges.newlines.map(
      range =>
        new vscode.Range(
          range.start,
          range.start.translate(1, 0).with({character: 0})
        )
    ),
  ];
}

/**
 * 회색 글자를 따라 치는 사용자. 회색 글자가 있으면 첫 글자를 type 명령으로 치고,
 * 없으면 빨강을 지우고, 빨강도 없으면 다음 칠 곳으로 간다. until 이 참이 되면(주지 않으면 파일이 완료되면) 멈춘다.
 */
async function followGhost(
  api: TypeAlongApi,
  editor: vscode.TextEditor,
  file: ChangedFile,
  limit: number,
  until = () => api.session.progress(file).done
): Promise<{steps: number; red: string[]}> {
  const red: string[] = [];
  let steps = 0;
  while (!until() && steps < limit) {
    const text = ghostText(api, editor);
    const wrong = redRanges(api, editor);
    if (text) {
      await vscode.commands.executeCommand('type', {text: text[0]});
    } else if (wrong.length > 0) {
      red.push(editor.document.getText(wrong[0]));
      await editor.edit(builder => builder.delete(wrong[0]));
    } else {
      await vscode.commands.executeCommand('typeAlong.nextSpot');
    }
    steps++;
  }
  return {steps, red};
}

const CALC_BASE = `package calc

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

const CALC_LLM = `package calc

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

const MARKS_BASE = `USAGE = [
    "add",
]


def add():
    pass


def main():
    if command == "add":
        add()
`;

const MARKS_LLM = `USAGE = [
    "add",
    "clear",
]


def add():
    pass


def clear():
    save([])


def main():
    if command == "add":
        add()
    elif command == "clear":
        clear()
`;

/** 상태 표시줄 글자가 expected 가 될 때까지 2초 기다린 뒤의 글자. */
async function statusText(
  api: TypeAlongApi,
  expected: string
): Promise<string> {
  for (let wait = 0; wait < 20 && api.status.item.text !== expected; wait++) {
    await sleep(100);
  }
  return api.status.item.text;
}

async function start(): Promise<TypeAlongApi> {
  await vscode.commands.executeCommand('typeAlong.start', {confirm: false});
  const api = await typeAlong();
  assert.ok(api.session.isActive, '세션이 시작되지 않음');
  return api;
}

suite('Type Along', () => {
  suiteSetup(() => {
    git('init', '-q');
    git('config', 'user.name', 'test');
    git('config', 'user.email', 'test@example.com');
    commitAll('init');
  });

  teardown(async () => {
    const {session} = await typeAlong();
    if (session.isActive) {
      await vscode.commands.executeCommand('typeAlong.end', {choice: 'keep'});
    }
    await vscode.commands.executeCommand('workbench.action.files.saveAll');
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    commitAll('cleanup');
  });

  test('M1: 파일 2개 수정, 1개 추가 후 시작하면 목록 3개, 작업 트리는 기준점, LLM 버전은 target ref', async () => {
    writeFile('m1/a.txt', 'a1\n');
    writeFile('m1/b.txt', 'b1\n');
    writeFile('m1/c.txt', 'c1\n');
    commitAll('m1 base');
    writeFile('m1/a.txt', 'a1\na2\n');
    writeFile('m1/b.txt', 'b2\n');
    writeFile('m1/new.txt', 'new\n');

    const {session} = await start();

    assert.deepStrictEqual(
      session.files.map(file => `${file.status} ${file.path}`).sort(),
      ['A m1/new.txt', 'M m1/a.txt', 'M m1/b.txt']
    );
    assert.strictEqual(readFile('m1/a.txt'), 'a1\n');
    assert.strictEqual(readFile('m1/b.txt'), 'b1\n');
    assert.strictEqual(readFile('m1/new.txt'), '');
    assert.strictEqual(
      git('show', 'refs/type-along/target:m1/a.txt'),
      'a1\na2\n'
    );
    assert.strictEqual(git('show', 'refs/type-along/target:m1/b.txt'), 'b2\n');
    assert.strictEqual(
      git('show', 'refs/type-along/target:m1/new.txt'),
      'new\n'
    );
    assert.strictEqual(
      git('diff', '--cached', '--name-only'),
      '',
      '실제 인덱스가 바뀜'
    );
  });

  test('M2: 추가된 파일을 열면 첫 줄이 회색 글자, 회색 글자를 따라 끝까지 치면 완료', async () => {
    writeFile('m2/keep.txt', 'keep\n');
    commitAll('m2 base');
    writeFile('m2/hello.go', GO_HELLO);
    const api = await start();
    const file = api.session.files.find(
      candidate => candidate.path === 'm2/hello.go'
    );
    assert.ok(file);

    await vscode.commands.executeCommand('typeAlong.openFile', 'm2/hello.go');
    const editor = vscode.window.activeTextEditor;
    assert.ok(editor);
    assert.strictEqual(editor.document.languageId, 'go');
    assert.deepStrictEqual(editor.selection.active, new vscode.Position(0, 0));
    assert.strictEqual(
      ghostText(api, editor),
      'package main\n\nimport "fmt"\n\nfunc main() {\n\tfmt.Println("hello")'
    );
    assert.strictEqual(api.session.progress(file).done, false);

    const {steps, red} = await followGhost(
      api,
      editor,
      file,
      GO_HELLO.length * 2
    );
    const typed = editor.document.getText().replace(/\r\n/g, '\n');
    console.log(
      `    따라 친 횟수 ${steps}, 정답 글자 수 ${GO_HELLO.length}, 지운 빨강 ${JSON.stringify(red)}`
    );
    assert.strictEqual(api.session.progress(file).done, true);
    assert.strictEqual(typed.replace(/\n$/, ''), GO_HELLO.replace(/\n$/, ''));
    assert.ok(
      red.every(text => text.trim() === ''),
      `공백이 아닌 빨강을 지움: ${JSON.stringify(red)}`
    );
  });

  test('M3: 기존 파일 3곳이 바뀌면 다음 칠 곳으로 3곳을 돌고, 지울 줄까지 지우면 완료', async () => {
    writeFile('m3/calc.go', CALC_BASE);
    commitAll('m3 base');
    writeFile('m3/calc.go', CALC_LLM);
    const api = await start();
    const file = api.session.files.find(
      candidate => candidate.path === 'm3/calc.go'
    );
    assert.ok(file);
    assert.strictEqual(file.status, 'M');
    assert.strictEqual(api.session.progress(file).remaining, 3);

    await vscode.commands.executeCommand('typeAlong.openFile', 'm3/calc.go');
    const editor = vscode.window.activeTextEditor;
    assert.ok(editor);
    const visited = [editor.selection.active.line];
    for (let move = 0; move < 3; move++) {
      await vscode.commands.executeCommand('typeAlong.nextSpot');
      visited.push(editor.selection.active.line);
    }
    const subLine = CALC_BASE.split('\n').indexOf('// Sub returns a minus b.');
    const lastLine = CALC_BASE.split('\n').length - 2;
    assert.deepStrictEqual(
      visited,
      [1, subLine, lastLine, 1],
      '세 곳을 돌고 처음으로 돌아온다'
    );
    await vscode.commands.executeCommand('typeAlong.nextSpot');
    const subRed = redRanges(api, editor)
      .map(range => editor.document.getText(range))
      .join('');
    assert.strictEqual(
      subRed.replace(/\r\n/g, '\n'),
      'func Sub(a, b int) int {\n\treturn a - b\n}\n\n',
      '주석 줄은 빨강이 아니다'
    );

    const {steps, red} = await followGhost(
      api,
      editor,
      file,
      CALC_LLM.length * 2
    );
    console.log(`    따라 친 횟수 ${steps}, 지운 빨강 ${JSON.stringify(red)}`);
    assert.strictEqual(api.session.progress(file).done, true);
    const codeLines = (text: string) =>
      text
        .replace(/\r\n/g, '\n')
        .split('\n')
        .filter(line => line.trim() !== '' && !line.trim().startsWith('//'));
    assert.deepStrictEqual(
      codeLines(editor.document.getText()),
      codeLines(CALC_LLM),
      '주석과 빈 줄을 빼면 LLM 버전과 같다'
    );
    assert.ok(
      red.some(text => text.includes('func Sub')),
      'Sub 함수를 지울 줄로 지웠다'
    );
  });

  test('칠 곳이 남은 줄은 여백 막대와 상태 표시줄 수로, 옆 창 LLM 버전은 다 친 줄과 남은 줄로 보인다', async () => {
    writeFile('marks/todo.py', MARKS_BASE);
    commitAll('marks base');
    writeFile('marks/todo.py', MARKS_LLM);
    const api = await start();
    const file = api.session.files.find(
      candidate => candidate.path === 'marks/todo.py'
    );
    assert.ok(file);
    await vscode.commands.executeCommand('typeAlong.openFile', 'marks/todo.py');
    const editor = vscode.window.activeTextEditor;
    assert.ok(editor);
    const spotLines = () =>
      api.spotMarks.linesFor(editor.document, editor.selection.active);
    const changed = [2, 10, 11, 12, 13, 17, 18];

    assert.deepStrictEqual(spotLines(), [1, 8, 11]);
    assert.strictEqual(
      await statusText(api, '$(edit) 따라치기 남은 곳 3'),
      '$(edit) 따라치기 남은 곳 3'
    );
    assert.strictEqual(api.status.item.command, 'typeAlong.nextSpot');
    assert.deepStrictEqual(api.targetMarks.linesFor(file), {
      done: [],
      remaining: changed,
    });

    await followGhost(
      api,
      editor,
      file,
      100,
      () => api.session.progress(file).remaining === 2
    );
    assert.deepStrictEqual(
      spotLines(),
      [9, 12],
      '다 친 곳의 막대는 사라지고 아래 칠 곳은 한 줄씩 밀린다'
    );
    assert.strictEqual(
      await statusText(api, '$(edit) 따라치기 남은 곳 2'),
      '$(edit) 따라치기 남은 곳 2'
    );
    assert.deepStrictEqual(api.targetMarks.linesFor(file), {
      done: [2],
      remaining: changed.slice(1),
    });

    await followGhost(api, editor, file, MARKS_LLM.length * 2);
    assert.strictEqual(api.session.progress(file).done, true);
    assert.deepStrictEqual(spotLines(), []);
    assert.strictEqual(
      await statusText(api, '$(pass-filled) 따라치기 완료'),
      '$(pass-filled) 따라치기 완료'
    );
    assert.strictEqual(api.status.item.command, undefined);
    assert.deepStrictEqual(api.targetMarks.linesFor(file), {
      done: changed,
      remaining: [],
    });
  });

  test('옆 창에서 건너뛰어도 되는 주석 줄은 다 친 줄로도 남은 줄로도 칠하지 않는다', async () => {
    writeFile('marks-note/a.py', 'x = 0\n');
    commitAll('marks-note base');
    writeFile('marks-note/a.py', '# 설명\nx = 1\n');
    const api = await start();
    const file = api.session.files.find(
      candidate => candidate.path === 'marks-note/a.py'
    );
    assert.ok(file);
    await vscode.commands.executeCommand(
      'typeAlong.openFile',
      'marks-note/a.py'
    );
    const editor = vscode.window.activeTextEditor;
    assert.ok(editor);
    assert.deepStrictEqual(api.targetMarks.linesFor(file), {
      done: [],
      remaining: [1],
    });

    await editor.edit(builder =>
      builder.replace(new vscode.Range(0, 4, 0, 5), '1')
    );

    assert.strictEqual(api.session.progress(file).done, true);
    assert.deepStrictEqual(api.targetMarks.linesFor(file), {
      done: [1],
      remaining: [],
    });
  });

  test('M4: 틀린 글자는 빨갛고 회색 글자는 그 뒤에 이어지며, 지우면 빨강이 사라진다', async () => {
    writeFile('m4/keep.txt', 'keep\n');
    commitAll('m4 base');
    writeFile('m4/hello.go', GO_HELLO);
    const api = await start();
    await vscode.commands.executeCommand('typeAlong.openFile', 'm4/hello.go');
    const editor = vscode.window.activeTextEditor;
    assert.ok(editor);
    const redText = () =>
      redRanges(api, editor).map(range => editor.document.getText(range));

    await vscode.commands.executeCommand('type', {text: 'pack'});
    assert.deepStrictEqual(redText(), []);
    await vscode.commands.executeCommand('type', {text: 'x'});
    assert.deepStrictEqual(redText(), ['x']);
    assert.strictEqual(
      ghostText(api, editor),
      'age main\n\nimport "fmt"\n\nfunc main() {\n\tfmt.Println("hello")'
    );
    await vscode.commands.executeCommand('type', {text: 'ag'});
    assert.deepStrictEqual(
      redText(),
      ['x'],
      '틀린 글자 뒤에 맞게 쳐도 빨강은 그대로'
    );

    await vscode.commands.executeCommand('deleteLeft');
    await vscode.commands.executeCommand('deleteLeft');
    await vscode.commands.executeCommand('deleteLeft');
    assert.deepStrictEqual(redText(), []);
    assert.strictEqual(
      ghostText(api, editor),
      'age main\n\nimport "fmt"\n\nfunc main() {\n\tfmt.Println("hello")'
    );
  });

  test('명령 팔레트의 LLM 버전 옆에 보기는 정답 전체를 옆 창에 열고 커서는 따라 치던 편집기에 둔다', async () => {
    writeFile('target/calc.go', CALC_BASE);
    commitAll('target base');
    writeFile('target/calc.go', CALC_LLM);
    await start();
    await vscode.commands.executeCommand(
      'typeAlong.openFile',
      'target/calc.go'
    );
    const practice = vscode.window.activeTextEditor;
    assert.ok(practice);
    const targetTabs = vscode.window.tabGroups.all
      .flatMap(group => group.tabs)
      .filter(
        tab =>
          tab.input instanceof vscode.TabInputText &&
          tab.input.uri.scheme === 'type-along-target'
      );
    await vscode.window.tabGroups.close(targetTabs);
    const targetVisible = () =>
      vscode.window.visibleTextEditors.some(
        editor => editor.document.uri.scheme === 'type-along-target'
      );
    for (let wait = 0; wait < 20 && targetVisible(); wait++) {
      await sleep(100);
    }

    await vscode.commands.executeCommand('typeAlong.showTarget');

    const side = vscode.window.visibleTextEditors.find(
      editor => editor.document.uri.scheme === 'type-along-target'
    );
    assert.ok(side, 'LLM 버전 편집기가 열리지 않음');
    assert.strictEqual(side.document.getText(), CALC_LLM);
    assert.strictEqual(side.document.languageId, 'go');
    assert.strictEqual(side.viewColumn, vscode.ViewColumn.Two);
    assert.strictEqual(
      vscode.window.activeTextEditor,
      practice,
      '커서는 따라 치던 편집기에 남는다'
    );
  });

  test('다른 그룹의 제목 줄 버튼처럼 URI 를 넘기면 그 파일의 LLM 버전을 그 그룹 옆에 연다', async () => {
    writeFile('target2/calc.go', CALC_BASE);
    commitAll('target2 base');
    writeFile('target2/calc.go', CALC_LLM);
    writeFile('target2/hello.go', GO_HELLO);
    const api = await start();
    const hello = api.session.files.find(
      candidate => candidate.path === 'target2/hello.go'
    );
    assert.ok(hello);
    const helloUri = api.session.uriFor(hello);
    await vscode.commands.executeCommand(
      'typeAlong.openFile',
      'target2/calc.go'
    );
    const practice = vscode.window.activeTextEditor;
    await vscode.window.showTextDocument(helloUri, {
      viewColumn: vscode.ViewColumn.Two,
      preview: false,
      preserveFocus: true,
    });
    assert.strictEqual(practice?.viewColumn, vscode.ViewColumn.One);
    assert.strictEqual(vscode.window.activeTextEditor, practice);

    await vscode.commands.executeCommand('typeAlong.showTarget', helloUri, {
      groupId: 2,
    });

    const side = vscode.window.visibleTextEditors.find(
      editor => editor.document.uri.scheme === 'type-along-target'
    );
    assert.ok(side, 'LLM 버전 편집기가 열리지 않음');
    assert.strictEqual(side.document.getText(), GO_HELLO);
    assert.strictEqual(side.viewColumn, vscode.ViewColumn.Three);
    assert.strictEqual(
      vscode.window.activeTextEditor,
      practice,
      '포커스는 옮기지 않는다'
    );
  });

  test('파일 끝 빈 줄에서 회색 글자는 끝 줄바꿈 없이 넘긴다', async () => {
    writeFile('tail/a.py', 'x = 1\n');
    commitAll('tail base');
    writeFile('tail/a.py', 'x = 1\ny = 2\n');
    const api = await start();
    await vscode.commands.executeCommand('typeAlong.openFile', 'tail/a.py');
    const editor = vscode.window.activeTextEditor;
    assert.ok(editor);
    editor.selection = new vscode.Selection(1, 0, 1, 0);

    assert.strictEqual(ghostText(api, editor), 'y = 2');
  });

  test('자동완성 목록에 정답의 다음 단어가 골라 둔 항목으로 들어간다', async () => {
    writeFile('complete/keep.txt', 'keep\n');
    commitAll('complete base');
    writeFile('complete/hello.go', GO_HELLO);
    await start();
    await vscode.commands.executeCommand(
      'typeAlong.openFile',
      'complete/hello.go'
    );
    const editor = vscode.window.activeTextEditor;
    assert.ok(editor);
    await vscode.commands.executeCommand('type', {text: 'pa'});

    const list = await vscode.commands.executeCommand<vscode.CompletionList>(
      'vscode.executeCompletionItemProvider',
      editor.document.uri,
      editor.selection.active
    );
    const ours = list.items.filter(
      item =>
        typeof item.label !== 'string' && item.label.description === '따라치기'
    );
    assert.strictEqual(ours.length, 1);
    assert.strictEqual(
      (ours[0].label as vscode.CompletionItemLabel).label,
      'package'
    );
    assert.strictEqual(ours[0].preselect, true);
    assert.deepStrictEqual(ours[0].range, new vscode.Range(0, 0, 0, 2));

    await vscode.commands.executeCommand('type', {text: 'x'});
    const wrong = await vscode.commands.executeCommand<vscode.CompletionList>(
      'vscode.executeCompletionItemProvider',
      editor.document.uri,
      editor.selection.active
    );
    assert.ok(
      wrong.items.every(
        item =>
          typeof item.label === 'string' ||
          item.label.description !== '따라치기'
      ),
      '틀린 글자 뒤에는 다음 단어를 내지 않는다'
    );
  });

  test('단어 가운데에서 다음 단어를 받으면 커서 뒤의 같은 단어 글자까지 바꿔 글자가 겹치지 않는다', async () => {
    writeFile('midword/a.py', 'total = cou\n');
    commitAll('midword base');
    writeFile('midword/a.py', 'total = count\n');
    await start();
    await vscode.commands.executeCommand('typeAlong.openFile', 'midword/a.py');
    const editor = vscode.window.activeTextEditor;
    assert.ok(editor);
    editor.selection = new vscode.Selection(0, 10, 0, 10);
    await vscode.commands.executeCommand('editor.action.triggerSuggest');
    await sleep(1200);

    await vscode.commands.executeCommand('acceptSelectedSuggestion');

    assert.strictEqual(editor.document.lineAt(0).text, 'total = count');
  });

  test('. 을 치면 다른 공급자의 목록에도 정답의 다음 단어가 골라져 들어간다', async () => {
    const otherProvider = vscode.languages.registerCompletionItemProvider(
      {scheme: 'file', pattern: '**/dot/*.py'},
      {
        provideCompletionItems: () =>
          ['abc', 'pardir', 'pathsep'].map(
            label =>
              new vscode.CompletionItem(label, vscode.CompletionItemKind.Field)
          ),
      },
      '.'
    );
    try {
      writeFile('dot/a.py', 'import os\n');
      commitAll('dot base');
      writeFile('dot/a.py', 'import os\nx = os.path\n');
      await start();
      await vscode.commands.executeCommand('typeAlong.openFile', 'dot/a.py');
      const editor = vscode.window.activeTextEditor;
      assert.ok(editor);
      editor.selection = new vscode.Selection(1, 0, 1, 0);
      for (const character of 'x = os') {
        await vscode.commands.executeCommand('type', {text: character});
      }
      await vscode.commands.executeCommand('hideSuggestWidget');
      await vscode.commands.executeCommand('type', {text: '.'});
      await sleep(1200);

      await vscode.commands.executeCommand('acceptSelectedSuggestion');

      assert.strictEqual(editor.document.lineAt(1).text, 'x = os.path');
    } finally {
      otherProvider.dispose();
    }
  });

  test('줄 시작부터 커서까지 공백뿐이면 정답보다 깊은 들여쓰기도 칠하지 않고, 내용을 치면 남는 들여쓰기가 빨강', async () => {
    const base = 'def f(x):\n    if x:\n        y = 1\n';
    writeFile('indent/a.py', base);
    commitAll('indent base');
    writeFile('indent/a.py', `${base}    return y\n`);
    const api = await start();
    await vscode.commands.executeCommand('typeAlong.openFile', 'indent/a.py');
    const editor = vscode.window.activeTextEditor;
    assert.ok(editor);
    await editor.edit(builder =>
      builder.insert(new vscode.Position(3, 0), '        ')
    );
    editor.selection = new vscode.Selection(3, 8, 3, 8);
    const redText = () =>
      redRanges(api, editor).map(range => editor.document.getText(range));

    assert.deepStrictEqual(redText(), []);
    await vscode.commands.executeCommand('type', {text: 'r'});
    assert.deepStrictEqual(redText(), ['    ']);
  });

  test('세션을 끝내면 열어 둔 LLM 버전 탭이 닫힌다', async () => {
    writeFile('target3/calc.go', CALC_BASE);
    commitAll('target3 base');
    writeFile('target3/calc.go', CALC_LLM);
    await start();
    await vscode.commands.executeCommand(
      'typeAlong.openFile',
      'target3/calc.go'
    );
    await vscode.commands.executeCommand('typeAlong.showTarget');
    const targetTabs = () =>
      vscode.window.tabGroups.all
        .flatMap(group => group.tabs)
        .filter(
          tab =>
            tab.input instanceof vscode.TabInputText &&
            tab.input.uri.scheme === 'type-along-target'
        );
    assert.strictEqual(targetTabs().length, 1);

    await vscode.commands.executeCommand('typeAlong.end', {choice: 'keep'});

    for (let wait = 0; wait < 20 && targetTabs().length > 0; wait++) {
      await sleep(100);
    }
    assert.strictEqual(targetTabs().length, 0, 'LLM 버전 탭이 남음');
  });

  test('M6: 세션 끝내기에서 LLM 버전으로 채우면 남은 파일이 LLM 버전이 되고 보관 ref 가 지워진다', async () => {
    writeFile('m6/calc.go', CALC_BASE);
    writeFile('m6/notes.txt', 'todo\n');
    commitAll('m6 base');
    writeFile('m6/calc.go', CALC_LLM);
    writeFile('m6/hello.go', GO_HELLO);
    rmSync(path.join(root, 'm6/notes.txt'));
    const api = await start();
    await vscode.commands.executeCommand('typeAlong.openFile', 'm6/hello.go');
    await vscode.commands.executeCommand('type', {text: 'package'});
    assert.ok(
      vscode.window.activeTextEditor?.document.isDirty,
      '친 상태로 저장 안 된 문서'
    );

    await vscode.commands.executeCommand('typeAlong.end', {choice: 'fill'});

    assert.strictEqual(api.session.isActive, false);
    assert.strictEqual(readFile('m6/calc.go'), CALC_LLM);
    assert.strictEqual(readFile('m6/hello.go'), GO_HELLO);
    assert.strictEqual(existsSync(path.join(root, 'm6/notes.txt')), false);
    assert.strictEqual(
      vscode.window.activeTextEditor?.document.isDirty,
      false,
      '채운 문서는 저장된다'
    );
    assert.throws(() =>
      git('rev-parse', '--verify', '--quiet', 'refs/type-along/target')
    );
    assert.throws(() =>
      git('rev-parse', '--verify', '--quiet', 'refs/type-along/base')
    );
  });

  test('M6: 친 상태 그대로 두고 끝내면 파일은 그대로이고 LLM 버전은 커밋에 남는다', async () => {
    writeFile('m6keep/calc.go', CALC_BASE);
    commitAll('m6keep base');
    writeFile('m6keep/calc.go', CALC_LLM);
    const api = await start();
    const target = git('rev-parse', 'refs/type-along/target').trim();

    await vscode.commands.executeCommand('typeAlong.end', {choice: 'keep'});

    assert.strictEqual(api.session.isActive, false);
    assert.strictEqual(readFile('m6keep/calc.go'), CALC_BASE);
    assert.throws(() =>
      git('rev-parse', '--verify', '--quiet', 'refs/type-along/target')
    );
    assert.strictEqual(git('show', `${target}:m6keep/calc.go`), CALC_LLM);
  });

  test('다 치고 저장하면 세션이 끝나고, git 저장소는 target·기준점 ref 를 모두 지운다', async () => {
    writeFile('finish/a.txt', 'a\n');
    commitAll('finish base');
    writeFile('finish/a.txt', 'a\nA\n');
    const api = await start();
    const document = await vscode.workspace.openTextDocument(
      path.join(root, 'finish', 'a.txt')
    );
    const edit = new vscode.WorkspaceEdit();
    edit.insert(document.uri, new vscode.Position(1, 0), 'A\n');
    assert.ok(await vscode.workspace.applyEdit(edit));

    await document.save();
    for (let wait = 0; wait < 50 && api.session.isActive; wait++) {
      await sleep(100);
    }

    assert.strictEqual(
      api.session.isActive,
      false,
      '다 치고 저장했는데 끝나지 않음'
    );
    assert.strictEqual(readFile('finish/a.txt'), 'a\nA\n');
    assert.throws(() =>
      git('rev-parse', '--verify', '--quiet', 'refs/type-along/target')
    );
    assert.throws(() =>
      git('rev-parse', '--verify', '--quiet', 'refs/type-along/base')
    );
  });

  test('LLM 이 지운 파일이 든 폴더를 VS Code 에서 폴더째 지워도 다 친 세션이 끝난다', async () => {
    writeFile('folder-delete/keep.txt', 'keep\n');
    writeFile('folder-delete/old/a.txt', 'old\n');
    commitAll('folder-delete base');
    rmSync(path.join(root, 'folder-delete/old'), {recursive: true});
    const api = await start();
    assert.deepStrictEqual(
      api.session.files.map(file => `${file.status} ${file.path}`),
      ['D folder-delete/old/a.txt']
    );
    const edit = new vscode.WorkspaceEdit();
    edit.deleteFile(vscode.Uri.file(path.join(root, 'folder-delete', 'old')), {
      recursive: true,
    });

    assert.ok(await vscode.workspace.applyEdit(edit));
    for (let wait = 0; wait < 50 && api.session.isActive; wait++) {
      await sleep(100);
    }

    assert.strictEqual(
      api.session.isActive,
      false,
      '폴더째 지웠는데 끝나지 않음'
    );
    assert.throws(() =>
      git('rev-parse', '--verify', '--quiet', 'refs/type-along/target')
    );
  });

  test('M6: 열린 파일 없이 LLM 버전으로 채워도 끝난다', async () => {
    writeFile('m6closed/calc.go', CALC_BASE);
    commitAll('m6closed base');
    writeFile('m6closed/calc.go', CALC_LLM);
    const api = await start();

    await vscode.commands.executeCommand('typeAlong.end', {choice: 'fill'});

    assert.strictEqual(api.session.isActive, false);
    assert.strictEqual(readFile('m6closed/calc.go'), CALC_LLM);
  });

  test('M6: LLM 이 지운 파일만 남았을 때 채우면 그 파일이 지워진다', async () => {
    writeFile('m6delete/keep.txt', 'keep\n');
    writeFile('m6delete/old.txt', 'old\n');
    commitAll('m6delete base');
    rmSync(path.join(root, 'm6delete/old.txt'));
    const api = await start();
    assert.strictEqual(
      existsSync(path.join(root, 'm6delete/old.txt')),
      true,
      '시작하면 기준점으로 되돌아온다'
    );

    await vscode.commands.executeCommand('typeAlong.end', {choice: 'fill'});

    assert.strictEqual(api.session.isActive, false);
    assert.strictEqual(existsSync(path.join(root, 'm6delete/old.txt')), false);
  });

  test('닫힌 UTF-8 BOM 파일도 디스크 내용이 LLM 버전과 같으면 완료다', async () => {
    writeFile('bomclosed/note.txt', '﻿one\n');
    commitAll('bomclosed base');
    writeFile('bomclosed/note.txt', '﻿one\ntwo\n');
    const api = await start();
    const file = api.session.files.find(
      candidate => candidate.path === 'bomclosed/note.txt'
    );
    assert.ok(file);
    assert.strictEqual(api.session.progress(file).done, false);
    writeFile('bomclosed/note.txt', '﻿one\ntwo\n');
    assert.strictEqual(api.session.progress(file).done, true);
  });

  test('끝내지 않은 세션의 target ref 가 있으면 시작은 덮어쓰지 않고 이어서 연다', async () => {
    writeFile('kept/a.txt', 'a\nb\n');
    commitAll('kept base');
    writeFile('kept/a.txt', 'a\nB\n');
    await start();
    const target = git('rev-parse', 'refs/type-along/target').trim();
    writeFile('kept/a.txt', 'x\nB\n');
    const reloaded = new Session();
    try {
      await reloaded.start(root, false);
      assert.strictEqual(reloaded.isActive, true, '보관된 세션을 이어서 연다');
      assert.strictEqual(
        git('rev-parse', 'refs/type-along/target').trim(),
        target,
        'target ref 가 그대로다'
      );
      assert.strictEqual(
        git('show', 'refs/type-along/target:kept/a.txt'),
        'a\nB\n'
      );
      assert.deepStrictEqual(
        [...reloaded.changedLines(reloaded.files[0])],
        [1],
        '이어서 열어도 기준점에서 LLM 이 바꾼 줄을 안다'
      );
    } finally {
      reloaded.dispose();
    }
  });

  test('주석은 틀려도 빨강이 아니고, 주석을 건너뛰고 코드만 쳐도 완료다', async () => {
    writeFile('comment/keep.txt', 'keep\n');
    commitAll('comment base');
    writeFile(
      'comment/tool.py',
      '"""도구 설명"""\n\nimport os  # 운영체제\n\n\ndef main():\n    # 현재 폴더\n    print(os.getcwd())\n'
    );
    const api = await start();
    const file = api.session.files.find(
      candidate => candidate.path === 'comment/tool.py'
    );
    assert.ok(file);
    await vscode.commands.executeCommand(
      'typeAlong.openFile',
      'comment/tool.py'
    );
    const editor = vscode.window.activeTextEditor;
    assert.ok(editor);

    await editor.edit(builder =>
      builder.insert(
        new vscode.Position(0, 0),
        '"""다른 설명"""\n\nimport os  # 다른 말\n'
      )
    );
    editor.selection = new vscode.Selection(2, 6, 2, 6);
    assert.deepStrictEqual(
      redRanges(api, editor).map(range => editor.document.getText(range)),
      [],
      '주석이 달라도 빨강 없음'
    );
    assert.strictEqual(
      api.session.progress(file).remaining,
      1,
      '주석 차이는 남은 곳으로 세지 않는다'
    );
    editor.selection = new vscode.Selection(0, 0, 0, 0);
    await vscode.commands.executeCommand('typeAlong.nextSpot');
    assert.strictEqual(
      editor.selection.active.line,
      2,
      '다음 칠 곳은 주석을 건너뛰고 빠진 코드 자리로 간다'
    );
    await editor.edit(builder =>
      builder.insert(
        new vscode.Position(3, 0),
        '\n\ndef main():\n    print(os.getcwd())\n'
      )
    );

    assert.strictEqual(
      api.session.progress(file).done,
      true,
      '주석을 건너뛰어도 완료'
    );
    await editor.edit(builder =>
      builder.replace(new vscode.Range(6, 10, 6, 12), 'xx')
    );
    assert.strictEqual(
      api.session.progress(file).done,
      false,
      '코드가 다르면 완료가 아님'
    );
    assert.deepStrictEqual(
      redRanges(api, editor).map(range => editor.document.getText(range)),
      ['xx']
    );
  });

  test('목록에서 파일을 열면 커서가 주석을 건너뛴 첫 칠 곳에 간다', async () => {
    writeFile('first/a.py', 'a = 0\nb = 0\n');
    commitAll('first base');
    writeFile('first/a.py', '# 설명\na = 0\nb = 1\n');
    await start();

    await vscode.commands.executeCommand('typeAlong.openFile', 'first/a.py');

    assert.strictEqual(
      vscode.window.activeTextEditor?.selection.active.line,
      1
    );
  });

  test('목록에서 파일을 열면 LLM 버전이 옆 창에 열리고, 커서를 옮기면 옆 창이 같은 높이로 따라간다', async () => {
    const base =
      Array.from({length: 200}, (_, index) => `line ${index}`).join('\n') +
      '\n';
    const added =
      Array.from({length: 10}, (_, index) => `new ${index}`).join('\n') + '\n';
    writeFile('sync/long.txt', base);
    commitAll('sync base');
    writeFile('sync/long.txt', added + base);
    await start();

    await vscode.commands.executeCommand('typeAlong.openFile', 'sync/long.txt');
    const practice = vscode.window.activeTextEditor;
    assert.ok(practice);
    await sleep(500);
    const side = () =>
      vscode.window.visibleTextEditors.find(
        editor => editor.document.uri.scheme === 'type-along-target'
      );
    assert.ok(side(), 'LLM 버전 옆 창이 자동으로 열리지 않음');
    assert.strictEqual(
      vscode.window.activeTextEditor,
      practice,
      '커서는 따라 치는 편집기에 남는다'
    );

    practice.revealRange(
      new vscode.Range(50, 0, 50, 0),
      vscode.TextEditorRevealType.AtTop
    );
    practice.selection = new vscode.Selection(52, 0, 52, 0);
    const offset = () =>
      side()!.visibleRanges[0].start.line -
      practice.visibleRanges[0].start.line;
    for (let wait = 0; wait < 30 && offset() !== 10; wait++) {
      await sleep(100);
    }
    const practiceTop = practice.visibleRanges[0].start.line;
    assert.strictEqual(practiceTop, 50, '파일 가운데에서 맞추는지 보려는 시험');
    const sideTop = side()!.visibleRanges[0].start.line;
    assert.strictEqual(
      sideTop - practiceTop,
      10,
      `옆 창 맨 위 ${sideTop}, 따라 치는 편집기 맨 위 ${practiceTop}`
    );

    const editorSettings = vscode.workspace.getConfiguration('editor');
    await editorSettings.update(
      'stickyScroll.enabled',
      false,
      vscode.ConfigurationTarget.Global
    );
    try {
      practice.revealRange(
        new vscode.Range(100, 0, 100, 0),
        vscode.TextEditorRevealType.AtTop
      );
      practice.selection = new vscode.Selection(102, 0, 102, 0);
      const settled = () =>
        practice.visibleRanges[0].start.line >= 90 && offset() === 10;
      for (let wait = 0; wait < 30 && !settled(); wait++) {
        await sleep(100);
      }
      assert.ok(
        practice.visibleRanges[0].start.line >= 90,
        '따라 치는 편집기를 아래로 옮긴 시험'
      );
      assert.strictEqual(offset(), 10, '끈적 스크롤을 꺼도 같은 높이');
    } finally {
      await editorSettings.update(
        'stickyScroll.enabled',
        undefined,
        vscode.ConfigurationTarget.Global
      );
    }
  });

  test('LLM 버전 옆 창에 포커스가 있을 때 목록에서 다른 파일을 열어도 편집기 그룹이 늘지 않는다', async () => {
    writeFile('groups/a.txt', 'a\n');
    writeFile('groups/b.txt', 'b\n');
    commitAll('groups base');
    writeFile('groups/a.txt', 'a\nA\n');
    writeFile('groups/b.txt', 'b\nB\n');
    await start();
    await vscode.commands.executeCommand('typeAlong.openFile', 'groups/a.txt');
    await sleep(300);
    await vscode.commands.executeCommand(
      'workbench.action.focusSecondEditorGroup'
    );
    assert.strictEqual(
      vscode.window.activeTextEditor?.document.uri.scheme,
      'type-along-target'
    );

    await vscode.commands.executeCommand('typeAlong.openFile', 'groups/b.txt');
    await sleep(300);

    assert.strictEqual(vscode.window.tabGroups.all.length, 2);
    assert.strictEqual(
      vscode.window.activeTextEditor?.document.uri.fsPath,
      path.join(root, 'groups', 'b.txt')
    );
    assert.strictEqual(
      vscode.window.activeTextEditor?.viewColumn,
      vscode.ViewColumn.One
    );
  });

  test('UTF-8 BOM 파일도 열어 둔 채 끝까지 치면 완료된다', async () => {
    writeFile('bom/note.txt', '﻿one\n');
    commitAll('bom base');
    writeFile('bom/note.txt', '﻿one\ntwo\n');
    const api = await start();
    const file = api.session.files.find(
      candidate => candidate.path === 'bom/note.txt'
    );
    assert.ok(file);
    await vscode.commands.executeCommand('typeAlong.openFile', 'bom/note.txt');
    const editor = vscode.window.activeTextEditor;
    assert.ok(editor);
    assert.strictEqual(ghostText(api, editor), '\ntwo');
    await vscode.commands.executeCommand('type', {text: '\n'});
    await vscode.commands.executeCommand('type', {text: 'two'});
    assert.strictEqual(api.session.progress(file).done, true);
  });
});
