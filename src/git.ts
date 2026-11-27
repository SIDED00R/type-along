import { spawn } from 'node:child_process';
import { promises as fs, realpathSync } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

export const BASE_REF = 'refs/type-along/base';
export const TARGET_REF = 'refs/type-along/target';

export type ChangeStatus = 'A' | 'M' | 'D';

export interface ChangedFile {
	status: ChangeStatus;
	path: string;
}

const SNAPSHOT_IDENTITY = {
	GIT_AUTHOR_NAME: 'Type Along',
	GIT_AUTHOR_EMAIL: 'type-along@localhost',
	GIT_COMMITTER_NAME: 'Type Along',
	GIT_COMMITTER_EMAIL: 'type-along@localhost',
};

export class GitError extends Error {}

function run(cwd: string, args: string[], options: { input?: string; env?: NodeJS.ProcessEnv } = {}): Promise<Buffer> {
	return new Promise((resolve, reject) => {
		const child = spawn('git', args, { cwd, env: { ...process.env, ...options.env }, windowsHide: true });
		const output: Buffer[] = [];
		const errorOutput: Buffer[] = [];
		child.stdout.on('data', (chunk: Buffer) => output.push(chunk));
		child.stderr.on('data', (chunk: Buffer) => errorOutput.push(chunk));
		child.on('error', reject);
		child.on('close', (code) => {
			if (code === 0) {
				resolve(Buffer.concat(output));
			} else {
				const message = Buffer.concat(errorOutput).toString('utf8').trim();
				reject(new GitError(`git ${args[0]} 실패: ${message}`));
			}
		});
		child.stdin.end(options.input ?? '');
	});
}

async function runText(cwd: string, args: string[], options: { input?: string; env?: NodeJS.ProcessEnv } = {}): Promise<string> {
	return (await run(cwd, args, options)).toString('utf8');
}

/**
 * 폴더가 든 git 저장소의 루트. 정션이나 심볼릭 링크로 연 경로를 유지한다.
 * 그 경로가 git 이 준 실제 루트와 같은 곳을 가리킬 때만 쓰고, 아니면 실제 루트를 쓴다.
 */
export async function repositoryRoot(folder: string): Promise<string | undefined> {
	let topLevel: string;
	let candidate: string;
	try {
		topLevel = path.resolve((await runText(folder, ['rev-parse', '--show-toplevel'])).trim());
		candidate = path.resolve(folder, (await runText(folder, ['rev-parse', '--show-cdup'])).trim());
	} catch {
		return undefined;
	}
	try {
		return samePath(realpathSync.native(candidate), realpathSync.native(topLevel)) ? candidate : topLevel;
	} catch {
		return topLevel;
	}
}

function samePath(left: string, right: string): boolean {
	return process.platform === 'win32' ? left.toLowerCase() === right.toLowerCase() : left === right;
}

export async function resolveCommit(root: string, ref: string): Promise<string | undefined> {
	try {
		return (await runText(root, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`])).trim() || undefined;
	} catch {
		return undefined;
	}
}

/** 작업 트리 전체(무시 파일 제외)를 커밋 객체로 만든다. 실제 인덱스와 브랜치는 건드리지 않는다. */
export async function snapshotWorkingTree(root: string, parent: string | undefined, message: string): Promise<string> {
	const realIndex = path.resolve(root, (await runText(root, ['rev-parse', '--git-path', 'index'])).trim());
	const temporaryFolder = await fs.mkdtemp(path.join(os.tmpdir(), 'type-along-'));
	const temporaryIndex = path.join(temporaryFolder, 'index');
	try {
		try {
			await fs.copyFile(realIndex, temporaryIndex);
		} catch (error) {
			// git init 직후처럼 인덱스 파일이 없으면 빈 임시 인덱스에서 시작한다.
			if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
				throw error;
			}
		}
		const env = { GIT_INDEX_FILE: temporaryIndex };
		await run(root, ['add', '-A'], { env });
		const tree = (await runText(root, ['write-tree'], { env })).trim();
		const args = ['commit-tree', tree, '-m', message];
		if (parent) {
			args.push('-p', parent);
		}
		return (await runText(root, args, { env: SNAPSHOT_IDENTITY })).trim();
	} finally {
		await fs.rm(temporaryFolder, { recursive: true, force: true });
	}
}

export async function updateRef(root: string, ref: string, commit: string): Promise<void> {
	await run(root, ['update-ref', ref, commit]);
}

export async function deleteRef(root: string, ref: string): Promise<void> {
	if (await resolveCommit(root, ref)) {
		await run(root, ['update-ref', '-d', ref]);
	}
}

const REGULAR_FILE_MODES = new Set(['100644', '100755']);

/**
 * 두 커밋 사이에 추가, 수정, 삭제된 일반 텍스트 파일.
 * 바이너리, 하위 저장소(gitlink), 심볼릭 링크는 뺀다. 수정은 전후 모두 일반 파일일 때만 넣는다.
 */
export async function changedFiles(root: string, base: string, target: string): Promise<ChangedFile[]> {
	const common = ['diff', '--no-ext-diff', '--no-textconv', '--no-renames', '-z'];
	const raw = (await runText(root, [...common, '--raw', base, target])).split('\0');
	const numstat = (await runText(root, [...common, '--numstat', base, target])).split('\0');
	const binary = new Set(numstat.filter((entry) => entry.startsWith('-\t-\t')).map((entry) => entry.slice(4)));
	const files: ChangedFile[] = [];
	for (let index = 0; index + 1 < raw.length; index += 2) {
		const [oldMode, newMode, , , status] = raw[index].slice(1).split(' ');
		const file = raw[index + 1];
		const regular = status === 'A' ? REGULAR_FILE_MODES.has(newMode)
			: status === 'D' ? REGULAR_FILE_MODES.has(oldMode)
				: REGULAR_FILE_MODES.has(oldMode) && REGULAR_FILE_MODES.has(newMode);
		if ((status === 'A' || status === 'M' || status === 'D') && regular && !binary.has(file)) {
			files.push({ status, path: file });
		}
	}
	return files;
}

export async function readFile(root: string, commit: string, file: string): Promise<string> {
	return runText(root, ['cat-file', 'blob', `${commit}:${file}`]);
}

/** 커밋에 있는 파일 내용으로 작업 트리만 되돌린다. 인덱스는 그대로 둔다. */
export async function restoreWorkingTree(root: string, source: string, files: string[]): Promise<void> {
	if (files.length === 0) {
		return;
	}
	await run(root, ['restore', `--source=${source}`, '--worktree', '--pathspec-from-file=-', '--pathspec-file-nul'], {
		input: files.join('\0'),
		env: { GIT_LITERAL_PATHSPECS: '1' },
	});
}
