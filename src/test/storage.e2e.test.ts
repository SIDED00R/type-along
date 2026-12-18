import * as assert from 'node:assert';
import {execFileSync, spawn} from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import {rm} from 'node:fs/promises';
import * as path from 'node:path';

import * as vscode from 'vscode';

import type {TypeAlongApi} from '../extension';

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

function runGit(gitDirectory: string, ...gitArguments: string[]): string {
  return execFileSync('git', [`--git-dir=${gitDirectory}`, ...gitArguments], {
    encoding: 'utf8',
  });
}

async function useStorage(name: string): Promise<string> {
  const folder = path.join(stores, name);
  await useStorageFolder(folder);
  return folder;
}

async function useStorageFolder(folder: string): Promise<void> {
  await vscode.workspace
    .getConfiguration('typeAlong')
    .update('storageFolder', folder, vscode.ConfigurationTarget.Global);
}

function readStorageSetting(): string | undefined {
  return vscode.workspace
    .getConfiguration('typeAlong')
    .get<string>('storageFolder');
}

/** 저장 폴더 안의 숨은 저장소 폴더 중 이름이 `project-` 로 시작하는 것. */
function listEntries(store: string, project: string): string[] {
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

async function endSessionIfActive(): Promise<void> {
  const {session} = await activateExtension();
  if (session.isActive) {
    await vscode.commands.executeCommand('typeAlong.end', {choice: 'keep'});
  }
}

async function setBase(project: string): Promise<void> {
  await vscode.commands.executeCommand('typeAlong.setBase', {
    folder: path.join(workspace, project),
  });
}

/** project/a.txt 를 base 로 쓰고 기준점을 잡는다. */
async function recordProject(project: string): Promise<void> {
  writeFile(`${project}/a.txt`, 'base\n');
  await setBase(project);
}

async function start(): Promise<TypeAlongApi> {
  await vscode.commands.executeCommand('typeAlong.start', {confirm: false});
  const api = await activateExtension();
  assert.ok(api.session.isActive, '세션이 시작되지 않음');
  return api;
}

/** 열어 둔 file 의 둘째 줄 앞에 text 를 넣는다. */
async function typeIntoSecondLine(
  file: string,
  text: string
): Promise<vscode.TextDocument> {
  const document = await vscode.workspace.openTextDocument(
    path.join(workspace, file)
  );
  const edit = new vscode.WorkspaceEdit();
  edit.insert(document.uri, new vscode.Position(1, 0), text);
  await vscode.workspace.applyEdit(edit);
  return document;
}

function describeFiles(api: TypeAlongApi): string[] {
  return api.session.files.map(file => `${file.status} ${file.path}`).sort();
}

suite('Type Along storage folder', () => {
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
    await vscode.commands.executeCommand('workbench.action.closeQuickOpen');
    await endSessionIfActive();
    await vscode.commands.executeCommand('workbench.action.files.saveAll');
    await vscode.commands.executeCommand('workbench.action.closeAllEditors');
    // 실측: git 객체 파일은 읽기 전용이라 확장 호스트 Node 의 rmSync 로는 지우지 못한다.
    await rm(stores, {recursive: true, force: true});
  });

  registerStartUntouchedFileTests();
  registerNoGitFolderTests();
  registerStorageMoveTests();
  registerStorageInsideFolderTests();
  registerPartialSaveTests();
  registerNextBaseTests();
  registerFinishDeletedFileTests();
  registerFinishOnlyDeletedFileTests();
  registerEndTests();
  registerStorageChangeRefusalTests();
  registerStorageChangeRollbackTests();
  registerStorageLocationTests();
  registerRepositoryPickTests();
  registerStorageChangeDuringStartTests();
  registerJunctionStorageTests();
});

function registerStartUntouchedFileTests(): void {
  test('start with hidden storage leaves files outside chosen folder untouched', async () => {
    await useStorage('first');
    writeFile('outside-chosen/a.txt', 'base\n');
    writeFile('outside.txt', 'outside\n');
    await setBase('outside-chosen');
    writeFile('outside-chosen/a.txt', 'LLM\n');
    writeFile('outside.txt', 'changed\n');

    await start();

    assert.strictEqual(readFile('outside.txt'), 'changed\n');
  });

  test('start with hidden storage leaves excluded node modules untouched', async () => {
    await useStorage('first');
    writeFile('excluded/a.txt', 'base\n');
    writeFile('excluded/node_modules/lib.js', 'lib\n');
    await setBase('excluded');
    writeFile('excluded/a.txt', 'LLM\n');
    writeFile('excluded/node_modules/lib.js', 'lib2\n');

    await start();

    assert.strictEqual(readFile('excluded/node_modules/lib.js'), 'lib2\n');
  });
}

