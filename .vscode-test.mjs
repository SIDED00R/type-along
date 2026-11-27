import { defineConfig } from '@vscode/test-cli';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';

const workspaceFolder = '.vscode-test/e2e-workspace';
rmSync(workspaceFolder, { recursive: true, force: true });
mkdirSync(workspaceFolder, { recursive: true });

// 테스트용 VS Code 의 내장 AI 기능을 끈다. 켜 두면 사용자 홈의 ~/.vscode/agent-plugins 에 캐시를 쓴다.
mkdirSync('.vscode-test/user-data/User', { recursive: true });
writeFileSync('.vscode-test/user-data/User/settings.json', JSON.stringify({ 'chat.disableAIFeatures': true }));

export default defineConfig({
	files: 'out/test/e2e.test.js',
	workspaceFolder,
	mocha: { timeout: 30000 },
});
