import React, { useRef } from 'react';
import { Download, Upload } from 'lucide-react';
import {
  CHAT_MODEL_OPTIONS,
  type AppSettings,
  type LearnerStore,
} from '../../shared/types';

interface SettingsViewProps {
  store: LearnerStore;
  onUpdateSettings: (patch: Partial<AppSettings>) => Promise<void>;
  onImportStore: (incoming: LearnerStore) => Promise<void>;
  onNotify: (msg: string) => void;
}

export const SettingsView: React.FC<SettingsViewProps> = ({
  store,
  onUpdateSettings,
  onImportStore,
  onNotify,
}) => {
  const fileRef = useRef<HTMLInputElement | null>(null);
  const s = store.settings;

  const handleImportFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = JSON.parse(text) as LearnerStore;
      await onImportStore(parsed);
      onNotify('Backup imported successfully.');
    } catch (err: unknown) {
      onNotify(err instanceof Error ? err.message : 'Failed to parse backup JSON.');
    } finally {
      e.target.value = '';
    }
  };

  return (
    <div className="h-full overflow-y-auto px-5 md:px-10 pt-16 pb-8 lg:py-8">
      <div className="max-w-3xl mx-auto space-y-8">
        <div className="space-y-1 pb-5 border-b border-neutral-200 dark:border-neutral-800">
          <h1 className="text-2xl font-semibold tracking-tight text-neutral-900 dark:text-neutral-100">
            LLM State & Settings
          </h1>
          <p className="text-sm text-neutral-600 dark:text-neutral-400">
            Configure the read-only LLM arm, Decision 2 retrieval defaults, appearance, and full backup.
          </p>
        </div>

        {/* LLM State (Immutable Provider Arm) */}
        <section className="space-y-3">
          <h2 className="text-sm font-semibold text-neutral-900 dark:text-neutral-100">
            Pillar 1 — LLM State (Read-Only)
          </h2>
          <div className="grid grid-cols-1 gap-3">
            {CHAT_MODEL_OPTIONS.map((opt) => {
              const active = s.selected_model === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => onUpdateSettings({ selected_model: opt.id })}
                  className={`text-left p-4 rounded-xl border transition-colors space-y-1 ${
                    active
                      ? 'border-black bg-neutral-100 dark:border-white dark:bg-neutral-900'
                      : 'border-neutral-200 dark:border-neutral-800 bg-white dark:bg-[#171717] hover:border-neutral-300 dark:hover:border-neutral-700'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-sm font-semibold text-neutral-900 dark:text-neutral-100 leading-tight">
                      {opt.label}
                    </span>
                    <span className="font-mono text-[11px] text-neutral-500 dark:text-neutral-400 shrink-0">
                      {opt.providerLabel}
                    </span>
                  </div>
                  <p className="text-xs text-neutral-600 dark:text-neutral-400">{opt.subtitle}</p>
                </button>
              );
            })}
          </div>
        </section>

        {/* Appearance */}
        <section className="space-y-4 pt-4 border-t border-neutral-200 dark:border-neutral-800">
          <h2 className="text-sm font-semibold text-neutral-900 dark:text-neutral-100">Display</h2>
          <label className="flex items-center justify-between text-xs text-neutral-700 dark:text-neutral-300">
            <span>Hide User Messages Visually</span>
            <input
              type="checkbox"
              checked={s.hide_user_messages}
              onChange={(e) => onUpdateSettings({ hide_user_messages: e.target.checked })}
            />
          </label>
        </section>

        {/* Backup */}
        <section className="space-y-3 pt-4 border-t border-neutral-200 dark:border-neutral-800">
          <h2 className="text-sm font-semibold text-neutral-900 dark:text-neutral-100">Backup & Portability</h2>
          <div className="flex flex-wrap items-center gap-3">
            <a
              href="/api/export"
              download="mnemos-atelier-backup.json"
              className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-medium rounded-lg border border-neutral-200 dark:border-neutral-700 text-neutral-800 dark:text-neutral-200 hover:bg-neutral-100 dark:hover:bg-neutral-800"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Export JSON Backup</span>
            </a>
            <button
              type="button"
              onClick={() => fileRef.current?.click()}
              className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-medium rounded-lg border border-neutral-200 dark:border-neutral-700 text-neutral-800 dark:text-neutral-200 hover:bg-neutral-100 dark:hover:bg-neutral-800"
            >
              <Upload className="w-3.5 h-3.5" />
              <span>Import JSON Backup</span>
            </button>
            <input
              ref={fileRef}
              type="file"
              accept="application/json"
              className="hidden"
              onChange={handleImportFile}
            />
          </div>
        </section>
      </div>
    </div>
  );
};
