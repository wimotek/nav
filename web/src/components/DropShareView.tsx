import React, { useCallback, useEffect, useState } from 'react';
import {
  ArrowLeft,
  Check,
  Copy,
  Download,
  FileText,
  Flame,
  KeyRound,
  Loader2,
  Lock,
  Paperclip,
  QrCode,
  ShieldAlert,
} from 'lucide-react';
import { apiRequest } from '../lib/api';
import {
  copyRichHtmlToClipboard,
  copyTextToClipboard,
  formatDropBytes,
  formatRemainingTime,
} from '../lib/dropFormat';
import type { DropShareLookup } from '../types/nav';
import { DropQrPopover, formatPickupCodeDisplay } from './DropQrPopover';
import { useToast } from './ToastProvider';

interface DropShareViewProps {
  shareCode: string;
  onBack: () => void;
}

export const DropShareView: React.FC<DropShareViewProps> = ({ shareCode, onBack }) => {
  const toast = useToast();
  const [share, setShare] = useState<DropShareLookup | null>(null);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [password, setPassword] = useState('');
  const [verifying, setVerifying] = useState(false);
  const [revealing, setRevealing] = useState(false);
  const [passwordError, setPasswordError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [showQr, setShowQr] = useState(false);
  const [downloadedBurned, setDownloadedBurned] = useState(false);

  const loadShare = useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);
    setDownloadedBurned(false);
    try {
      const res = await apiRequest<{ share: DropShareLookup }>(
        `/api/drop/share/${encodeURIComponent(shareCode)}`,
      );
      setShare(res.share);
    } catch (err) {
      setShare(null);
      setErrorMsg(err instanceof Error ? err.message : '无法打开该分享链接');
    } finally {
      setLoading(false);
    }
  }, [shareCode]);

  useEffect(() => {
    void loadShare();
  }, [loadShare]);

  const handleVerifyPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!password.trim()) {
      setPasswordError('请输入访问密码');
      return;
    }
    setVerifying(true);
    setPasswordError(null);
    try {
      const res = await apiRequest<{ share: DropShareLookup }>(
        `/api/drop/share/${encodeURIComponent(shareCode)}/verify`,
        {
          method: 'POST',
          body: { password: password.trim() },
        },
      );
      setShare(res.share);
      setPassword('');
      toast.success(
        res.share.burned ? '密码验证通过，内容已阅后即焚' : '密码验证通过',
      );
    } catch (err) {
      setPasswordError(err instanceof Error ? err.message : '密码错误');
    } finally {
      setVerifying(false);
    }
  };

  const handleRevealBurn = async () => {
    setRevealing(true);
    try {
      const res = await apiRequest<{ share: DropShareLookup }>(
        `/api/drop/share/${encodeURIComponent(shareCode)}/reveal`,
        { method: 'POST' },
      );
      setShare(res.share);
      toast.success('内容已展示并从服务器立即销毁');
    } catch (err) {
      setShare(null);
      setErrorMsg(err instanceof Error ? err.message : '该阅后即焚内容已被销毁或失效');
    } finally {
      setRevealing(false);
    }
  };

  const handleCopyContent = async () => {
    if (!share) return;
    const ok =
      share.text_format === 'rich_html' && share.html_content
        ? await copyRichHtmlToClipboard(share.html_content, share.text_content || '')
        : await copyTextToClipboard(share.text_content || '');
    if (ok) {
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
      toast.success('已复制投递内容（保留原始格式）');
    } else {
      toast.error('复制失败');
    }
  };

  const buildDownloadUrl = (inline = false): string => {
    const params = new URLSearchParams();
    if (share?.access_token) params.set('token', share.access_token);
    if (inline) params.set('inline', '1');
    const qs = params.toString();
    return `/api/drop/share/${encodeURIComponent(shareCode)}/download${qs ? `?${qs}` : ''}`;
  };

  const rem = formatRemainingTime(share?.expires_at);
  // Avoid auto-fetching inline image previews for burn-after-read files so download isn't consumed prematurely
  const isImageFile = Boolean(
    share?.kind === 'file' &&
      share.mime_type?.startsWith('image/') &&
      !share.burn_after_read,
  );
  const showBurnedBanner = Boolean(share?.burned || downloadedBurned);

  return (
    <div
      data-testid="drop-share-view"
      className="max-w-3xl mx-auto px-4 sm:px-6 py-8 sm:py-12 space-y-6"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <button
          type="button"
          onClick={onBack}
          className="inline-flex items-center gap-1.5 text-sm font-medium text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white transition-colors"
        >
          <ArrowLeft className="w-4 h-4" />
          返回导航桌面
        </button>

        <div className="flex items-center gap-3">
          {share?.pickup_code && !showBurnedBanner && (
            <span className="text-xs font-mono text-slate-600 dark:text-slate-300 tabular-nums">
              取件码 {formatPickupCodeDisplay(share.pickup_code)}
            </span>
          )}
          <span className="text-xs font-mono text-slate-400 dark:text-slate-500">
            /d/{shareCode}
          </span>
          {share && !showBurnedBanner && (
            <button
              type="button"
              data-testid="share-qr-btn"
              onClick={() => setShowQr(true)}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-medium border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 whitespace-nowrap"
            >
              <QrCode className="w-3.5 h-3.5" />
              二维码
            </button>
          )}
        </div>
      </div>

      {loading ? (
        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-12 text-center">
          <Loader2 className="w-6 h-6 animate-spin mx-auto text-blue-600" />
          <p className="text-sm text-slate-500 dark:text-slate-400 mt-3">正在获取投递内容…</p>
        </div>
      ) : errorMsg || !share ? (
        <div
          data-testid="share-error-state"
          className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-10 text-center space-y-3"
        >
          <ShieldAlert className="w-9 h-9 mx-auto text-amber-500" />
          <h1 className="text-base font-semibold text-slate-900 dark:text-white">
            无法访问此分享链接
          </h1>
          <p className="text-sm text-slate-500 dark:text-slate-400 max-w-md mx-auto">
            {errorMsg || '链接不存在、已被销毁或已过期'}
          </p>
        </div>
      ) : (
        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
          {/* Top Metadata Header */}
          <div className="px-6 py-5 border-b border-slate-200 dark:border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="min-w-0 space-y-1">
              <div className="flex items-center gap-2">
                {share.kind === 'file' ? (
                  <Paperclip className="w-4 h-4 text-blue-600 dark:text-blue-400 shrink-0" />
                ) : (
                  <FileText className="w-4 h-4 text-slate-500 dark:text-slate-400 shrink-0" />
                )}
                <h1 className="text-lg font-semibold text-slate-900 dark:text-white truncate">
                  {share.title}
                </h1>
              </div>
              <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                <span>投递人：{share.owner_username}</span>
                <span aria-hidden="true">·</span>
                <span>{formatDropBytes(share.size_bytes)}</span>
                <span aria-hidden="true">·</span>
                <span>{rem.label}</span>
                {share.burn_after_read && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span className="inline-flex items-center gap-0.5 text-rose-600 dark:text-rose-400 font-medium">
                      <Flame className="w-3 h-3" />
                      阅后即焚
                    </span>
                  </>
                )}
                {share.max_downloads > 0 && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span>
                      已提取 {share.download_count}/{share.max_downloads} 次
                    </span>
                  </>
                )}
              </div>
            </div>

            {share.unlocked && !share.requires_burn_confirm && (
              <div className="flex items-center gap-2 shrink-0">
                {share.kind === 'text' ? (
                  <button
                    type="button"
                    data-testid="share-copy-text-btn"
                    onClick={() => void handleCopyContent()}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-semibold bg-blue-600 hover:bg-blue-700 text-white whitespace-nowrap"
                  >
                    {copied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                    {copied ? '已复制' : '一键复制内容'}
                  </button>
                ) : (
                  <a
                    data-testid="share-download-file-btn"
                    href={buildDownloadUrl(false)}
                    onClick={() => {
                      if (share.burn_after_read) setDownloadedBurned(true);
                    }}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-xs font-semibold bg-blue-600 hover:bg-blue-700 text-white whitespace-nowrap"
                  >
                    <Download className="w-3.5 h-3.5" />
                    {share.burn_after_read ? '下载并立即销毁' : '下载文件'}
                  </a>
                )}
              </div>
            )}
          </div>

          {showBurnedBanner && (
            <div
              data-testid="share-burned-banner"
              className="px-6 py-2.5 bg-rose-50 dark:bg-rose-950/40 border-b border-rose-200 dark:border-rose-900/60 flex items-center gap-2 text-xs text-rose-700 dark:text-rose-300"
            >
              <Flame className="w-4 h-4 shrink-0" />
              <span>
                已触发阅后即焚：服务器记录已立即销毁，刷新或关闭页面后将无法再次访问，请及时复制或保存。
              </span>
            </div>
          )}

          {/* Burn Confirmation Gate OR Password Gate OR Content Display */}
          {share.requires_burn_confirm ? (
            <div
              data-testid="share-burn-confirm-gate"
              className="p-8 sm:p-10 max-w-md mx-auto space-y-4 text-center"
            >
              <Flame className="w-9 h-9 mx-auto text-rose-500" />
              <div className="space-y-1.5">
                <h2 className="text-base font-semibold text-slate-900 dark:text-white">
                  此内容已开启阅后即焚
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
                  为防止链接预览意外消耗，点击下方按钮后才会展示文字内容，并立即从服务器永久销毁记录。
                </p>
              </div>
              <button
                type="button"
                data-testid="share-burn-reveal-btn"
                disabled={revealing}
                onClick={() => void handleRevealBurn()}
                className="inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-lg text-sm font-semibold bg-rose-600 hover:bg-rose-700 text-white disabled:opacity-60"
              >
                {revealing ? <Loader2 className="w-4 h-4 animate-spin" /> : <Flame className="w-4 h-4" />}
                确认查看内容（仅限本次）
              </button>
            </div>
          ) : !share.unlocked ? (
            <form
              data-testid="share-password-gate"
              onSubmit={handleVerifyPassword}
              className="p-8 sm:p-10 max-w-sm mx-auto space-y-4 text-center"
            >
              <Lock className="w-8 h-8 mx-auto text-slate-400" />
              <div className="space-y-1">
                <h2 className="text-base font-semibold text-slate-900 dark:text-white">
                  此投递已启用访问密码
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  {share.burn_after_read
                    ? '验证通过后将立即展示或允许单次下载，并在提取后从服务器销毁'
                    : '输入投递者设置的密码即可查看或下载内容'}
                </p>
              </div>
              <div className="relative">
                <KeyRound className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="password"
                  data-testid="share-password-input"
                  aria-label="访问密码"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="请输入访问密码"
                  autoFocus
                  className="w-full pl-9 pr-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 focus:outline-none focus:border-blue-500"
                />
              </div>
              {passwordError && (
                <p data-testid="share-password-error" className="text-xs text-red-600 dark:text-red-400">
                  {passwordError}
                </p>
              )}
              <button
                type="submit"
                data-testid="share-password-submit"
                disabled={verifying}
                className="w-full py-2 rounded-lg text-sm font-semibold bg-blue-600 hover:bg-blue-700 text-white disabled:opacity-60"
              >
                {verifying ? '验证中…' : '解锁查看'}
              </button>
            </form>
          ) : share.kind === 'text' ? (
            <div data-testid="share-text-content" className="p-6">
              {share.text_format === 'rich_html' && share.html_content ? (
                <div
                  className="text-sm text-slate-800 dark:text-slate-100 leading-relaxed space-y-2.5 break-words [&_pre]:p-3.5 [&_pre]:rounded-xl [&_pre]:bg-slate-900 [&_pre]:text-slate-100 [&_pre]:overflow-x-auto [&_code]:font-mono [&_code]:text-xs [&_ul]:list-disc [&_ul]:pl-5 [&_ol]:list-decimal [&_ol]:pl-5 [&_h1]:text-xl [&_h1]:font-bold [&_h2]:text-lg [&_h2]:font-bold [&_h3]:text-base [&_h3]:font-semibold [&_table]:w-full [&_table]:border-collapse [&_td]:border [&_td]:border-slate-300 [&_td]:dark:border-slate-700 [&_td]:px-2.5 [&_td]:py-1.5 [&_th]:border [&_th]:border-slate-300 [&_th]:dark:border-slate-700 [&_th]:px-2.5 [&_th]:py-1.5 [&_a]:text-blue-600 [&_a]:underline"
                  dangerouslySetInnerHTML={{ __html: share.html_content }}
                />
              ) : (
                <pre className="whitespace-pre-wrap break-words font-sans text-sm text-slate-800 dark:text-slate-100 leading-relaxed">
                  {share.text_content || ''}
                </pre>
              )}
            </div>
          ) : (
            <div data-testid="share-file-content" className="p-8 text-center space-y-5">
              {isImageFile && (
                <img
                  src={buildDownloadUrl(true)}
                  alt={share.original_filename}
                  referrerPolicy="no-referrer"
                  className="max-h-[380px] mx-auto rounded-xl border border-slate-200 dark:border-slate-800 object-contain"
                />
              )}
              <div className="space-y-1">
                <p className="text-base font-semibold text-slate-900 dark:text-white break-all">
                  {share.original_filename}
                </p>
                <p className="text-xs font-mono text-slate-500 dark:text-slate-400 tabular-nums">
                  {share.mime_type || 'application/octet-stream'} · {formatDropBytes(share.size_bytes)}
                </p>
                {share.burn_after_read && (
                  <p className="text-xs text-rose-600 dark:text-rose-400 pt-1">
                    此文件为阅后即焚文件，点击下载完成后将立即从服务器删除
                  </p>
                )}
              </div>
              <div>
                <a
                  href={buildDownloadUrl(false)}
                  onClick={() => {
                    if (share.burn_after_read) setDownloadedBurned(true);
                  }}
                  className="inline-flex items-center gap-2 px-5 py-2.5 rounded-lg text-sm font-semibold bg-blue-600 hover:bg-blue-700 text-white"
                >
                  <Download className="w-4 h-4" />
                  {share.burn_after_read ? '立即下载（下载后自动销毁）' : '立即下载文件'}
                </a>
              </div>
            </div>
          )}
        </div>
      )}

      <DropQrPopover
        open={showQr && Boolean(share)}
        title={share?.title || ''}
        shareCode={shareCode}
        pickupCode={share?.pickup_code || ''}
        hasPassword={share?.has_password}
        burnAfterRead={share?.burn_after_read}
        onClose={() => setShowQr(false)}
      />
    </div>
  );
};
