import {defineConfig} from '@vscode/test-cli';
import {mkdirSync, rmSync, writeFileSync} from 'node:fs';
import * as path from 'node:path';

const workspaceFolder = '.vscode-test/e2e-workspace';
const storageWorkspaceFolder = '.vscode-test/storage-workspace';
for (const folder of [workspaceFolder, storageWorkspaceFolder]) {
  rmSync(folder, {recursive: true, force: true});
  mkdirSync(folder, {recursive: true});
}
rmSync('.vscode-test/storage-stores', {recursive: true, force: true});

// 테스트용 VS Code 의 내장 AI 기능을 끈다. 실측: 켜 두면 사용자 홈의 ~/.vscode/agent-plugins 에 캐시를 쓴다.
mkdirSync('.vscode-test/user-data/User', {recursive: true});
writeFileSync(
  '.vscode-test/user-data/User/settings.json',
  JSON.stringify({'chat.disableAIFeatures': true})
);

export default defineConfig([
  {
    label: 'git',
    files: 'out/test/e2e.test.js',
    workspaceFolder,
    mocha: {timeout: 30000},
  },
  {
    label: 'storage',
    files: 'out/test/storage.e2e.test.js',
    workspaceFolder: storageWorkspaceFolder,
    // git 이 작업 폴더 위로 올라가 이 프로젝트의 저장소를 찾지 않게 한다.
    env: {GIT_CEILING_DIRECTORIES: path.resolve('.vscode-test')},
    mocha: {timeout: 30000},
  },
]);
