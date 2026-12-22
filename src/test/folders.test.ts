import * as assert from 'node:assert';
import {mkdirSync, mkdtempSync, rmSync, symlinkSync} from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import {isSameFolder, isTooBroad, isWithin} from '../repository/folders';

const HOME = path.resolve('/users/me');

let workspace: string;

suite('folders', () => {
  registerIsWithinTests();
  registerIsTooBroadTests();

  suite('junction', () => {
    setup(() => {
      workspace = mkdtempSync(
        path.join(os.tmpdir(), 'type-along-folders-test-')
      );
    });

    teardown(() => {
      rmSync(workspace, {recursive: true, force: true});
    });

    registerJunctionTests();
  });
});

function registerIsWithinTests(): void {
  test('is within parent folder returns false', () => {
    assert.strictEqual(isWithin(path.resolve('/users'), HOME), false);
  });

  test('is within sibling sharing name prefix returns false', () => {
    assert.strictEqual(isWithin(path.resolve('/users/me2'), HOME), false);
  });

  test('is within child whose name starts with two dots returns true', () => {
    assert.strictEqual(isWithin(path.resolve('/users/me/..me2'), HOME), true);
  });
}

function registerIsTooBroadTests(): void {
  test('is too broad parent of home returns true', () => {
    assert.strictEqual(isTooBroad(path.resolve('/users'), HOME), true);
  });

  test('is too broad project inside home returns false', () => {
    assert.strictEqual(
      isTooBroad(path.resolve('/users/me/Desktop/project'), HOME),
      false
    );
  });
}

function registerJunctionTests(): void {
  test('is too broad junction to home returns true', () => {
    const fakeHome = path.join(workspace, 'home');
    mkdirSync(fakeHome);
    const toHome = path.join(workspace, 'to-home');
    symlinkSync(fakeHome, toHome, 'junction');

    assert.strictEqual(isTooBroad(toHome, fakeHome), true);
  });

  test('is same folder junction and its target returns true', () => {
    const real = path.join(workspace, 'real');
    mkdirSync(real);
    const link = path.join(workspace, 'link');
    symlinkSync(real, link, 'junction');

    assert.strictEqual(isSameFolder(link, real), true);
  });

  test('is same folder junction and another folder returns false', () => {
    const real = path.join(workspace, 'real');
    mkdirSync(real);
    const link = path.join(workspace, 'link');
    symlinkSync(real, link, 'junction');

    assert.strictEqual(isSameFolder(link, workspace), false);
  });

  test('is same folder missing paths with same text returns true', () => {
    const missing = path.join(workspace, 'none');

    assert.strictEqual(isSameFolder(missing, missing), true);
  });
}