function registerNoGitFolderTests(): void {
  test('set base and start with hidden storage create no git folder in work folders', async () => {
    await useStorage('first');
    writeFile('no-git/a.txt', 'base\n');
    await setBase('no-git');
    writeFile('no-git/a.txt', 'LLM\n');

    await start();

    assert.strictEqual(
      existsSync(path.join(workspace, 'no-git', '.git')),
      false
    );
    assert.strictEqual(existsSync(path.join(workspace, '.git')), false);
  });
}

function registerStorageMoveTests(): void {
  test('change storage moves records out of old folder into new folder', async () => {
    const first = await useStorage('first');
    await recordProject('moving');
    const second = path.join(stores, 'second');

    await vscode.commands.executeCommand('typeAlong.changeStorage', {
      folder: second,
    });

    assert.strictEqual(listEntries(first, 'moving').length, 0);
    assert.strictEqual(listEntries(second, 'moving').length, 1);
  });

  test('start after change storage restores from moved base', async () => {
    await useStorage('first');
    await recordProject('moved-start');
    await vscode.commands.executeCommand('typeAlong.changeStorage', {
      folder: path.join(stores, 'second'),
    });
    writeFile('moved-start/a.txt', 'LLM\n');

    await start();

    assert.strictEqual(readFile('moved-start/a.txt'), 'base\n');
  });
}

function registerStorageInsideFolderTests(): void {
  test('set base with storage inside chosen folder keeps storage out of changed files', async () => {
    const inner = path.join(workspace, 'inner', '.type-along');
    await useStorageFolder(inner);
    try {
      await recordProject('inner');
      writeFile('inner/a.txt', 'LLM\n');

      const api = await start();

      assert.deepStrictEqual(describeFiles(api), ['M a.txt']);
    } finally {
      await endSessionIfActive();
      await rm(inner, {recursive: true, force: true});
    }
  });
}

function registerPartialSaveTests(): void {
  test('saving only some fully typed files keeps hidden storage session open', async () => {
    await useStorage('first');
    writeFile('partly-saved/a.txt', 'a\n');
    writeFile('partly-saved/b.txt', 'b\n');
    await setBase('partly-saved');
    writeFile('partly-saved/a.txt', 'a\nA\n');
    writeFile('partly-saved/b.txt', 'b\nB\n');
    const api = await start();
    const first = await typeIntoSecondLine('partly-saved/a.txt', 'A\n');
    await typeIntoSecondLine('partly-saved/b.txt', 'B\n');

    await first.save();
    await sleep(1000);

    assert.strictEqual(api.session.isActive, true);
  });
}

function registerNextBaseTests(): void {
  test('saving all fully typed files records them as next base', async () => {
    const store = await useStorage('first');
    writeFile('next-base/a.txt', 'a\n');
    await setBase('next-base');
    const [entry] = listEntries(store, 'next-base');
    writeFile('next-base/a.txt', 'a\nA\n');
    const api = await start();
    const document = await typeIntoSecondLine('next-base/a.txt', 'A\n');

    await document.save();
    await waitUntil(() => !api.session.isActive);

    assert.strictEqual(
      runGit(entry, 'show', 'refs/type-along/base:a.txt'),
      'a\nA\n'
    );
  });

  test('finish records only listed files into next base taking paths literally', async () => {
    // 경로를 글롭으로 다루면 따라칠 파일 x[1].txt 가 목록 밖 x1.txt 에도 맞는다.
    const store = await useStorage('first');
    writeFile('outside/x[1].txt', 'a\n');
    writeFile('outside/x1.txt', 'b\n');
    await setBase('outside');
    const [entry] = listEntries(store, 'outside');
    writeFile('outside/x[1].txt', 'a\nA\n');
    const api = await start();
    writeFile('outside/x1.txt', 'b\nB\n');
    const document = await typeIntoSecondLine('outside/x[1].txt', 'A\n');

    await document.save();
    await waitUntil(() => !api.session.isActive);

    assert.strictEqual(
      runGit(entry, 'show', 'refs/type-along/base:x1.txt'),
      'b\n'
    );
  });
}

