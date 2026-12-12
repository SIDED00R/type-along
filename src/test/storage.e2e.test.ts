import * as assert from 'node:assert';
import {execFileSync, spawn} from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import {rm} from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import * as vscode from 'vscode';
import type {TypeAlongApi} from '../extension';
import {Session} from '../session';

const workspace = vscode.workspace.workspaceFolders![0].uri.fsPath;
const stores = path.resolve(workspace, '..', 'storage-stores');

function writeFile(file: string, text: string): void {
  const fullPath = path.join(workspace, file);
  mkdirSync(path.dirname(fullPath), {recursive: true});
  writeFileSync(fullPath, text);
}

function readFile(file: string): string {
  return readFileSync(path.join(workspace, file), 'utf8').replace(
    /\r\n/g,
    '\n'
  );
}

function git(gitDir: string, ...args: string[]): string {
  return execFileSync('git', [`--git-dir=${gitDir}`, ...args], {
    encoding: 'utf8',
  });
}

async function useStorage(name: string): Promise<string> {
  const folder = path.join(stores, name);
  await vscode.workspace
    .getConfiguration('typeAlong')
    .update('storageFolder', folder, vscode.ConfigurationTarget.Global);
  return folder;
}

function storageSetting(): string | undefined {
  return vscode.workspace
    .getConfiguration('typeAlong')
    .get<string>('storageFolder');
}

