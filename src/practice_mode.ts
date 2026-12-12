import * as vscode from 'vscode';

const RESTORE_KEY = 'typeAlong.restoreSettings';
const COPILOT_EXTENSION = 'GitHub.copilot-chat';

interface CopilotSetting {
  section: string;
  key: string;
  off: unknown;
}

interface SavedSetting {
  section: string;
  key: string;
  value: unknown;
}

const COPILOT_SETTINGS: CopilotSetting[] = [
  {section: 'github.copilot', key: 'enable', off: {'*': false}},
  {section: 'github.copilot', key: 'nextEditSuggestions.enabled', off: false},
];

/**
 * 연습 중 상태. typeAlong.practicing 컨텍스트 키를 켜고 끄며,
 * Copilot 인라인 제안이 켜져 있으면 작업 영역 설정에서 끌지 묻고 끝날 때 원래 값으로 돌린다.
 */
export class PracticeMode {
  /** enter 와 leave 마다 늘어난다. Copilot 질문의 답이 질문을 낸 세션 동안 왔는지 가린다. */
  private generation = 0;

  constructor(private readonly state: vscode.Memento) {}

  async enter(): Promise<void> {
    const generation = ++this.generation;
    await vscode.commands.executeCommand(
      'setContext',
      'typeAlong.practicing',
      true
    );
    if (
      this.state.get(RESTORE_KEY) === undefined &&
      (await areCopilotSuggestionsOn()) &&
      generation === this.generation
    ) {
      await this.offerToDisableCopilot(generation);
    }
  }

  async leave(): Promise<void> {
    this.generation++;
    await vscode.commands.executeCommand(
      'setContext',
      'typeAlong.practicing',
      false
    );
    const saved = this.state.get<SavedSetting[]>(RESTORE_KEY);
    if (!saved) {
      return;
    }
    for (const setting of saved) {
      await vscode.workspace
        .getConfiguration(setting.section)
        .update(
          setting.key,
          setting.value,
          vscode.ConfigurationTarget.Workspace
        );
    }
    await this.state.update(RESTORE_KEY, undefined);
  }

  private async offerToDisableCopilot(generation: number): Promise<void> {
    const answer = await vscode.window.showWarningMessage(
      'Copilot 인라인 제안이 켜져 있어서 정답이 아닌 회색 글자가 섞일 수 있어요. 따라치기가 끝날 때까지 이 작업 영역에서 끌까요?',
      '끄기',
      '그대로 두기'
    );
    if (generation !== this.generation) {
      // 답이 오기 전에 세션이 끝났거나 다른 세션이 열렸다.
      return;
    }
    if (answer !== '끄기') {
      // 다시 묻지 않도록 되돌릴 설정이 없는 상태로 기록한다.
      await this.state.update(RESTORE_KEY, []);
      return;
    }
    const saved: SavedSetting[] = COPILOT_SETTINGS.map(({section, key}) => ({
      section,
      key,
      value: vscode.workspace.getConfiguration(section).inspect(key)
        ?.workspaceValue,
    }));
    await this.state.update(RESTORE_KEY, saved);
    for (const {section, key, off} of COPILOT_SETTINGS) {
      await vscode.workspace
        .getConfiguration(section)
        .update(key, off, vscode.ConfigurationTarget.Workspace);
    }
  }
}

/** Copilot 확장이 있고, 인라인 제안 설정이 켜져 있고, GitHub 계정이 로그인돼 있으면 true. */
async function areCopilotSuggestionsOn(): Promise<boolean> {
  if (!vscode.extensions.getExtension(COPILOT_EXTENSION)) {
    return false;
  }
  if (
    vscode.workspace
      .getConfiguration('chat')
      .get<boolean>('disableAIFeatures') === true
  ) {
    return false;
  }
  const copilot = vscode.workspace.getConfiguration('github.copilot');
  const languages = copilot.get<Record<string, boolean>>('enable') ?? {};
  if (
    !Object.values(languages).some(Boolean) &&
    !copilot.get<boolean>('nextEditSuggestions.enabled')
  ) {
    return false;
  }
  try {
    return (await vscode.authentication.getAccounts('github')).length > 0;
  } catch {
    return false;
  }
}
