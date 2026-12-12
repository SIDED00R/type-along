import * as assert from 'node:assert';
import {mkdirSync, mkdtempSync, rmSync, symlinkSync} from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {isSameFolder, isTooBroad, isWithin} from '../folders';

suite('folders', () => {
  const home = path.resolve('/users/me');

  test('같은 폴더와 안쪽 폴더만 안에 있다고 본다', () => {
    assert.strictEqual(isWithin(home, home), true);
    assert.strictEqual(isWithin(path.join(home, 'a', 'b'), home), true);
    assert.strictEqual(isWithin(path.dirname(home), home), false);
    assert.strictEqual(isWithin(`${home}2`, home), false);
    assert.strictEqual(
      isWithin(path.join(home, '..me2'), home),
      true,
      '..로 시작하는 이름의 하위 폴더'
    );
  });

  test('홈 폴더, 홈을 품은 폴더, 드라이브 맨 위는 너무 넓고 홈 안의 프로젝트 폴더는 괜찮다', () => {
    assert.strictEqual(isTooBroad(home, home), true);
    assert.strictEqual(isTooBroad(path.dirname(home), home), true);
    assert.strictEqual(isTooBroad(path.parse(home).root, home), true);
    assert.strictEqual(
      isTooBroad(path.join(home, 'Desktop', 'project'), home),
      false
    );
    assert.strictEqual(
      isTooBroad(path.join(path.parse(home).root, 'work', 'project'), home),
      false
    );
  });

  suite('정션', () => {
    let workspace: string;

    setup(() => {
      workspace = mkdtempSync(
        path.join(os.tmpdir(), 'type-along-folders-test-')
      );
    });

    teardown(() => {
      rmSync(workspace, {recursive: true, force: true});
    });

    test('홈을 가리키는 정션은 너무 넓고, 홈 안 프로젝트를 가리키는 정션은 괜찮다', () => {
      const fakeHome = path.join(workspace, 'home');
      const project = path.join(fakeHome, 'project');
      mkdirSync(project, {recursive: true});
      const toHome = path.join(workspace, 'to-home');
      const toProject = path.join(workspace, 'to-project');
      symlinkSync(fakeHome, toHome, 'junction');
      symlinkSync(project, toProject, 'junction');

      assert.strictEqual(isTooBroad(toHome, fakeHome), true);
      assert.strictEqual(isTooBroad(toProject, fakeHome), false);
    });

    test('정션과 그 대상은 같은 폴더다', () => {
      const real = path.join(workspace, 'real');
      mkdirSync(real);
      const link = path.join(workspace, 'link');
      symlinkSync(real, link, 'junction');

      assert.strictEqual(isSameFolder(link, real), true);
      assert.strictEqual(isSameFolder(link, workspace), false);
      const missing = path.join(workspace, 'none');
      assert.strictEqual(
        isSameFolder(missing, missing),
        true,
        '없는 경로도 글자가 같으면 같다'
      );
    });
  });
});