function registerFinishDeletedFileTests(): void {
  test('finish leaves files deleted by llm out of next base', async () => {
    const store = await useStorage('first');
    writeFile('removed/a.txt', 'a\n');
    writeFile('removed/d.txt', 'd\n');
    await setBase('removed');
    const [entry] = listEntries(store, 'removed');
    writeFile('removed/a.txt', 'a\nA\n');
    await rm(path.join(workspace, 'removed', 'd.txt'));
    const api = await start();
    const edit = new vscode.WorkspaceEdit();
    edit.deleteFile(vscode.Uri.file(path.join(workspace, 'removed', 'd.txt')));
    await vscode.workspace.applyEdit(edit);
    const document = await typeIntoSecondLine('removed/a.txt', 'A\n');

    await document.save();
    await waitUntil(() => !api.session.isActive);

    assert.strictEqual(
      runGit(entry, 'ls-tree', '--name-only', 'refs/type-along/base'),
      'a.txt\n'
    );
  });
}

function registerFinishOnlyDeletedFileTests(): void {
  test('finish with only deleted files keeps unlisted changes out of next base', async () => {
    const store = await useStorage('first');
    writeFile('only-removed/b.txt', 'b\n');
    writeFile('only-removed/d.txt', 'd\n');
    await setBase('only-removed');
    const [entry] = listEntries(store, 'only-removed');
    await rm(path.join(workspace, 'only-removed', 'd.txt'));
    const api = await start();
    writeFile('only-removed/b.txt', 'b\nB\n');
    const edit = new vscode.WorkspaceEdit();
    edit.deleteFile(
      vscode.Uri.file(path.join(workspace, 'only-removed', 'd.txt'))
    );

    await vscode.workspace.applyEdit(edit);
    await waitUntil(() => !api.session.isActive);

    assert.strictEqual(
      runGit(entry, 'ls-tree', '--name-only', 'refs/type-along/base'),
      'b.txt\n'
    );
    assert.strictEqual(
      runGit(entry, 'show', 'refs/type-along/base:b.txt'),
      'b\n'
    );
  });
}

function registerEndTests(): void {
  test('end with all files typed but unsaved records saved content as next base', async () => {
    const store = await useStorage('first');
    writeFile('stopped/a.txt', 'a\n');
    await setBase('stopped');
    const [entry] = listEntries(store, 'stopped');
    writeFile('stopped/a.txt', 'a\nA\n');
    await start();
    await typeIntoSecondLine('stopped/a.txt', 'A\n');

    await vscode.commands.executeCommand('typeAlong.end');

    assert.strictEqual(
      runGit(entry, 'show', 'refs/type-along/base:a.txt'),
      'a\nA\n'
    );
  });

  test('end with fill does not let auto finish recreate base ref', async () => {
    const store = await useStorage('first');
    writeFile('filled/a.txt', 'a\n');
    await setBase('filled');
    const [entry] = listEntries(store, 'filled');
    writeFile('filled/a.txt', 'a\nA\n');
    await start();
    await vscode.workspace.openTextDocument(
      path.join(workspace, 'filled', 'a.txt')
    );

    await vscode.commands.executeCommand('typeAlong.end', {choice: 'fill'});
    await sleep(1000);

    assert.strictEqual(
      runGit(entry, 'for-each-ref', '--format=%(refname)', 'refs/type-along/'),
      ''
    );
  });
}

function registerStorageChangeRefusalTests(): void {
  test('change storage to recorded folder leaves records in place', async () => {
    const first = await useStorage('first');
    await recordProject('self');

    await vscode.commands.executeCommand('typeAlong.changeStorage', {
      folder: path.join(workspace, 'self'),
    });

    assert.strictEqual(listEntries(first, 'self').length, 1);
    assert.strictEqual(
      listEntries(path.join(workspace, 'self'), 'self').length,
      0
    );
  });

  test('change storage with unfinished session in another window leaves records in place', async () => {
    const first = await useStorage('first');
    await recordProject('other-window');
    const [entry] = listEntries(first, 'other-window');
    const base = runGit(entry, 'rev-parse', 'refs/type-along/base').trim();
    runGit(entry, 'update-ref', 'refs/type-along/target', base);

    await vscode.commands.executeCommand('typeAlong.changeStorage', {
      folder: path.join(stores, 'second'),
    });

    assert.strictEqual(listEntries(first, 'other-window').length, 1);
    assert.strictEqual(existsSync(path.join(stores, 'second')), false);
  });
}