/** 저장 폴더 안의 숨은 저장소 폴더 중 이름이 `project-` 로 시작하는 것. */
function entriesFor(store: string, project: string): string[] {
  if (!existsSync(store)) {
    return [];
  }
  return readdirSync(store)
    .filter(name => new RegExp(`^${project}-[0-9a-f]{8}$`).test(name))
    .map(name => path.join(store, name));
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

async function setBase(project: string): Promise<void> {
  await vscode.commands.executeCommand('typeAlong.setBase', {
    folder: path.join(workspace, project),
  });
}

async function start(): Promise<TypeAlongApi> {
  await vscode.commands.executeCommand('typeAlong.start', {confirm: false});
  const api = await typeAlong();
  assert.ok(api.session.isActive, '세션이 시작되지 않음');
  return api;
}

function listed(api: TypeAlongApi): string[] {
  return api.session.files.map(file => `${file.status} ${file.path}`).sort();
}

suite('Type Along 저장 폴더', () => {
  suiteSetup(() => {
    assert.throws(
      () =>
        execFileSync('git', ['rev-parse', '--show-toplevel'], {
          cwd: workspace,
          stdio: 'pipe',
        }),
      '작업 폴더가 git 저장소 안에 있으면 저장 폴더 방식을 시험할 수 없음'
    );
  });

  teardown(async () => {
    const {session} = await typeAlong();
    if (session.isActive) {
      await vscode.commands.executeCommand('typeAlong.end', {choice: 'keep'});
    }
    await vscode.commands.executeCommand('workbench.action.files.saveAll');
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    // git 객체 파일은 읽기 전용이라 확장 호스트 Node 의 rmSync 로는 지우지 못한다.
    await rm(stores, {recursive: true, force: true});
  });

  test('기준점을 잡고 시작하면 고른 폴더만 기록하고, 작업 폴더에는 .git 이 생기지 않는다', async () => {
    const store = await useStorage('first');
    writeFile('basic/a.txt', 'base\n');
    writeFile('basic/node_modules/lib.js', 'lib\n');
    writeFile('outside.txt', 'outside\n');
    await setBase('basic');
    const [entry] = entriesFor(store, 'basic');
    assert.ok(entry, '저장 폴더에 숨은 저장소가 생기지 않음');

    writeFile('basic/a.txt', 'LLM\n');
    writeFile('basic/b.txt', 'new\n');
    writeFile('basic/node_modules/lib.js', 'lib2\n');
    writeFile('outside.txt', 'changed\n');
    const api = await start();

    assert.deepStrictEqual(listed(api), ['A b.txt', 'M a.txt']);
    assert.strictEqual(readFile('basic/a.txt'), 'base\n');
    assert.strictEqual(readFile('basic/b.txt'), '');
    assert.strictEqual(
      readFile('outside.txt'),
      'changed\n',
      '고른 폴더 밖은 건드리지 않음'
    );
    assert.strictEqual(
      git(entry, 'show', 'refs/type-along/target:a.txt'),
      'LLM\n'
    );
    assert.strictEqual(
      existsSync(path.join(workspace, 'basic', '.git')),
      false
    );
    assert.strictEqual(existsSync(path.join(workspace, '.git')), false);

    await vscode.commands.executeCommand('typeAlong.end', {choice: 'fill'});

    assert.strictEqual(readFile('basic/a.txt'), 'LLM\n');
    assert.strictEqual(readFile('basic/b.txt'), 'new\n');
    assert.throws(() =>
      git(entry, 'rev-parse', '--verify', '--quiet', 'refs/type-along/target')
    );
    assert.throws(() =>
      git(entry, 'rev-parse', '--verify', '--quiet', 'refs/type-along/base')
    );
  });

  test('저장 위치를 바꾸면 기록을 새 폴더로 옮기고, 옮긴 기준점에서 시작한다', async () => {
    const first = await useStorage('first');
    writeFile('moving/c.txt', 'base\n');
    await setBase('moving');
    assert.strictEqual(entriesFor(first, 'moving').length, 1);
    const second = path.join(stores, 'second');

    await vscode.commands.executeCommand('typeAlong.changeStorage', {
      folder: second,
    });

    assert.strictEqual(storageSetting(), second);
    assert.strictEqual(
      entriesFor(first, 'moving').length,
      0,
      '옛 저장 폴더에 기록이 남음'
    );
    assert.strictEqual(
      entriesFor(second, 'moving').length,
      1,
      '새 저장 폴더로 기록이 옮겨지지 않음'
    );
    writeFile('moving/c.txt', 'LLM\n');
    const api = await start();
    assert.deepStrictEqual(listed(api), ['M c.txt']);
    assert.strictEqual(readFile('moving/c.txt'), 'base\n');
  });

  test('숨은 저장소를 쓰는 세션 중에는 저장 위치를 바꾸지 않는다', async () => {
    const first = await useStorage('first');
    writeFile('busy/a.txt', 'base\n');
    await setBase('busy');
    writeFile('busy/a.txt', 'LLM\n');
    await start();

    await vscode.commands.executeCommand('typeAlong.changeStorage', {
      folder: path.join(stores, 'third'),
    });

    assert.strictEqual(storageSetting(), first);
    assert.strictEqual(entriesFor(first, 'busy').length, 1);
    assert.strictEqual(existsSync(path.join(stores, 'third')), false);
  });

  test('VS Code 를 다시 연 것처럼 새 Session 이 숨은 저장소의 끝내지 않은 세션을 이어서 연다', async () => {
    await useStorage('first');
    writeFile('resume/a.txt', 'a\nb\n');
    await setBase('resume');
    writeFile('resume/a.txt', 'a\nB\n');
    await start();
    writeFile('resume/a.txt', 'x\nB\n');
    const reloaded = new Session();
    try {
      await reloaded.resume(workspace);
      assert.strictEqual(reloaded.isActive, true);
      assert.deepStrictEqual(
        reloaded.files.map(file => `${file.status} ${file.path}`),
        ['M a.txt']
      );
      assert.strictEqual(reloaded.usesStorageFolder, true);
      assert.deepStrictEqual(
        [...reloaded.changedLines(reloaded.files[0])],
        [1],
        '숨은 저장소의 기준점에서 LLM 이 바꾼 줄을 안다'
      );
    } finally {
      reloaded.dispose();
    }
  });

  test('저장 폴더가 기록할 폴더 안에 있으면 저장 폴더는 바뀐 파일에 넣지 않는다', async () => {
    const inner = path.join(workspace, 'inner', '.type-along');
    await vscode.workspace
      .getConfiguration('typeAlong')
      .update('storageFolder', inner, vscode.ConfigurationTarget.Global);
    try {
      writeFile('inner/a.txt', 'base\n');
      await setBase('inner');
      writeFile('inner/a.txt', 'LLM\n');
      const api = await start();
      assert.deepStrictEqual(listed(api), ['M a.txt']);
    } finally {
      const {session} = await typeAlong();
      if (session.isActive) {
        await vscode.commands.executeCommand('typeAlong.end', {choice: 'keep'});
      }
      await rm(inner, {recursive: true, force: true});
    }
  });

  test('기준점을 잡은 폴더가 여럿이면 시작할 때 고른 폴더로 따라친다', async () => {
    await useStorage('first');
    for (const project of ['pick-a', 'pick-b']) {
      writeFile(`${project}/a.txt`, 'base\n');
      await setBase(project);
      writeFile(`${project}/a.txt`, 'LLM\n');
    }

    const starting = vscode.commands.executeCommand('typeAlong.start', {
      confirm: false,
    });
    await sleep(1000);
    await vscode.commands.executeCommand(
      'workbench.action.quickOpenSelectNext'
    );
    await vscode.commands.executeCommand(
      'workbench.action.acceptSelectedQuickOpenItem'
    );
    await starting;

    const {session} = await typeAlong();
    assert.ok(session.isActive, '세션이 시작되지 않음');
    assert.strictEqual(
      session.uriFor(session.files[0]).fsPath,
      path.join(workspace, 'pick-b', 'a.txt')
    );
    assert.strictEqual(readFile('pick-b/a.txt'), 'base\n');
    assert.strictEqual(
      readFile('pick-a/a.txt'),
      'LLM\n',
      '고르지 않은 폴더는 그대로'
    );
  });

  test('기준점을 잡은 폴더가 여럿이어도 따라칠 파일이 달라진 폴더가 하나면 묻지 않고 그 폴더로 따라친다', async () => {
    await useStorage('first');
    for (const project of ['quiet-a', 'quiet-b']) {
      writeFile(`${project}/a.txt`, 'base\n');
      await setBase(project);
    }
    writeFile('quiet-a/out.bin', 'x\0y');
    writeFile('quiet-b/a.txt', 'LLM\n');

    const starting = vscode.commands.executeCommand('typeAlong.start', {
      confirm: false,
    });
    const asked = await Promise.race([
      starting.then(() => false),
      sleep(5000).then(() => true),
    ]);
    if (asked) {
      await vscode.commands.executeCommand('workbench.action.closeQuickOpen');
      await starting;
    }

    assert.strictEqual(asked, false, '바이너리만 바뀐 폴더까지 고르게 함');
    const {session} = await typeAlong();
    assert.ok(session.isActive, '세션이 시작되지 않음');
    assert.strictEqual(
      session.uriFor(session.files[0]).fsPath,
      path.join(workspace, 'quiet-b', 'a.txt')
    );
  });

  test('기준점과 달라졌는지 확인하지 못한 폴더는 오류로 멈추지 않고 고를 거리에 남긴다', async () => {
    const store = await useStorage('first');
    for (const project of ['unchecked-a', 'unchecked-b']) {
      writeFile(`${project}/a.txt`, 'base\n');
      await setBase(project);
    }
    writeFile('unchecked-b/a.txt', 'LLM\n');
    // info/exclude 를 폴더로 바꿔 두면 확인 단계의 refreshExcludes 가 실패한다.
    const [entry] = entriesFor(store, 'unchecked-a');
    await rm(path.join(entry, 'info', 'exclude'), {force: true});
    mkdirSync(path.join(entry, 'info', 'exclude'));

    const starting = vscode.commands.executeCommand('typeAlong.start', {
      confirm: false,
    });
    const asked = await Promise.race([
      starting.then(() => false),
      sleep(5000).then(() => true),
    ]);
    if (asked) {
      await vscode.commands.executeCommand(
        'workbench.action.quickOpenSelectNext'
      );
      await vscode.commands.executeCommand(
        'workbench.action.acceptSelectedQuickOpenItem'
      );
      await starting;
    }

    assert.strictEqual(
      asked,
      true,
      '확인하지 못한 폴더를 고를 거리에 남기지 않음'
    );
    const {session} = await typeAlong();
    assert.ok(session.isActive, '세션이 시작되지 않음');
    assert.strictEqual(
      session.uriFor(session.files[0]).fsPath,
      path.join(workspace, 'unchecked-b', 'a.txt')
    );
  });

  test('다 치고 모두 저장하면 세션이 끝나고 그 상태가 다음 기준점이 되어, LLM 이 다시 고친 곳만 따라친다', async () => {
    const store = await useStorage('first');
    writeFile('again/a.txt', 'a\n');
    writeFile('again/b.txt', 'b\n');
    await setBase('again');
    const [entry] = entriesFor(store, 'again');
    writeFile('again/a.txt', 'a\nA\n');
    writeFile('again/b.txt', 'b\nB\n');
    const api = await start();
    const first = await vscode.workspace.openTextDocument(
      path.join(workspace, 'again', 'a.txt')
    );
    const second = await vscode.workspace.openTextDocument(
      path.join(workspace, 'again', 'b.txt')
    );
    const edit = new vscode.WorkspaceEdit();
    edit.insert(first.uri, new vscode.Position(1, 0), 'A\n');
    edit.insert(second.uri, new vscode.Position(1, 0), 'B\n');
    assert.ok(await vscode.workspace.applyEdit(edit));
    assert.ok(
      api.session.files.every(file => api.session.progress(file).done),
      '두 파일 모두 다 침'
    );

    await first.save();
    await sleep(1000);
    assert.strictEqual(
      api.session.isActive,
      true,
      '저장하지 않은 파일이 남으면 끝내지 않는다'
    );
    await second.save();
    for (let wait = 0; wait < 50 && api.session.isActive; wait++) {
      await sleep(100);
    }

    assert.strictEqual(
      api.session.isActive,
      false,
      '다 치고 모두 저장했는데 끝나지 않음'
    );
    assert.throws(() =>
      git(entry, 'rev-parse', '--verify', '--quiet', 'refs/type-along/target')
    );
    assert.strictEqual(
      git(entry, 'show', 'refs/type-along/base:a.txt'),
      'a\nA\n'
    );
    assert.strictEqual(
      git(entry, 'show', 'refs/type-along/base:b.txt'),
      'b\nB\n'
    );

    writeFile('again/b.txt', 'b\nB\nC\n');
    await start();
    assert.deepStrictEqual(listed(api), ['M b.txt']);
    assert.strictEqual(
      readFile('again/b.txt'),
      'b\nB\n',
      '다 친 상태로 되돌아간다'
    );
  });

  test('세션 중 목록 밖에서 바뀐 파일은 다음 기준점에 넣지 않아 다음 시작에 나온다', async () => {
    // 경로를 글롭으로 다루면 따라칠 파일 x[1].txt 가 목록 밖 x1.txt 에도 맞는다.
    const store = await useStorage('first');
    writeFile('outside/x[1].txt', 'a\n');
    writeFile('outside/x1.txt', 'b\n');
    await setBase('outside');
    const [entry] = entriesFor(store, 'outside');
    writeFile('outside/x[1].txt', 'a\nA\n');
    const api = await start();
    writeFile('outside/x1.txt', 'b\nB\n');
    const document = await vscode.workspace.openTextDocument(
      path.join(workspace, 'outside', 'x[1].txt')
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
    assert.strictEqual(
      git(entry, 'show', 'refs/type-along/base:x[1].txt'),
      'a\nA\n'
    );
    assert.strictEqual(
      git(entry, 'show', 'refs/type-along/base:x1.txt'),
      'b\n',
      '목록 밖 변경이 기준점에 들어감'
    );
    await start();
    assert.deepStrictEqual(listed(api), ['M x1.txt']);
  });

  test('LLM 이 지운 파일이 있는 세션도 지우고 다 쳐서 저장하면 끝나고, 지운 파일은 다음 기준점에 없다', async () => {
    const store = await useStorage('first');
    writeFile('removed/a.txt', 'a\n');
    writeFile('removed/d.txt', 'd\n');
    await setBase('removed');
    const [entry] = entriesFor(store, 'removed');
    writeFile('removed/a.txt', 'a\nA\n');
    await rm(path.join(workspace, 'removed', 'd.txt'));
    const api = await start();
    assert.deepStrictEqual(listed(api), ['D d.txt', 'M a.txt']);
    const document = await vscode.workspace.openTextDocument(
      path.join(workspace, 'removed', 'a.txt')
    );
    const edit = new vscode.WorkspaceEdit();
    edit.deleteFile(vscode.Uri.file(path.join(workspace, 'removed', 'd.txt')));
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
    assert.strictEqual(
      git(entry, 'show', 'refs/type-along/base:a.txt'),
      'a\nA\n'
    );
    assert.strictEqual(
      git(entry, 'ls-tree', '--name-only', 'refs/type-along/base'),
      'a.txt\n'
    );
  });

  test('LLM 이 지운 파일만 있는 세션을 그 파일을 지워 끝내도 목록 밖 변경은 다음 기준점에 넣지 않는다', async () => {
    const store = await useStorage('first');
    writeFile('only-removed/b.txt', 'b\n');
    writeFile('only-removed/d.txt', 'd\n');
    await setBase('only-removed');
    const [entry] = entriesFor(store, 'only-removed');
    await rm(path.join(workspace, 'only-removed', 'd.txt'));
    const api = await start();
    assert.deepStrictEqual(listed(api), ['D d.txt']);
    writeFile('only-removed/b.txt', 'b\nB\n');
    const edit = new vscode.WorkspaceEdit();
    edit.deleteFile(
      vscode.Uri.file(path.join(workspace, 'only-removed', 'd.txt'))
    );

    assert.ok(await vscode.workspace.applyEdit(edit));
    for (let wait = 0; wait < 50 && api.session.isActive; wait++) {
      await sleep(100);
    }

    assert.strictEqual(
      api.session.isActive,
      false,
      '지운 파일을 지웠는데 끝나지 않음'
    );
    assert.strictEqual(
      git(entry, 'ls-tree', '--name-only', 'refs/type-along/base'),
      'b.txt\n'
    );
    assert.strictEqual(
      git(entry, 'show', 'refs/type-along/base:b.txt'),
      'b\n',
      '목록 밖 변경이 기준점에 들어감'
    );
  });

  test('다 친 뒤 저장하지 않고 세션 끝내기를 눌러도 저장하고 다음 기준점을 남긴다', async () => {
    const store = await useStorage('first');
    writeFile('stopped/a.txt', 'a\n');
    await setBase('stopped');
    const [entry] = entriesFor(store, 'stopped');
    writeFile('stopped/a.txt', 'a\nA\n');
    const api = await start();
    const document = await vscode.workspace.openTextDocument(
      path.join(workspace, 'stopped', 'a.txt')
    );
    const edit = new vscode.WorkspaceEdit();
    edit.insert(document.uri, new vscode.Position(1, 0), 'A\n');
    assert.ok(await vscode.workspace.applyEdit(edit));
    assert.ok(document.isDirty);

    await vscode.commands.executeCommand('typeAlong.end');

    assert.strictEqual(api.session.isActive, false);
    assert.strictEqual(document.isDirty, false, '다 친 문서를 저장하지 않음');
    assert.strictEqual(readFile('stopped/a.txt'), 'a\nA\n');
    assert.throws(() =>
      git(entry, 'rev-parse', '--verify', '--quiet', 'refs/type-along/target')
    );
    assert.strictEqual(
      git(entry, 'show', 'refs/type-along/base:a.txt'),
      'a\nA\n'
    );
  });

  test('LLM 버전으로 채우며 끝낼 때 채운 문서를 저장해도 저절로 끝내기가 겹쳐 기준점을 남기지 않는다', async () => {
    const store = await useStorage('first');
    writeFile('filled/a.txt', 'a\n');
    await setBase('filled');
    const [entry] = entriesFor(store, 'filled');
    writeFile('filled/a.txt', 'a\nA\n');
    await start();
    await vscode.workspace.openTextDocument(
      path.join(workspace, 'filled', 'a.txt')
    );

    await vscode.commands.executeCommand('typeAlong.end', {choice: 'fill'});
    await sleep(1000);

    assert.strictEqual(readFile('filled/a.txt'), 'a\nA\n');
    assert.throws(
      () =>
        git(entry, 'rev-parse', '--verify', '--quiet', 'refs/type-along/base'),
      '세션 끝내기 뒤에 기준점이 다시 생김'
    );
  });

  test('열어 둔 폴더 밖의 폴더와 없는 폴더는 기록하지 않는다', async () => {
    const store = await useStorage('first');
    const outside = mkdtempSync(path.join(os.tmpdir(), 'type-along-outside-'));
    try {
      await vscode.commands.executeCommand('typeAlong.setBase', {
        folder: outside,
      });
      await vscode.commands.executeCommand('typeAlong.setBase', {
        folder: path.join(workspace, 'missing'),
      });

      assert.strictEqual(entriesFor(store, path.basename(outside)).length, 0);
      assert.strictEqual(entriesFor(store, 'missing').length, 0);
    } finally {
      await rm(outside, {recursive: true, force: true});
    }
  });

  test('기록하는 폴더를 새 저장 폴더로 고르면 옮기지 않는다', async () => {
    const first = await useStorage('first');
    writeFile('self/a.txt', 'base\n');
    await setBase('self');

    await vscode.commands.executeCommand('typeAlong.changeStorage', {
      folder: path.join(workspace, 'self'),
    });

    assert.strictEqual(storageSetting(), first);
    assert.strictEqual(entriesFor(first, 'self').length, 1);
    assert.strictEqual(
      entriesFor(path.join(workspace, 'self'), 'self').length,
      0
    );
  });

  test('다른 창에 끝내지 않은 세션이 남은 기록이 있으면 저장 위치를 바꾸지 않는다', async () => {
    const first = await useStorage('first');
    writeFile('other-window/a.txt', 'base\n');
    await setBase('other-window');
    const [entry] = entriesFor(first, 'other-window');
    const base = git(entry, 'rev-parse', 'refs/type-along/base').trim();
    git(entry, 'update-ref', 'refs/type-along/target', base);

    await vscode.commands.executeCommand('typeAlong.changeStorage', {
      folder: path.join(stores, 'second'),
    });

    assert.strictEqual(storageSetting(), first);
    assert.strictEqual(entriesFor(first, 'other-window').length, 1);
    assert.strictEqual(existsSync(path.join(stores, 'second')), false);
    git(entry, 'update-ref', '-d', 'refs/type-along/target');
  });

  test('옮기다 하나가 실패하면 먼저 옮긴 기록을 되돌리고 설정을 그대로 둔다', async () => {
    const first = await useStorage('first');
    for (const project of ['roll-a', 'roll-b']) {
      writeFile(`${project}/a.txt`, 'base\n');
      await setBase(project);
    }
    const [locked] = entriesFor(first, 'roll-b');
    // 작업 디렉터리로 잡힌 폴더는 Windows 에서 이름을 바꿀 수 없다.
    const holder = spawn('git', ['hash-object', '--stdin'], {cwd: locked});
    try {
      await sleep(300);
      await vscode.commands.executeCommand('typeAlong.changeStorage', {
        folder: path.join(stores, 'second'),
      });
    } finally {
      holder.stdin.end();
      await new Promise(resolve => holder.on('close', resolve));
    }

    assert.strictEqual(storageSetting(), first);
    assert.strictEqual(
      entriesFor(first, 'roll-a').length,
      1,
      '먼저 옮긴 기록이 돌아오지 않음'
    );
    assert.strictEqual(entriesFor(first, 'roll-b').length, 1);
    assert.deepStrictEqual(
      entriesFor(path.join(stores, 'second'), 'roll-a'),
      []
    );
  });

  test('저장 폴더가 git 저장소 안이면 기준점도 저장 위치 바꾸기도 그 폴더를 쓰지 않는다', async () => {
    const repository = path.join(workspace, 'some-repo');
    mkdirSync(repository, {recursive: true});
    execFileSync('git', ['init', '-q', repository]);
    const inside = path.join(repository, '.type-along');
    try {
      await vscode.workspace
        .getConfiguration('typeAlong')
        .update('storageFolder', inside, vscode.ConfigurationTarget.Global);
      writeFile('plain/a.txt', 'base\n');
      await setBase('plain');
      assert.strictEqual(
        entriesFor(inside, 'plain').length,
        0,
        'git 저장소 안 저장 폴더에 기록이 생김'
      );
      assert.strictEqual(
        existsSync(inside),
        false,
        '검사하려고 만든 저장 폴더가 남음'
      );

      const first = await useStorage('first');
      await vscode.commands.executeCommand('typeAlong.changeStorage', {
        folder: inside,
      });
      assert.strictEqual(storageSetting(), first);
    } finally {
      await rm(repository, {recursive: true, force: true});
    }
  });

  test('기준점을 잡은 뒤 저장 폴더를 작업 폴더 안으로 옮겨도 시작할 때 저장 폴더를 빼고 비교한다', async () => {
    await useStorage('first');
    writeFile('move-in/a.txt', 'base\n');
    await setBase('move-in');
    const inner = path.join(workspace, 'move-in', '.store');

    await vscode.commands.executeCommand('typeAlong.changeStorage', {
      folder: inner,
    });
    assert.strictEqual(storageSetting(), inner);
    writeFile('move-in/a.txt', 'LLM\n');
    const api = await start();

    assert.deepStrictEqual(listed(api), ['M a.txt']);
  });

  test('이 창에서 따라치기 시작이 진행 중이면 저장 위치를 바꾸지 않는다', async () => {
    const first = await useStorage('first');
    for (const project of ['busy-a', 'busy-b']) {
      writeFile(`${project}/a.txt`, 'base\n');
      await setBase(project);
      writeFile(`${project}/a.txt`, 'LLM\n');
    }
    const starting = vscode.commands.executeCommand('typeAlong.start', {
      confirm: false,
    });
    await sleep(1000);

    await vscode.commands.executeCommand('typeAlong.changeStorage', {
      folder: path.join(stores, 'second'),
    });

    assert.strictEqual(storageSetting(), first);
    assert.strictEqual(existsSync(path.join(stores, 'second')), false);
    await vscode.commands.executeCommand('workbench.action.closeQuickOpen');
    await starting;
  });

  test('숨은 저장소에 작업 폴더 설정이 빠져 있어도 기준점을 다시 잡으면 채워 넣는다', async () => {
    const first = await useStorage('first');
    writeFile('reconfig/a.txt', 'base\n');
    await setBase('reconfig');
    const [entry] = entriesFor(first, 'reconfig');
    git(entry, 'config', '--unset', 'typealong.worktree');

    await setBase('reconfig');

    assert.strictEqual(
      git(entry, 'config', '--get', 'typealong.worktree').trim(),
      path.join(workspace, 'reconfig')
    );
    writeFile('reconfig/a.txt', 'LLM\n');
    const api = await start();
    assert.deepStrictEqual(listed(api), ['M a.txt']);
  });

  test('정션으로 고른 작업 폴더의 실제 경로 안에 저장 폴더가 있어도 저장 폴더는 바뀐 파일에 넣지 않는다', async () => {
    const real = path.join(workspace, 'real-proj');
    const alias = path.join(workspace, 'alias-proj');
    mkdirSync(real, {recursive: true});
    symlinkSync(real, alias, 'junction');
    const inner = path.join(real, '.store');
    try {
      await vscode.workspace
        .getConfiguration('typeAlong')
        .update('storageFolder', inner, vscode.ConfigurationTarget.Global);
      writeFile('real-proj/a.txt', 'base\n');
      await setBase('alias-proj');
      writeFile('real-proj/a.txt', 'LLM\n');
      const api = await start();

      assert.deepStrictEqual(listed(api), ['M a.txt']);
    } finally {
      const {session} = await typeAlong();
      if (session.isActive) {
        await vscode.commands.executeCommand('typeAlong.end', {choice: 'keep'});
      }
      await rm(alias, {recursive: true, force: true});
      await rm(real, {recursive: true, force: true});
    }
  });

  test('기록하는 폴더를 가리키는 정션을 새 저장 폴더로 고르면 옮기지 않는다', async () => {
    const first = await useStorage('first');
    writeFile('linked/a.txt', 'base\n');
    await setBase('linked');
    const link = path.join(stores, 'to-linked');
    symlinkSync(path.join(workspace, 'linked'), link, 'junction');

    await vscode.commands.executeCommand('typeAlong.changeStorage', {
      folder: link,
    });

    assert.strictEqual(storageSetting(), first);
    assert.strictEqual(entriesFor(first, 'linked').length, 1);
    assert.strictEqual(
      entriesFor(path.join(workspace, 'linked'), 'linked').length,
      0
    );
  });
});
