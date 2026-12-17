import React, { useEffect, useState } from 'react';
import { Hand, Keyboard, RotateCcw, X } from 'lucide-react';
import {
  DEFAULT_NAVIGATION_SHORTCUTS,
  formatShortcutFromEvent,
  type NavigationShortcutsConfig,
  type ShortcutActionId,
} from '../lib/workspaceRules';

interface ShortcutGestureModalProps {
  open: boolean;
  config: NavigationShortcutsConfig;
  saving?: boolean;
  onClose: () => void;
  onSave: (next: NavigationShortcutsConfig) => void;
}

const ACTION_ROWS: Array<{ id: ShortcutActionId; label: string; hint: string }> = [
  { id: 'toggleDropBox', label: '进入 / 退出投递盒子', hint: '在桌面或任意界面随时呼出和退出远程投递盒子' },
  { id: 'cycleView', label: '循环切换视图', hint: '在「个人桌面 → 个人工作台 → 公共浏览」之间循环切换' },
  { id: 'cycleFocusDesktop', label: '专注模式 / 桌面循环切换', hint: '一键进入专注模式，再次按下在专注模式与桌面模式间循环切换' },
  { id: 'switchToPublic', label: '直达公共浏览', hint: '一键浏览全站公共导航与推荐资源' },
  { id: 'prevDesktop', label: '上一个个人桌面', hint: '在多个自定义桌面之间向左切换' },
  { id: 'nextDesktop', label: '下一个个人桌面', hint: '在多个自定义桌面之间向右切换' },
  { id: 'openShortcutGuide', label: '打开快捷键与手势设置', hint: '呼出本自定义面板' },
];