function registerStorageChangeRollbackTests(): void {
  test('change storage failing midway moves earlier records back and keeps setting', async () => {
    const first = await useStorage('first');
    await recordProject('roll-a');
    await recordProject('roll-b');
    const [locked] = listEntries(first, 'roll-b');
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

    assert.strictEqual(listEntries(first, 'roll-a').length, 1);
    assert.deepStrictEqual(
      listEntries(path.join(stores, 'second'), 'roll-a'),
      []
    );
    assert.strictEqual(readStorageSetting(), first);
  });
}

function registerStorageLocationTests(): void {
  test('set base with storage inside git repository creates no records and removes created folder', async () => {
    const repository = path.join(workspace, 'some-repo');
    mkdirSync(repository, {recursive: true});
    execFileSync('git', ['init', '-q', repository]);
    const inside = path.join(repository, '.type-along');
    try {
      await useStorageFolder(inside);

      await recordProject('plain');

      assert.strictEqual(listEntries(inside, 'plain').length, 0);
      assert.strictEqual(existsSync(inside), false);
    } finally {
      await rm(repository, {recursive: true, force: true});
    }
  });

  test('start after moving storage inside chosen folder keeps storage out of changed files', async () => {
    await useStorage('first');
    await recordProject('move-in');
    await vscode.commands.executeCommand('typeAlong.changeStorage', {
      folder: path.join(workspace, 'move-in', '.store'),
    });
    writeFile('move-in/a.txt', 'LLM\n');

    const api = await start();

    assert.deepStrictEqual(describeFiles(api), ['M a.txt']);
  });
}

function registerRepositoryPickTests(): void {
  test('start with several changed hidden repositories reverts only picked folder', async () => {
    await useStorage('first');
    await recordProject('pick-a');
    writeFile('pick-a/a.txt', 'LLM\n');
    await recordProject('pick-b');
    writeFile('pick-b/a.txt', 'LLM\n');
    const starting = vscode.commands.executeCommand('typeAlong.start', {
      confirm: false,
    });
    await sleep(2000);
    await vscode.commands.executeCommand(
      'workbench.action.quickOpenSelectNext'
    );

    await vscode.commands.executeCommand(
      'workbench.action.acceptSelectedQuickOpenItem'
    );
    await starting;

    assert.strictEqual(readFile('pick-b/a.txt'), 'base\n');
    assert.strictEqual(readFile('pick-a/a.txt'), 'LLM\n');
  });
}

function registerStorageChangeDuringStartTests(): void {
  test('change storage while start is in progress leaves records in place', async () => {
    await useStorage('first');
    await recordProject('busy-a');
    writeFile('busy-a/a.txt', 'LLM\n');
    await recordProject('busy-b');
    writeFile('busy-b/a.txt', 'LLM\n');
    const starting = vscode.commands.executeCommand('typeAlong.start', {
      confirm: false,
    });
    await sleep(1000);

    await vscode.commands.executeCommand('typeAlong.changeStorage', {
      folder: path.join(stores, 'second'),
    });

    assert.strictEqual(existsSync(path.join(stores, 'second')), false);
    await vscode.commands.executeCommand('workbench.action.closeQuickOpen');
    await starting;
  });
}

function registerJunctionStorageTests(): void {
  test('start with storage inside real path of junction folder keeps storage out of changed files', async () => {
    const real = path.join(workspace, 'real-proj');
    const alias = path.join(workspace, 'alias-proj');
    mkdirSync(real, {recursive: true});
    symlinkSync(real, alias, 'junction');
    const inner = path.join(real, '.store');
    try {
      await useStorageFolder(inner);
      writeFile('real-proj/a.txt', 'base\n');
      await setBase('alias-proj');
      writeFile('real-proj/a.txt', 'LLM\n');

      const api = await start();

      assert.deepStrictEqual(describeFiles(api), ['M a.txt']);
    } finally {
      await endSessionIfActive();
      await rm(alias, {recursive: true, force: true});
      await rm(real, {recursive: true, force: true});
    }
  });
}
