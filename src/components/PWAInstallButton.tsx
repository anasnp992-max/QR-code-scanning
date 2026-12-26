import React, { useState } from 'react';
import { Download, Share, Smartphone, X } from 'lucide-react';
import { usePWAInstall } from '../hooks/usePWAInstall.ts';

interface PWAInstallButtonProps {
  compact?: boolean;
}

export const PWAInstallButton: React.FC<PWAInstallButtonProps> = ({ compact = false }) => {
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const [showGuide, setShowGuide] = useState(false);

  if (isInstalled) {
    return null;
  }

  const handleClick = async () => {
    if (isInstallable) {
      await install();
      return;
    }
    setShowGuide(true);
  };

  return (
    <>
      <button
        type="button"
        onClick={() => void handleClick()}
        className={`inline-flex items-center gap-1.5 rounded-lg border font-semibold transition-colors whitespace-nowrap ${
          isInstallable
            ? 'border-violet-600 bg-violet-600 text-white hover:bg-violet-700'
            : 'border-violet-200 bg-violet-50 text-violet-700 hover:bg-violet-100'
        } ${compact ? 'px-2.5 py-1.5 text-xs' : 'px-3 py-1.5 text-xs sm:text-sm'}`}
        title="Install DineFlow mobile app"
      >
        <Download className="w-3.5 h-3.5 shrink-0" />
        <span>{compact ? 'Install' : 'Install App'}</span>
      </button>

      {showGuide && (
        <div
          className="fixed inset-0 z-[100] flex items-center justify-center bg-slate-950/55 p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Install DineFlow App"
        >
          <div className="w-full max-w-sm rounded-2xl bg-white p-5 shadow-2xl space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <img
                  src="/pwa-192x192.png"
                  alt="DineFlow"
                  className="w-11 h-11 rounded-xl border border-slate-200 shrink-0"
                />
                <div>
                  <h3 className="text-base font-bold text-slate-900">Install DineFlow</h3>
                  <p className="text-xs text-slate-500">Add to your phone or desktop</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowGuide(false)}
                className="text-slate-400 hover:text-slate-700 p-1 rounded-lg"
                aria-label="Close install guide"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {isIOS ? (
              <ol className="space-y-2.5 text-xs text-slate-700 bg-slate-50 rounded-xl p-3.5 border border-slate-200">
                <li className="flex items-start gap-2">
                  <span className="font-bold text-violet-700 shrink-0">1.</span>
                  <span>
                    Tap the <strong className="inline-flex items-center gap-1"><Share className="w-3 h-3" /> Share</strong> button in Safari.
                  </span>
                </li>
                <li className="flex items-start gap-2">
                  <span className="font-bold text-violet-700 shrink-0">2.</span>
                  <span>Scroll down and tap <strong>Add to Home Screen</strong>.</span>
                </li>
                <li className="flex items-start gap-2">
                  <span className="font-bold text-violet-700 shrink-0">3.</span>
                  <span>Tap <strong>Add</strong> to launch DineFlow full-screen like a native app.</span>
                </li>
              </ol>
            ) : (
              <ol className="space-y-2.5 text-xs text-slate-700 bg-slate-50 rounded-xl p-3.5 border border-slate-200">
                <li className="flex items-start gap-2">
                  <span className="font-bold text-violet-700 shrink-0">1.</span>
                  <span>
                    Open this app directly in <strong className="inline-flex items-center gap-1"><Smartphone className="w-3 h-3" /> Chrome or Edge</strong> (outside any embedded preview frame).
                  </span>
                </li>
                <li className="flex items-start gap-2">
                  <span className="font-bold text-violet-700 shrink-0">2.</span>
                  <span>Tap the browser menu (⋮) → <strong>Install app</strong> or <strong>Add to Home screen</strong>.</span>
                </li>
                <li className="flex items-start gap-2">
                  <span className="font-bold text-violet-700 shrink-0">3.</span>
                  <span>DineFlow installs with its icon, splash screen, and offline support.</span>
                </li>
              </ol>
            )}

            <button
              type="button"
              onClick={() => setShowGuide(false)}
              className="w-full rounded-xl bg-violet-600 py-2.5 text-xs font-semibold text-white hover:bg-violet-700 transition-colors"
            >
              Got it
            </button>
          </div>
        </div>
      )}
    </>
  );
};