export const ShortcutGestureModal: React.FC<ShortcutGestureModalProps> = ({
  open,
  config,
  saving = false,
  onClose,
  onSave,
}) => {
  const [draft, setDraft] = useState<NavigationShortcutsConfig>(config);
  const [recordingKey, setRecordingKey] = useState<ShortcutActionId | null>(null);

  useEffect(() => {
    if (open) {
      setDraft(config);
      setRecordingKey(null);
    }
  }, [open, config]);

  useEffect(() => {
    if (!open || !recordingKey) return;
    const onKeyDown = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.key === 'Escape') {
        setRecordingKey(null);
        return;
      }
      const formatted = formatShortcutFromEvent(e);
      if (!formatted) return;
      setDraft((prev) => ({
        ...prev,
        bindings: {
          ...prev.bindings,
          [recordingKey]: formatted,
        },
      }));
      setRecordingKey(null);
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [open, recordingKey]);

  useEffect(() => {
    if (!open || recordingKey) return;
    const onEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onEsc);
    return () => window.removeEventListener('keydown', onEsc);
  }, [open, recordingKey, onClose]);

  if (!open) return null;

  const handleReset = () => {
    setDraft({
      ...DEFAULT_NAVIGATION_SHORTCUTS,
      bindings: { ...DEFAULT_NAVIGATION_SHORTCUTS.bindings },
      gestures: { ...DEFAULT_NAVIGATION_SHORTCUTS.gestures },
    });
    setRecordingKey(null);
  };

  return (
    <div
      data-testid="shortcut-gesture-modal"
      className="fixed inset-0 z-[65] bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-label="桌面快捷键与手势自定义"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-xl rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-2xl overflow-hidden flex flex-col max-h-[88vh]">
        <div className="px-6 py-4 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <span className="w-8 h-8 rounded-xl bg-blue-50 dark:bg-blue-950/50 text-blue-600 dark:text-blue-400 flex items-center justify-center">
              <Keyboard className="w-4 h-4" />
            </span>
            <div>
              <h2 className="text-base font-semibold text-slate-900 dark:text-white">快捷键与手势切换</h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                自定义多桌面、个人工作台与公共浏览之间的快捷切换方式
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭快捷键设置"
            className="p-1.5 rounded-lg text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-6 pb-8 space-y-6">
          {/* Keyboard shortcuts section */}
          <div className="space-y-3">
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <Keyboard className="w-4 h-4 text-blue-500" />
                <span className="text-xs font-semibold text-slate-800 dark:text-slate-100">全局键盘快捷键</span>
              </div>
              <label className="inline-flex items-center gap-2 text-xs text-slate-600 dark:text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={draft.enabled}
                  onChange={(e) => setDraft((prev) => ({ ...prev, enabled: e.target.checked }))}
                  className="rounded border-slate-300 text-blue-600"
                />
                启用快捷键
              </label>
            </div>

            <div className="divide-y divide-slate-100 dark:divide-slate-800 rounded-xl border border-slate-200 dark:border-slate-800 overflow-hidden">
              {ACTION_ROWS.map((row) => {
                const isRecording = recordingKey === row.id;
                const val = draft.bindings[row.id];
                return (
                  <div
                    key={row.id}
                    className="px-4 py-3 flex items-center justify-between gap-3 bg-white dark:bg-slate-900/80"
                  >
                    <div className="min-w-0">
                      <p className="text-xs font-semibold text-slate-800 dark:text-slate-100">{row.label}</p>
                      <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">{row.hint}</p>
                    </div>
                    <button
                      type="button"
                      data-testid={`shortcut-record-${row.id}`}
                      disabled={!draft.enabled}
                      onClick={() => setRecordingKey(isRecording ? null : row.id)}
                      className={`px-3 py-1.5 rounded-lg text-xs font-mono font-semibold border transition-colors whitespace-nowrap shrink-0 ${
                        isRecording
                          ? 'border-blue-500 bg-blue-50 dark:bg-blue-950/50 text-blue-600 dark:text-blue-300'
                          : 'border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-800 dark:text-slate-200 hover:border-blue-500'
                      } disabled:opacity-40`}
                    >
                      {isRecording ? '请按下组合键…' : val}
                    </button>
                  </div>
                );
              })}

              <div className="px-4 py-3 flex items-center justify-between gap-3 bg-slate-50/70 dark:bg-slate-950/40">
                <div>
                  <p className="text-xs font-semibold text-slate-800 dark:text-slate-100">数字键直达指定桌面</p>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                    按 <code className="font-mono">Alt+1</code> ~ <code className="font-mono">Alt+9</code> 直接切换到第 1~9 个桌面
                  </p>
                </div>
                <input
                  type="checkbox"
                  disabled={!draft.enabled}
                  checked={draft.enableDesktopDigitKeys}
                  onChange={(e) =>
                    setDraft((prev) => ({ ...prev, enableDesktopDigitKeys: e.target.checked }))
                  }
                  className="rounded border-slate-300 text-blue-600"
                />
              </div>
            </div>
          </div>

          {/* Gestures section */}
          <div className="space-y-3">
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <Hand className="w-4 h-4 text-emerald-500" />
                <span className="text-xs font-semibold text-slate-800 dark:text-slate-100">触控板 / 触摸滑动手势</span>
              </div>
              <label className="inline-flex items-center gap-2 text-xs text-slate-600 dark:text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={draft.gestures.enabled}
                  onChange={(e) =>
                    setDraft((prev) => ({
                      ...prev,
                      gestures: { ...prev.gestures, enabled: e.target.checked },
                    }))
                  }
                  className="rounded border-slate-300 text-blue-600"
                />
                启用手势
              </label>
            </div>

            <div className="rounded-xl border border-slate-200 dark:border-slate-800 p-4 space-y-3 bg-slate-50/50 dark:bg-slate-950/30">
              <label className="flex items-center justify-between gap-3 cursor-pointer">
                <div>
                  <span className="block text-xs font-medium text-slate-800 dark:text-slate-200">
                    左右滑动切换桌面
                  </span>
                  <span className="block text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                    在桌面空白处左右滑动（触摸屏或双指横向滑动）切换上一个 / 下一个桌面
                  </span>
                </div>
                <input
                  type="checkbox"
                  disabled={!draft.gestures.enabled}
                  checked={draft.gestures.swipeSwitchDesktop}
                  onChange={(e) =>
                    setDraft((prev) => ({
                      ...prev,
                      gestures: { ...prev.gestures, swipeSwitchDesktop: e.target.checked },
                    }))
                  }
                  className="rounded border-slate-300 text-blue-600"
                />
              </label>

              <label className="flex items-center justify-between gap-3 cursor-pointer">
                <div>
                  <span className="block text-xs font-medium text-slate-800 dark:text-slate-200">
                    边缘续滑联动工作台与公共浏览
                  </span>
                  <span className="block text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                    在最后一个桌面继续左滑进入「工作台」，在工作台右滑快速返回「个人桌面」
                  </span>
                </div>
                <input
                  type="checkbox"
                  disabled={!draft.gestures.enabled}
                  checked={draft.gestures.swipeCrossToWorkbench}
                  onChange={(e) =>
                    setDraft((prev) => ({
                      ...prev,
                      gestures: { ...prev.gestures, swipeCrossToWorkbench: e.target.checked },
                    }))
                  }
                  className="rounded border-slate-300 text-blue-600"
                />
              </label>

              <div>
                <div className="flex items-center justify-between text-[11px] text-slate-600 dark:text-slate-400 mb-1">
                  <span>滑动触发灵敏度（位移阈值）</span>
                  <span className="font-mono tabular-nums">{draft.gestures.swipeThresholdPx}px</span>
                </div>
                <input
                  type="range"
                  min={40}
                  max={160}
                  step={8}
                  disabled={!draft.gestures.enabled}
                  value={draft.gestures.swipeThresholdPx}
                  onChange={(e) =>
                    setDraft((prev) => ({
                      ...prev,
                      gestures: { ...prev.gestures, swipeThresholdPx: Number(e.target.value) },
                    }))
                  }
                  className="w-full accent-blue-600 cursor-pointer"
                />
              </div>
            </div>
          </div>
        </div>

        <div className="px-6 py-3.5 border-t border-slate-100 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-950/50 flex items-center justify-between gap-3">
          <button
            type="button"
            onClick={handleReset}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-800 whitespace-nowrap"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            恢复默认
          </button>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-3.5 py-1.5 rounded-lg text-xs font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-800 whitespace-nowrap"
            >
              取消
            </button>
            <button
              type="button"
              data-testid="shortcut-gesture-save-btn"
              disabled={saving}
              onClick={() => onSave(draft)}
              className="px-4 py-1.5 rounded-lg text-xs font-semibold bg-blue-600 hover:bg-blue-700 text-white disabled:opacity-60 whitespace-nowrap"
            >
              保存配置
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
