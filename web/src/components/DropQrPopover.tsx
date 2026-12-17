import React, { useEffect, useState } from 'react';
import QRCode from 'qrcode';
import { Check, Copy, ExternalLink, Flame, Lock, QrCode, X } from 'lucide-react';
import { buildDropShareUrl, copyTextToClipboard } from '../lib/dropFormat';

interface DropQrPopoverProps {
  open: boolean;
  title: string;
  shareCode: string;
  pickupCode: string;
  hasPassword?: boolean;
  burnAfterRead?: boolean;
  onClose: () => void;
  onOpenShare?: (shareCode: string) => void;
}

export function formatPickupCodeDisplay(code: string): string {
  const digits = String(code || '').replace(/\D/g, '').slice(0, 6);
  if (digits.length === 6) return `${digits.slice(0, 3)} ${digits.slice(3)}`;
  return digits || '------';
}

export const DropQrPopover: React.FC<DropQrPopoverProps> = ({
  open,
  title,
  shareCode,
  pickupCode,
  hasPassword = false,
  burnAfterRead = false,
  onClose,
  onOpenShare,
}) => {
  const [qrDataUrl, setQrDataUrl] = useState<string>('');
  const [copiedKey, setCopiedKey] = useState<'link' | 'pickup' | null>(null);
  const shareUrl = buildDropShareUrl(shareCode);

  useEffect(() => {
    if (!open || !shareCode) return;
    let active = true;
    void QRCode.toDataURL(shareUrl, {
      width: 220,
      margin: 2,
      color: {
        dark: '#0f172a',
        light: '#ffffff',
      },
    })
      .then((url) => {
        if (active) setQrDataUrl(url);
      })
      .catch(() => {
        if (active) setQrDataUrl('');
      });
    return () => {
      active = false;
    };
  }, [open, shareCode, shareUrl]);

  if (!open) return null;

  const handleCopy = async (kind: 'link' | 'pickup', value: string) => {
    const ok = await copyTextToClipboard(value);
    if (ok) {
      setCopiedKey(kind);
      setTimeout(() => setCopiedKey(null), 1600);
    }
  };

  return (
    <div
      data-testid="drop-qr-modal"
      className="fixed inset-0 z-[130] flex items-center justify-center p-4 bg-slate-950/50 backdrop-blur-xs"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-xs rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-2xl overflow-hidden">
        <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 min-w-0">
            <QrCode className="w-4 h-4 text-blue-600 dark:text-blue-400 shrink-0" />
            <span className="text-sm font-semibold text-slate-900 dark:text-white truncate">
              扫码互传 / 取件码
            </span>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭二维码窗口"
            className="p-1 rounded-md text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 flex flex-col items-center text-center gap-3.5">
          <p className="text-xs text-slate-600 dark:text-slate-300 font-medium line-clamp-1 max-w-full">
            {title}
          </p>

          <div className="p-2.5 rounded-xl bg-white border border-slate-200">
            {qrDataUrl ? (
              <img
                data-testid="drop-qr-image"
                src={qrDataUrl}
                alt={`分享二维码 ${shareCode}`}
                className="w-[184px] h-[184px] block"
              />
            ) : (
              <div className="w-[184px] h-[184px] flex items-center justify-center text-xs text-slate-400">
                生成二维码中…
              </div>
            )}
          </div>

          {pickupCode && (
            <div className="w-full rounded-xl bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 px-3 py-2.5 flex items-center justify-between gap-2">
              <div className="text-left">
                <p className="text-[11px] text-slate-500 dark:text-slate-400">6 位取件码</p>
                <p
                  data-testid="drop-qr-pickup-code"
                  className="text-lg font-bold font-mono tracking-widest text-slate-900 dark:text-white tabular-nums"
                >
                  {formatPickupCodeDisplay(pickupCode)}
                </p>
              </div>
              <button
                type="button"
                onClick={() => void handleCopy('pickup', pickupCode)}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-white dark:hover:bg-slate-800 whitespace-nowrap"
              >
                {copiedKey === 'pickup' ? (
                  <Check className="w-3.5 h-3.5 text-emerald-500" />
                ) : (
                  <Copy className="w-3.5 h-3.5" />
                )}
                {copiedKey === 'pickup' ? '已复制' : '复制'}
              </button>
            </div>
          )}

          {(hasPassword || burnAfterRead) && (
            <div className="flex items-center justify-center gap-3 text-xs text-slate-500 dark:text-slate-400">
              {hasPassword && (
                <span className="inline-flex items-center gap-1">
                  <Lock className="w-3 h-3 text-amber-500" />
                  需访问密码
                </span>
              )}
              {burnAfterRead && (
                <span className="inline-flex items-center gap-1 text-rose-600 dark:text-rose-400">
                  <Flame className="w-3 h-3" />
                  阅后即焚
                </span>
              )}
            </div>
          )}

          <div className="w-full flex items-center gap-2 pt-1">
            <button
              type="button"
              onClick={() => void handleCopy('link', shareUrl)}
              className="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg text-xs font-semibold bg-slate-900 dark:bg-blue-600 text-white hover:opacity-90 whitespace-nowrap"
            >
              {copiedKey === 'link' ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
              {copiedKey === 'link' ? '链接已复制' : '复制分享链接'}
            </button>
            {onOpenShare && (
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onOpenShare(shareCode);
                }}
                className="inline-flex items-center justify-center gap-1 px-3 py-2 rounded-lg text-xs font-medium border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap"
              >
                <ExternalLink className="w-3.5 h-3.5" />
                打开
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
